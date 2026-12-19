import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock push-subscription-repo
vi.mock('#lib/server/db/push-subscription-repo.ts', () => ({
	findByTenant: vi.fn(),
	findByEndpoint: vi.fn(),
	insert: vi.fn(),
	deleteByEndpoint: vi.fn(),
	insertLog: vi.fn(),
	countLogsBetween: vi.fn(),
	findRecentLogs: vi.fn(),
}));

// Mock settings-repo
vi.mock('#lib/server/db/settings-repo.ts', () => ({
	getSetting: vi.fn(),
	setSetting: vi.fn(),
	getSettings: vi.fn(),
}));

// Mock web-push
vi.mock('web-push', () => ({
	setVapidDetails: vi.fn(),
	sendNotification: vi.fn(),
}));

// Mock logger
vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import * as webpush from 'web-push';
import {
	countLogsBetween,
	deleteByEndpoint,
	findByTenant,
	insertLog,
} from '#lib/server/db/push-subscription-repo.ts';
import { getSettings } from '#lib/server/db/settings-repo.ts';
import { logger } from '#lib/server/logger.ts';
import {
	canSendNotification,
	getNotificationSettings,
	isQuietHours,
	sendAchievementNotification,
	sendPushNotification,
} from '#lib/server/services/notification-service.ts';

const mockFindByTenant = vi.mocked(findByTenant);
const mockDeleteByEndpoint = vi.mocked(deleteByEndpoint);
const mockInsertLog = vi.mocked(insertLog);
const mockCountLogsBetween = vi.mocked(countLogsBetween);
const mockGetSettings = vi.mocked(getSettings);
const mockSendNotification = vi.mocked(webpush.sendNotification);

