// tests/unit/services/auth-service.test.ts
// 認証サービスのユニットテスト

import bcrypt from 'bcrypt';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../../src/lib/server/db/schema';
import { assertError, assertSuccess } from '../helpers/assert-result';
import { closeDb, createTestDb, type TestDb, type TestSqlite } from '../helpers/test-db';

let sqlite: TestSqlite;
let testDb: TestDb;

vi.mock('#lib/server/db', () => ({
	get db() {
		return testDb;
	},
}));
vi.mock('#lib/server/db/client.ts', () => ({
	get db() {
		return testDb;
	},
}));

import { getSetting } from '../../../src/lib/server/db/settings-repo';
import {
	isPinConfigured,
	login,
	logout,
	setupPin,
	validateSession,
	verifyPin,
} from '../../../src/lib/server/services/auth-service';

const DEFAULT_PIN = '1234';
let defaultPinHash: string;

beforeAll(() => {
	const t = createTestDb();
	sqlite = t.sqlite;
	testDb = t.db;
	defaultPinHash = bcrypt.hashSync(DEFAULT_PIN, 10);
});

afterAll(() => {
	closeDb(sqlite);
});

function seedAuthSettings(pinHash: string = defaultPinHash) {
	// settings テーブルをクリア
	sqlite.exec('DELETE FROM settings');
	testDb
		.insert(schema.settings)
		.values([
			{ key: 'pin_hash', value: pinHash },
			{ key: 'session_token', value: '' },
			{ key: 'session_expires_at', value: '' },
			{ key: 'pin_failed_attempts', value: '0' },
			{ key: 'pin_locked_until', value: '' },
		])
		.run();
}

