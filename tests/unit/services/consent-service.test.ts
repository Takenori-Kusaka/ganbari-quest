// tests/unit/services/consent-service.test.ts
// 同意サービスのユニットテスト (#0192)

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConsentRecord } from '../../../src/lib/server/auth/entities';

const mockFindLatestConsent = vi.fn();
const mockRecordConsent = vi.fn();
const mockFindAllConsents = vi.fn();

vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		auth: {
			findLatestConsent: (...args: unknown[]) => mockFindLatestConsent(...args),
			recordConsent: (...args: unknown[]) => mockRecordConsent(...args),
			findAllConsents: (...args: unknown[]) => mockFindAllConsents(...args),
		},
	}),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
	vi.clearAllMocks();
});

describe('consent-service', () => {
	describe('checkConsent', () => {
		it('3 種すべての同意が最新バージョンの場合 needsReconsent=false', async () => {
			const {
				checkConsent,
				CURRENT_TERMS_VERSION,
				CURRENT_PRIVACY_VERSION,
				CURRENT_CROSS_BORDER_VERSION,
			} = await import('../../../src/lib/server/services/consent-service');

			mockFindLatestConsent
				.mockResolvedValueOnce({ version: CURRENT_TERMS_VERSION } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_PRIVACY_VERSION } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_CROSS_BORDER_VERSION } as ConsentRecord);

			const result = await checkConsent('tenant-1');

			expect(result.needsReconsent).toBe(false);
			expect(result.termsAccepted).toBe(true);
			expect(result.privacyAccepted).toBe(true);
			expect(result.crossBorderAccepted).toBe(true);
		});

		it('利用規約が古いバージョンの場合 needsReconsent=true', async () => {
			const { checkConsent, CURRENT_PRIVACY_VERSION, CURRENT_CROSS_BORDER_VERSION } = await import(
				'../../../src/lib/server/services/consent-service'
			);

			mockFindLatestConsent
				.mockResolvedValueOnce({ version: '2025-01-01' } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_PRIVACY_VERSION } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_CROSS_BORDER_VERSION } as ConsentRecord);

			const result = await checkConsent('tenant-1');

			expect(result.needsReconsent).toBe(true);
			expect(result.termsAccepted).toBe(false);
			expect(result.privacyAccepted).toBe(true);
		});

		// #4497 GAMMA-PRIV-01: privacy.html を改定して CURRENT_PRIVACY_VERSION を上げたら、
		// 旧 version で同意済みの既存ユーザーが「未同意」判定になり再同意が発火すること。
		// これが成立していなかったため、表示文書と同意証跡が 3 ヶ月ずれ続けていた。
		it('旧バージョンで同意済みのプライバシーポリシーは未同意扱いになる（再同意発火）', async () => {
			const { checkConsent, CURRENT_TERMS_VERSION, CURRENT_CROSS_BORDER_VERSION } = await import(
				'../../../src/lib/server/services/consent-service'
			);

			mockFindLatestConsent
				.mockResolvedValueOnce({ version: CURRENT_TERMS_VERSION } as ConsentRecord)
				// bump 前の版で同意した既存ユーザー
				.mockResolvedValueOnce({ version: '2026-04-28' } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_CROSS_BORDER_VERSION } as ConsentRecord);

			const result = await checkConsent('tenant-1');

			expect(result.privacyAccepted).toBe(false);
			expect(result.needsReconsent).toBe(true);
			expect(result.privacyVersion).toBe('2026-04-28');
		});

		// #4497 GAMMA-SC-02: Google OAuth で登録したユーザーは terms/privacy はあるが
		// 越境移転同意 (§28) の記録が無い。これを未同意として検出しないと /consent へ誘導されず、
		// 全経路で証跡が残るという要件が崩れる。
		it('越境移転同意が無いユーザーは needsReconsent=true', async () => {
			const { checkConsent, CURRENT_TERMS_VERSION, CURRENT_PRIVACY_VERSION } = await import(
				'../../../src/lib/server/services/consent-service'
			);

			mockFindLatestConsent
				.mockResolvedValueOnce({ version: CURRENT_TERMS_VERSION } as ConsentRecord)
				.mockResolvedValueOnce({ version: CURRENT_PRIVACY_VERSION } as ConsentRecord)
				.mockResolvedValueOnce(undefined);

			const result = await checkConsent('tenant-1');

			expect(result.termsAccepted).toBe(true);
			expect(result.privacyAccepted).toBe(true);
			expect(result.crossBorderAccepted).toBe(false);
			expect(result.needsReconsent).toBe(true);
		});

		// #5040: 判定は本人単位。世帯の別の保護者の同意を本人の判定に流用しない。
		it('userId を 3 種すべての検索に渡す（本人単位で引く）', async () => {
			const { checkConsent } = await import('../../../src/lib/server/services/consent-service');
			mockFindLatestConsent.mockResolvedValue(undefined);

			await checkConsent('tenant-1', 'user-b');

			expect(mockFindLatestConsent).toHaveBeenCalledTimes(3);
			expect(mockFindLatestConsent.mock.calls.map((c) => [c[1], c[2]])).toEqual([
				['terms', 'user-b'],
				['privacy', 'user-b'],
				['cross-border', 'user-b'],
			]);
		});

		it('世帯の他の保護者が同意済みでも、本人の記録が無ければ needsReconsent=true', async () => {
			const {
				checkConsent,
				CURRENT_TERMS_VERSION,
				CURRENT_PRIVACY_VERSION,
				CURRENT_CROSS_BORDER_VERSION,
			} = await import('../../../src/lib/server/services/consent-service');
			const versionByType: Record<string, string> = {
				terms: CURRENT_TERMS_VERSION,
				privacy: CURRENT_PRIVACY_VERSION,
				'cross-border': CURRENT_CROSS_BORDER_VERSION,
			};
			// 記録は user-a のものだけ。user-a で引けば同意済み、user-b で引けば何も無い。
			mockFindLatestConsent.mockImplementation(
				async (_tenantId: string, type: string, userId?: string) =>
					userId === 'user-a' ? ({ version: versionByType[type] } as ConsentRecord) : undefined,
			);

			expect((await checkConsent('tenant-1', 'user-a')).needsReconsent).toBe(false);
			expect((await checkConsent('tenant-1', 'user-b')).needsReconsent).toBe(true);
		});

		it('同意記録がない場合 needsReconsent=true', async () => {
			const { checkConsent } = await import('../../../src/lib/server/services/consent-service');

			mockFindLatestConsent.mockResolvedValue(undefined);

			const result = await checkConsent('tenant-1');

			expect(result.needsReconsent).toBe(true);
			expect(result.termsAccepted).toBe(false);
			expect(result.privacyAccepted).toBe(false);
			expect(result.crossBorderAccepted).toBe(false);
		});
	});

	describe('recordConsent', () => {
		it('指定した種別の同意を記録する', async () => {
			const {
				recordConsent,
				CURRENT_TERMS_VERSION,
				CURRENT_PRIVACY_VERSION,
				CURRENT_CROSS_BORDER_VERSION,
			} = await import('../../../src/lib/server/services/consent-service');

			mockRecordConsent.mockImplementation(async (input: { type: string; version: string }) => ({
				...input,
				consentedAt: '2026-03-29T00:00:00Z',
			}));

			const records = await recordConsent(
				't-1',
				'u-1',
				['terms', 'privacy', 'cross-border'],
				'127.0.0.1',
				'Mozilla/5.0',
			);

			expect(records).toHaveLength(3);
			expect(mockRecordConsent).toHaveBeenCalledTimes(3);
			expect(mockRecordConsent).toHaveBeenCalledWith(
				expect.objectContaining({ tenantId: 't-1', type: 'terms', version: CURRENT_TERMS_VERSION }),
			);
			expect(mockRecordConsent).toHaveBeenCalledWith(
				expect.objectContaining({
					tenantId: 't-1',
					type: 'privacy',
					version: CURRENT_PRIVACY_VERSION,
				}),
			);
			// #4497: 越境移転同意も terms/privacy と同型に version/ip/ua 付きで記録される
			expect(mockRecordConsent).toHaveBeenCalledWith(
				expect.objectContaining({
					tenantId: 't-1',
					userId: 'u-1',
					type: 'cross-border',
					version: CURRENT_CROSS_BORDER_VERSION,
					ipAddress: '127.0.0.1',
					userAgent: 'Mozilla/5.0',
				}),
			);
		});
	});

	describe('getConsentHistory', () => {
		it('テナントの全同意履歴を返す', async () => {
			const { getConsentHistory } = await import(
				'../../../src/lib/server/services/consent-service'
			);

			const mockRecords: ConsentRecord[] = [
				{
					tenantId: 't-1',
					userId: 'u-1',
					type: 'terms',
					version: '2026-03-29',
					consentedAt: '2026-03-29T00:00:00Z',
					ipAddress: '127.0.0.1',
					userAgent: 'test',
				},
			];
			mockFindAllConsents.mockResolvedValue(mockRecords);

			const result = await getConsentHistory('t-1');

			expect(result).toEqual(mockRecords);
			expect(mockFindAllConsents).toHaveBeenCalledWith('t-1');
		});
	});
});