describe('notification-service', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		process.env.AUTH_MODE = 'cognito';
		process.env.VAPID_PUBLIC_KEY = 'test-public-key';
		process.env.VAPID_PRIVATE_KEY = 'test-private-key';
		process.env.VAPID_SUBJECT = 'mailto:test@example.com';

		mockGetSettings.mockResolvedValue({});
		mockInsertLog.mockResolvedValue({
			id: '1',
			tenantId: 'T1',
			notificationType: 'test',
			title: 'test',
			body: 'test',
			sentAt: '2026-04-01T12:00:00.000Z',
			success: 1,
			errorMessage: null,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		process.env.AUTH_MODE = undefined;
		process.env.VAPID_PUBLIC_KEY = undefined;
		process.env.VAPID_PRIVATE_KEY = undefined;
		process.env.VAPID_SUBJECT = undefined;
	});

	/** 昼間 JST (12:00 JST = 03:00 UTC) にタイマーを設定 */
	function setDaytimeJST() {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-04-01T03:00:00Z'));
	}

	// ============================================================
	// isQuietHours
	// ============================================================

	describe('isQuietHours', () => {
		it('21:00-07:00 ラップアラウンド: 22:00 JST はサイレント', () => {
			const date = new Date('2026-04-01T13:00:00Z'); // 22:00 JST
			expect(isQuietHours(date, '21:00', '07:00')).toBe(true);
		});

		it('21:00-07:00 ラップアラウンド: 03:00 JST はサイレント', () => {
			const date = new Date('2026-04-01T18:00:00Z'); // 03:00 JST
			expect(isQuietHours(date, '21:00', '07:00')).toBe(true);
		});

		it('21:00-07:00 ラップアラウンド: 12:00 JST は非サイレント', () => {
			const date = new Date('2026-04-01T03:00:00Z'); // 12:00 JST
			expect(isQuietHours(date, '21:00', '07:00')).toBe(false);
		});

		it('21:00-07:00 ラップアラウンド: 20:59 JST は非サイレント', () => {
			const date = new Date('2026-04-01T11:59:00Z'); // 20:59 JST
			expect(isQuietHours(date, '21:00', '07:00')).toBe(false);
		});

		it('09:00-17:00 通常範囲: 12:00 JST はサイレント', () => {
			const date = new Date('2026-04-01T03:00:00Z'); // 12:00 JST
			expect(isQuietHours(date, '09:00', '17:00')).toBe(true);
		});

		it('09:00-17:00 通常範囲: 08:00 JST は非サイレント', () => {
			const date = new Date('2026-03-31T23:00:00Z'); // 08:00 JST
			expect(isQuietHours(date, '09:00', '17:00')).toBe(false);
		});
	});

	// ============================================================
	// getNotificationSettings
	// ============================================================

	describe('getNotificationSettings', () => {
		it('デフォルト値を返す（設定未保存時）', async () => {
			mockGetSettings.mockResolvedValue({});
			const s = await getNotificationSettings('T1');
			expect(s.remindersEnabled).toBe(true);
			expect(s.reminderTime).toBe('09:00');
			expect(s.streakEnabled).toBe(true);
			expect(s.achievementsEnabled).toBe(true);
			expect(s.quietStart).toBe('21:00');
			expect(s.quietEnd).toBe('07:00');
		});

		it('保存済み値を返す', async () => {
			mockGetSettings.mockResolvedValue({
				notification_reminders_enabled: 'false',
				notification_reminder_time: '08:00',
				notification_achievements_enabled: 'false',
				notification_quiet_start: '22:00',
				notification_quiet_end: '06:00',
			});
			const s = await getNotificationSettings('T1');
			expect(s.remindersEnabled).toBe(false);
			expect(s.reminderTime).toBe('08:00');
			expect(s.achievementsEnabled).toBe(false);
			expect(s.quietStart).toBe('22:00');
			expect(s.quietEnd).toBe('06:00');
		});
	});

	// ============================================================
	// canSendNotification
	// ============================================================

	describe('canSendNotification', () => {
		it('3通以上送信済みの場合 false', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(3);
			expect(await canSendNotification('T1')).toBe(false);
		});

		it('制限内＋非サイレント時間帯で true', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(1);
			expect(await canSendNotification('T1')).toBe(true);
		});

		it('サイレント時間帯で false', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-04-01T13:00:00Z')); // 22:00 JST
			mockCountLogsBetween.mockResolvedValue(0);
			expect(await canSendNotification('T1')).toBe(false);
		});

		// #4706 PO 決裁 (2026-10-08): 達成通知は 1 日 1 通。ストリーク警告 / リマインダーが押し出されない。
		describe('達成通知の日次上限 (#4706)', () => {
			/** 当日の送信済みログを種別つきで持ち、countLogsBetween の種別フィルタを再現する。 */
			function stubTodayLogs(sentTypes: string[]) {
				mockCountLogsBetween.mockImplementation(
					async (_t: string, _from: string, _to: string, types?: readonly string[]) =>
						types ? sentTypes.filter((t) => types.includes(t)).length : sentTypes.length,
				);
			}

			it('達成通知を 1 通送った後の 2 通目 (achievement / level_up どちらも) は送らない', async () => {
				setDaytimeJST();
				stubTodayLogs(['achievement']);
				expect(await canSendNotification('T1', 'achievement')).toBe(false);
				expect(await canSendNotification('T1', 'level_up')).toBe(false);
			});

			it('その日まだ達成通知が 0 通なら送れる', async () => {
				setDaytimeJST();
				stubTodayLogs([]);
				expect(await canSendNotification('T1', 'achievement')).toBe(true);
				expect(await canSendNotification('T1', 'level_up')).toBe(true);
			});

			it('達成通知が上限に達していても、リマインダーとストリーク警告は送れる (押し出されない)', async () => {
				setDaytimeJST();
				stubTodayLogs(['achievement']);
				expect(await canSendNotification('T1', 'reminder')).toBe(true);
				expect(await canSendNotification('T1', 'streak_warning')).toBe(true);
			});

			it('朝に達成通知 1 + リマインダー 1 を送った後でも、夜のストリーク警告が送れる', async () => {
				setDaytimeJST();
				stubTodayLogs(['reminder', 'achievement']);
				expect(await canSendNotification('T1', 'streak_warning')).toBe(true);
				// さらに達成通知を足そうとしても止まる (全体の枠を食わない)
				expect(await canSendNotification('T1', 'achievement')).toBe(false);
			});

			it('全体の上限 (3 通) は種別によらず効く', async () => {
				setDaytimeJST();
				stubTodayLogs(['reminder', 'streak_warning', 'monthly_habit']);
				expect(await canSendNotification('T1', 'streak_warning')).toBe(false);
			});

			it('sendPushNotification も種別を渡し、達成通知の 2 通目は送信しない', async () => {
				setDaytimeJST();
				stubTodayLogs(['achievement']);
				const result = await sendPushNotification('T1', 'achievement', 'T', 'B');
				expect(result).toEqual({ sent: 0, failed: 0 });
				expect(mockSendNotification).not.toHaveBeenCalled();
			});
		});
	});

	// ============================================================
	// sendPushNotification
	// ============================================================

	describe('sendPushNotification', () => {
		it('ローカルモード: ログ出力のみ（web-push呼ばない）', async () => {
			process.env.AUTH_MODE = 'local';
			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result).toEqual({ sent: 1, failed: 0 });
			expect(mockSendNotification).not.toHaveBeenCalled();
			expect(mockInsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ tenantId: 'T1', notificationType: 'test', success: true }),
			);
		});

		it('全subscription宛に送信', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/push1',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/push2',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'owner',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result.sent).toBe(2);
			expect(result.failed).toBe(0);
			expect(mockSendNotification).toHaveBeenCalledTimes(2);
		});

		// #4706: 鍵が配られて初めて本番で HTTP を出す経路。push サービスが応答しないと、子供の記録
		// リクエスト (達成通知) と 30 秒 Lambda 内の cron が止まるため、1 送信ごとに timeout を渡す。
		it('push サービスへの送信に timeout を渡す', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/push1',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			await sendPushNotification('T1', 'test', 'Title', 'Body');
			const options = mockSendNotification.mock.calls[0]?.[2] as { timeout?: number } | undefined;
			expect(options?.timeout).toBeGreaterThan(0);
			expect(options?.timeout).toBeLessThanOrEqual(10_000);
		});

		// #4706: 購読 0 件で送れなかったことをログで追えるようにする (鍵の配布直後は全テナントがこの状態)
		it('購読が 0 件ならその旨をログに残して送信しない', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([]);

			const result = await sendPushNotification('T1', 'reminder', 'Title', 'Body');
			expect(result).toEqual({ sent: 0, failed: 0 });
			expect(mockSendNotification).not.toHaveBeenCalled();
			expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
				expect.stringContaining('購読'),
				expect.objectContaining({
					context: expect.objectContaining({ tenantId: 'T1', notificationType: 'reminder' }),
				}),
			);
		});

		it('410応答で stale subscription を削除', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/stale',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockRejectedValue({ statusCode: 410 });

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result.sent).toBe(0);
			expect(result.failed).toBe(1);
			expect(mockDeleteByEndpoint).toHaveBeenCalledWith(
				'https://fcm.googleapis.com/fcm/send/stale',
				'T1',
			);
		});

		// ============================================================
		// #1593 (ADR-0023 I6): Anti-engagement / COPPA 構造的防御
		// ============================================================

		it('#1593 child role の subscription への送信を二重防御で skip', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/parent-device',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/child-device',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					// NOTE: 型上は parent | owner だが、過去レコードや bug 経由で混入した
					// 想定で `as never` キャストして child を注入 (二重防御の検証目的)。
					subscriberRole: 'child' as never,
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			// 親端末のみ送信、子端末は skip
			expect(result.sent).toBe(1);
			expect(result.failed).toBe(0);
			expect(mockSendNotification).toHaveBeenCalledTimes(1);
			// child 端末の endpoint には絶対に送られない
			const calledEndpoints = mockSendNotification.mock.calls.map(
				(call) => (call[0] as { endpoint: string }).endpoint,
			);
			expect(calledEndpoints).toContain('https://fcm.googleapis.com/fcm/send/parent-device');
			expect(calledEndpoints).not.toContain('https://fcm.googleapis.com/fcm/send/child-device');
		});

		it('#1593 不明な subscriber_role の subscription への送信を skip', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/unknown-role-device',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'guest' as never, // 想定外 role
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			// 全 subscription が想定外 role → 0 件送信
			expect(result.sent).toBe(0);
			expect(result.failed).toBe(0);
			expect(mockSendNotification).not.toHaveBeenCalled();
		});

		it('#1593 全 subscription が child role の場合 0 件で完結', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/child1',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'child' as never,
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/child2',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'child' as never,
					createdAt: '',
				},
			]);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result).toEqual({ sent: 0, failed: 0 });
			expect(mockSendNotification).not.toHaveBeenCalled();
		});

		it('VAPID未設定時はスキップ', async () => {
			setDaytimeJST();
			process.env.VAPID_PUBLIC_KEY = '';
			process.env.VAPID_PRIVATE_KEY = '';
			mockCountLogsBetween.mockResolvedValue(0);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result).toEqual({ sent: 0, failed: 0 });
			expect(mockSendNotification).not.toHaveBeenCalled();
		});

		it('subscription なしの場合 0 件返却', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([]);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result).toEqual({ sent: 0, failed: 0 });
		});

		it('#3404 allowlist 外 endpoint (internal host) への送信を skip (送信側 SSRF defense-in-depth)', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/legit',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					// 過去レコード混入 / repo 直 insert で入った allowlist 外 (internal host) endpoint。
					// subscribe 検証 (#3188) を通らず DB に入った想定。送信側で skip されること。
					endpoint: 'https://169.254.169.254/latest/meta-data/',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			// 正規 endpoint のみ送信、internal host は skip
			expect(result.sent).toBe(1);
			expect(mockSendNotification).toHaveBeenCalledTimes(1);
			const calledEndpoints = mockSendNotification.mock.calls.map(
				(call) => (call[0] as { endpoint: string }).endpoint,
			);
			expect(calledEndpoints).toContain('https://fcm.googleapis.com/fcm/send/legit');
			expect(calledEndpoints).not.toContain('https://169.254.169.254/latest/meta-data/');
		});

		it('#3421 allowlist 外 endpoint は deleteByEndpoint で cleanup される (stale 410/404 と対称化)', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/legit',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					endpoint: 'https://169.254.169.254/latest/meta-data/',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			await sendPushNotification('T1', 'test', 'Title', 'Body');
			// allowlist 外 endpoint が DB から削除される (毎回 skip で蓄積しないように)
			expect(mockDeleteByEndpoint).toHaveBeenCalledWith(
				'https://169.254.169.254/latest/meta-data/',
				'T1',
			);
			// 正規 endpoint は削除されない
			expect(mockDeleteByEndpoint).not.toHaveBeenCalledWith(
				'https://fcm.googleapis.com/fcm/send/legit',
				'T1',
			);
		});

		it('#3455 allowlist 網羅漏れ (https の新ベンダー host) は skip のみで削除されない (正規購読の恒久喪失防止)', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/legit',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					// https + 公開だが allowlist 未登録 (= ベンダーが push host を新設/移行した想定)。
					// 静的 allowlist の網羅漏れにすぎず、allowlist 追記で可逆回復できる正規購読。
					// → 送信は skip するが DB からは削除しない (不可逆破壊を回避)。
					endpoint: 'https://push.new-vendor.example.com/abc123',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '3',
					tenantId: 'T1',
					// 確定 SSRF (loopback)。これは削除して安全。
					endpoint: 'https://127.0.0.1/internal',
					keysP256dh: 'p3',
					keysAuth: 'a3',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');

			// 正規 allowlist host のみ送信
			expect(result.sent).toBe(1);
			const calledEndpoints = mockSendNotification.mock.calls.map(
				(call) => (call[0] as { endpoint: string }).endpoint,
			);
			expect(calledEndpoints).toEqual(['https://fcm.googleapis.com/fcm/send/legit']);

			// allowlist-miss の新ベンダー host は送信 skip されるが **削除されない** (核心 assertion)
			expect(mockDeleteByEndpoint).not.toHaveBeenCalledWith(
				'https://push.new-vendor.example.com/abc123',
				'T1',
			);
			// 正規 endpoint も削除されない
			expect(mockDeleteByEndpoint).not.toHaveBeenCalledWith(
				'https://fcm.googleapis.com/fcm/send/legit',
				'T1',
			);
			// 確定 SSRF (loopback) のみ削除される
			expect(mockDeleteByEndpoint).toHaveBeenCalledWith('https://127.0.0.1/internal', 'T1');
			expect(mockDeleteByEndpoint).toHaveBeenCalledTimes(1);
		});

		it('#3455 cleanup の deleteByEndpoint 失敗は有効 subscriber 配信を巻き込まない (try/catch 隔離)', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://fcm.googleapis.com/fcm/send/legit',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
				{
					id: '2',
					tenantId: 'T1',
					endpoint: 'https://169.254.169.254/latest/meta-data/',
					keysP256dh: 'p2',
					keysAuth: 'a2',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			// cleanup の削除が DB 例外を throw しても、有効 subscriber 配信は継続する
			mockDeleteByEndpoint.mockRejectedValue(new Error('DB connection lost'));
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');

			// delete が失敗しても有効な endpoint への配信は完遂する (可用性退行なし)
			expect(result.sent).toBe(1);
			expect(mockSendNotification).toHaveBeenCalledTimes(1);
			const calledEndpoints = mockSendNotification.mock.calls.map(
				(call) => (call[0] as { endpoint: string }).endpoint,
			);
			expect(calledEndpoints).toContain('https://fcm.googleapis.com/fcm/send/legit');
		});

		it('#3421 全 subscription が allowlist 外で 0 件のとき insertLog に証跡を残す (silent 全消失防止)', async () => {
			setDaytimeJST();
			mockCountLogsBetween.mockResolvedValue(0);
			mockFindByTenant.mockResolvedValue([
				{
					id: '1',
					tenantId: 'T1',
					endpoint: 'https://169.254.169.254/latest/meta-data/',
					keysP256dh: 'p1',
					keysAuth: 'a1',
					userAgent: null,
					subscriberRole: 'parent',
					createdAt: '',
				},
			]);
			mockSendNotification.mockResolvedValue({} as never);

			const result = await sendPushNotification('T1', 'test', 'Title', 'Body');
			expect(result).toEqual({ sent: 0, failed: 0 });
			// 送信は行われない
			expect(mockSendNotification).not.toHaveBeenCalled();
			// 0 件 skip も log に記録される (success=false + allowlist 理由)
			expect(mockInsertLog).toHaveBeenCalledWith(
				expect.objectContaining({
					tenantId: 'T1',
					notificationType: 'test',
					success: false,
					errorMessage: expect.stringContaining('allowlist'),
				}),
			);
		});
	});

	// ============================================================
	// sendAchievementNotification
	// ============================================================

	describe('sendAchievementNotification', () => {
		it('achievements無効時はスキップ', async () => {
			mockGetSettings.mockResolvedValue({ notification_achievements_enabled: 'false' });
			await sendAchievementNotification('T1', {
				childName: 'テスト',
				activityName: '体操',
				totalPoints: 10,
				levelUp: null,
				unlockedAchievements: [],
			});
			expect(mockFindByTenant).not.toHaveBeenCalled();
		});

		it('レベルアップ時はレベルアップ通知', async () => {
			process.env.AUTH_MODE = 'local';
			await sendAchievementNotification('T1', {
				childName: 'テスト',
				activityName: '体操',
				totalPoints: 10,
				levelUp: { newLevel: 5 },
				unlockedAchievements: [],
			});
			expect(mockInsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ notificationType: 'level_up', title: 'レベルアップ！' }),
			);
		});

		it('通常記録時は達成通知', async () => {
			process.env.AUTH_MODE = 'local';
			await sendAchievementNotification('T1', {
				childName: 'テスト',
				activityName: '体操',
				totalPoints: 10,
				levelUp: null,
				unlockedAchievements: [],
			});
			expect(mockInsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ notificationType: 'achievement', title: 'きろく完了！' }),
			);
		});
	});
});