describe('auth-service', () => {
	beforeEach(() => {
		seedAuthSettings();
	});

	// --- login ---
	describe('login', () => {
		it('正しいPINでログイン成功', async () => {
			const result = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			expect(result.sessionToken).toBeDefined();
			expect(result.sessionToken.length).toBeGreaterThan(0);
			expect(result.expiresAt).toBeDefined();
		});

		it('ログイン成功後にsettingsにセッションが保存される', async () => {
			const result = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			const storedToken = await getSetting('session_token', 'test-tenant');
			expect(storedToken).toBe(result.sessionToken);
		});

		it('間違ったPINでログイン失敗', async () => {
			const result = await login('9999', 'test-tenant');
			expect(result).toEqual({ error: 'INVALID_PIN' });
		});

		it('pin_hash 未設定時に DEFAULT_PIN (5086) でログイン成功', async () => {
			seedAuthSettings('');
			const result = assertSuccess(await login('5086', 'test-tenant'));
			expect(result.sessionToken).toBeDefined();
		});

		it('pin_hash 未設定時に DEFAULT_PIN 以外でログイン失敗 (INVALID_PIN)', async () => {
			seedAuthSettings('');
			const result = await login('1234', 'test-tenant');
			expect(result).toEqual({ error: 'INVALID_PIN' });
		});

		it('間違ったPINで失敗カウントが増加する', async () => {
			await login('9999', 'test-tenant');
			const attempts = await getSetting('pin_failed_attempts', 'test-tenant');
			expect(attempts).toBe('1');
		});

		it('5回失敗でロックアウト', async () => {
			for (let i = 0; i < 5; i++) {
				await login('9999', 'test-tenant');
			}
			const result = assertError(await login(DEFAULT_PIN, 'test-tenant'));
			expect(result.error).toBe('LOCKED_OUT');
		});

		it('ロックアウト期間経過後はログイン可能', async () => {
			// 5回失敗させてロック
			for (let i = 0; i < 5; i++) {
				await login('9999', 'test-tenant');
			}
			// ロック期限を過去に設定
			const pastDate = new Date(Date.now() - 1000).toISOString();
			testDb
				.insert(schema.settings)
				.values({ key: 'pin_locked_until', value: pastDate })
				.onConflictDoUpdate({
					target: schema.settings.key,
					set: { value: pastDate },
				})
				.run();

			assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
		});

		it('ログイン成功で失敗カウントがリセットされる', async () => {
			// 3回失敗
			await login('9999', 'test-tenant');
			await login('9999', 'test-tenant');
			await login('9999', 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('3');

			// 正しいPINで成功
			await login(DEFAULT_PIN, 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('0');
		});
	});

	// --- validateSession ---
	describe('validateSession', () => {
		it('有効なトークンでvalid: true', async () => {
			const loginResult = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			const result = await validateSession(loginResult.sessionToken, 'test-tenant');
			expect(result.valid).toBe(true);
		});

		it('不正なトークンでvalid: false', async () => {
			await login(DEFAULT_PIN, 'test-tenant');
			const result = await validateSession('invalid-token', 'test-tenant');
			expect(result.valid).toBe(false);
		});

		it('空トークンでvalid: false', async () => {
			const result = await validateSession('', 'test-tenant');
			expect(result.valid).toBe(false);
		});

		it('期限切れトークンでvalid: false', async () => {
			const loginResult = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			// 期限を過去に設定
			const pastDate = new Date(Date.now() - 1000).toISOString();
			testDb
				.insert(schema.settings)
				.values({ key: 'session_expires_at', value: pastDate })
				.onConflictDoUpdate({
					target: schema.settings.key,
					set: { value: pastDate },
				})
				.run();

			const result = await validateSession(loginResult.sessionToken, 'test-tenant');
			expect(result.valid).toBe(false);
		});

		it('リフレッシュ閾値以下でrefreshed: true', async () => {
			const loginResult = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			// 残り10日に設定（閾値は30日）
			const nearExpiry = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
			testDb
				.insert(schema.settings)
				.values({ key: 'session_expires_at', value: nearExpiry })
				.onConflictDoUpdate({
					target: schema.settings.key,
					set: { value: nearExpiry },
				})
				.run();

			const result = await validateSession(loginResult.sessionToken, 'test-tenant');
			expect(result).toEqual({ valid: true, refreshed: true });
		});

		it('十分な残り期間ではrefreshed: false', async () => {
			const loginResult = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			const result = await validateSession(loginResult.sessionToken, 'test-tenant');
			expect(result).toEqual({ valid: true, refreshed: false });
		});
	});

	// --- logout ---
	describe('logout', () => {
		it('セッショントークンがクリアされる', async () => {
			await login(DEFAULT_PIN, 'test-tenant');
			await logout('test-tenant');
			const token = await getSetting('session_token', 'test-tenant');
			expect(token).toBe('');
		});

		it('ログアウト後のトークンは無効', async () => {
			const loginResult = assertSuccess(await login(DEFAULT_PIN, 'test-tenant'));
			await logout('test-tenant');
			const result = await validateSession(loginResult.sessionToken, 'test-tenant');
			expect(result.valid).toBe(false);
		});
	});

	// --- setupPin ---
	describe('setupPin', () => {
		it('PINハッシュが保存される', async () => {
			await setupPin('5678', 'test-tenant');
			const hash = await getSetting('pin_hash', 'test-tenant');
			expect(hash).toBeDefined();
			expect(hash).not.toBe('');
			expect(bcrypt.compareSync('5678', hash ?? '')).toBe(true);
		});

		it('新しいPINでログインできる', async () => {
			await setupPin('5678', 'test-tenant');
			const result = await login('5678', 'test-tenant');
			expect('error' in result).toBe(false);
		});

		it('失敗カウントがリセットされる', async () => {
			// 失敗を蓄積
			await login('9999', 'test-tenant');
			await login('9999', 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('2');

			// PIN変更で失敗カウントリセット
			await setupPin('5678', 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('0');
		});
	});

	// --- verifyPin (#771) ---
	describe('verifyPin', () => {
		it('正しいPINでok: true', async () => {
			const result = await verifyPin(DEFAULT_PIN, 'test-tenant');
			expect(result).toEqual({ ok: true });
		});

		it('正しいPINでもセッショントークンは発行されない', async () => {
			// login と異なり、検証のみでセッションは作られない
			await verifyPin(DEFAULT_PIN, 'test-tenant');
			const token = await getSetting('session_token', 'test-tenant');
			expect(token).toBe('');
		});

		it('間違ったPINでINVALID_PIN', async () => {
			const result = await verifyPin('9999', 'test-tenant');
			expect(result).toEqual({ ok: false, error: 'INVALID_PIN' });
		});

		it('間違ったPINで失敗カウントが増加する', async () => {
			await verifyPin('9999', 'test-tenant');
			const attempts = await getSetting('pin_failed_attempts', 'test-tenant');
			expect(attempts).toBe('1');
		});

		// #2992 (EPIC #2990): 「初回は作る・既存は入る」。未設定 tenant は DEFAULT_PIN 照合せず
		// PIN_NOT_SET を返し、作成フロー (POST /api/v1/parent-gate/setup) へ誘導する。
		// どんな入力 (5086 含む) でも通らないことを保証する (旧「未設定 → 5086 で ok」仕様を supersede)。
		it('#2992: pin_hash 未設定時は 5086 でも PIN_NOT_SET (作成フローへ誘導)', async () => {
			seedAuthSettings('');
			const result = await verifyPin('5086', 'test-tenant');
			expect(result).toEqual({ ok: false, error: 'PIN_NOT_SET' });
		});

		it('#2992: pin_hash 未設定時は任意の入力で PIN_NOT_SET', async () => {
			seedAuthSettings('');
			const result = await verifyPin('1234', 'test-tenant');
			expect(result).toEqual({ ok: false, error: 'PIN_NOT_SET' });
		});

		it('#2992: pin_hash 行が完全未挿入 (row 自体なし) でも PIN_NOT_SET', async () => {
			// settings から pin_hash 行を完全に削除 (空文字列ではなく row 自体が無い状態、#2335 系列の経路)
			sqlite.exec("DELETE FROM settings WHERE key = 'pin_hash'");
			const result = await verifyPin('5086', 'test-tenant');
			expect(result).toEqual({ ok: false, error: 'PIN_NOT_SET' });
		});

		it('#2992: pin_hash 未設定時は失敗カウントを増やさない (作成誘導はペナルティでない)', async () => {
			seedAuthSettings('');
			await verifyPin('9999', 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('0');
		});

		it('5回失敗でロックアウト (login と共通のカウンタ)', async () => {
			for (let i = 0; i < 5; i++) {
				await verifyPin('9999', 'test-tenant');
			}
			const result = await verifyPin(DEFAULT_PIN, 'test-tenant');
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.error).toBe('LOCKED_OUT');
			}
		});

		it('成功で失敗カウントがリセットされる', async () => {
			await verifyPin('9999', 'test-tenant');
			await verifyPin('9999', 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('2');

			await verifyPin(DEFAULT_PIN, 'test-tenant');
			expect(await getSetting('pin_failed_attempts', 'test-tenant')).toBe('0');
		});
	});

	// --- isPinConfigured (#771) ---
	describe('isPinConfigured', () => {
		it('PIN設定済みでtrue', async () => {
			expect(await isPinConfigured('test-tenant')).toBe(true);
		});

		it('PIN未設定でfalse', async () => {
			seedAuthSettings('');
			expect(await isPinConfigured('test-tenant')).toBe(false);
		});
	});
});
