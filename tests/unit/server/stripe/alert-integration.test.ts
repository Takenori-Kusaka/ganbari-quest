// tests/unit/server/stripe/alert-integration.test.ts
//
// Phase 7 #2735 / QA Adversarial security 軸 follow-up: silent degradation 強化検証。
//
// PR #2727 (#2720) で配備済の `notifyStripeAlert` wrapper が、price-cache fallback 経路で
// **実 implementation 経由** で正しく発火することを end-to-end で検証する。
//
// 既存 test との差分:
//   - `tests/unit/server/stripe/alert.test.ts`: notifyStripeAlert 単体の動作 (mock 経由)
//   - `tests/unit/server/stripe/lookup-key-config.test.ts`: getPriceId → alert dispatch (alert を mock)
//   - **本 test**: alert.ts 実 implementation を通して discord-alert + logger まで到達する end-to-end
//
// 検証対象:
//   - kind=`stripe-lookup-failed` (Phase 6 子 5 §6 R4 SSOT) 経路で
//     (1) logger.warn が CloudWatch Logs Insights 検索可能な structured context で出力
//     (2) sendDiscordAlert が fire-and-forget で起動 (await 不要、課金 path をブロックしない)
//     (3) tags (plan / lookupKey / fallbackUsed) が context に含まれる
//
// 設計 SSOT:
//   - docs/decisions/0059-phase7-cutover-sequence.md §「結果」§2 kill switch
//   - docs/design/billing-redesign/phase6-rollback-and-kill-switches.md §3 §6 alert SSOT
//   - src/lib/server/stripe/alert.ts (PR #2727、本 test の対象)
//   - src/lib/server/stripe/config.ts L189-232 getPriceId fallback 経路

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// discord-alert と logger を mock (alert.ts 経由で呼ばれることを assert)
vi.mock('../../../../src/lib/server/discord-alert', () => ({
	sendDiscordAlert: vi.fn(),
}));
vi.mock('../../../../src/lib/server/logger', () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		critical: vi.fn(),
	},
}));
// price-cache を mock (Stripe API 障害を simulate)
vi.mock('../../../../src/lib/server/stripe/price-cache', () => ({
	getPriceByLookupKey: vi.fn(),
}));

import { sendDiscordAlert } from '#lib/server/discord-alert.ts';
import { logger } from '#lib/server/logger.ts';
import { notifyStripeAlert, notifyStripeAlertAsync } from '#lib/server/stripe/alert.ts';
import { getPriceId } from '#lib/server/stripe/config.ts';
import { getPriceByLookupKey } from '#lib/server/stripe/price-cache.ts';

const sendDiscordAlertMock = vi.mocked(sendDiscordAlert);
const loggerWarnMock = vi.mocked(logger.warn);
const getPriceByLookupKeyMock = vi.mocked(getPriceByLookupKey);

const ENV_KEYS = ['USE_LOOKUP_KEY', 'STRIPE_PRICE_STANDARD_MONTHLY', 'STRIPE_PRICE_FAMILY_MONTHLY'];

function clearEnvKeys() {
	for (const key of ENV_KEYS) {
		delete process.env[key];
	}
}

let originalEnv: Record<string, string | undefined> = {};

beforeEach(() => {
	originalEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
	clearEnvKeys();
	sendDiscordAlertMock.mockReset();
	sendDiscordAlertMock.mockResolvedValue(undefined);
	loggerWarnMock.mockReset();
	getPriceByLookupKeyMock.mockReset();
});

afterEach(() => {
	clearEnvKeys();
	for (const [k, v] of Object.entries(originalEnv)) {
		if (v !== undefined) process.env[k] = v;
	}
});

describe('silent degradation end-to-end (#2735 / kill switch fallback alert 統合)', () => {
	it('getPriceId fallback → notifyStripeAlert → logger.warn + sendDiscordAlert まで到達 (silent degradation 解消の end-to-end 証跡)', async () => {
		// scenario: USE_LOOKUP_KEY=true で Stripe API が 500 を返した kill switch fallback
		process.env.USE_LOOKUP_KEY = 'true';
		process.env.STRIPE_PRICE_STANDARD_MONTHLY = 'price_env_fallback';
		getPriceByLookupKeyMock.mockRejectedValue(new Error('Stripe API 500 Internal Server Error'));

		const result = await getPriceId('standard');

		// 1. 課金 path は env var fallback で継続 (kill switch 動作)
		expect(result).toBe('price_env_fallback');

		// 2. logger.warn が CloudWatch Logs Insights 検索可能な structured context で出力
		//    (Sentry SaaS 統合は別 Issue、本 test では logger 経由の structured log のみ assert)
		expect(loggerWarnMock).toHaveBeenCalledTimes(1);
		const loggerArgs = loggerWarnMock.mock.calls[0];
		const loggerMsg = loggerArgs?.[0] as string;
		const loggerCtx = loggerArgs?.[1];

		expect(loggerMsg).toContain('[stripe-alert] stripe-lookup-failed');
		expect(loggerCtx?.service).toBe('stripe');
		expect(loggerCtx?.context).toMatchObject({
			kind: 'stripe-lookup-failed',
			plan: 'standard',
			lookupKey: 'standard_monthly',
			fallbackUsed: true,
		});

		// 3. sendDiscordAlert が fire-and-forget で起動 (await 不要)
		expect(sendDiscordAlertMock).toHaveBeenCalledTimes(1);
		const discordCall = sendDiscordAlertMock.mock.calls[0]?.[0];
		expect(discordCall?.level).toBe('error');
		expect(discordCall?.message).toContain('[stripe-lookup-failed]');
		expect(discordCall?.errorSummary).toContain('lookup_failed:standard_monthly');
	});

	it('致命 path (lookup_key + env var 双方 NG) でも notifyStripeAlert は起動する (fallbackUsed=false)', async () => {
		// scenario: USE_LOOKUP_KEY=true で Stripe API 障害 + env var も未配備の最悪 case
		// 課金 path は throw するが、Discord alert は必ず起動して observability を担保する
		process.env.USE_LOOKUP_KEY = 'true';
		// env var は未配備
		getPriceByLookupKeyMock.mockRejectedValue(new Error('INVALID_LOOKUP_KEY: premium_monthly'));

		await expect(getPriceId('premium')).rejects.toThrowError(/MISSING_PRICE_ID/);

		expect(loggerWarnMock).toHaveBeenCalledTimes(1);
		const loggerCtx = loggerWarnMock.mock.calls[0]?.[1]?.context as Record<string, unknown>;
		expect(loggerCtx?.kind).toBe('stripe-lookup-failed');
		expect(loggerCtx?.fallbackUsed).toBe(false); // ← 致命 path の signal

		expect(sendDiscordAlertMock).toHaveBeenCalledTimes(1);
		const discordCall = sendDiscordAlertMock.mock.calls[0]?.[0];
		expect(discordCall?.message).toContain('課金 path 停止');
	});

	it('Discord alert dispatch 失敗 (5xx) でも getPriceId 自体は成功する (fire-and-forget 整合、課金 path 非ブロッキング)', async () => {
		process.env.USE_LOOKUP_KEY = 'true';
		process.env.STRIPE_PRICE_STANDARD_MONTHLY = 'price_env_fallback';
		getPriceByLookupKeyMock.mockRejectedValue(new Error('Stripe API timeout'));
		// Discord webhook 自体も 5xx で失敗
		sendDiscordAlertMock.mockRejectedValueOnce(new Error('Discord webhook 503'));

		// getPriceId は throw しない (fire-and-forget、課金 path 継続)
		const result = await getPriceId('standard');
		expect(result).toBe('price_env_fallback');

		// microtask flush で alert dispatch の .catch() を起動
		await new Promise((r) => setImmediate(r));

		// logger.warn は 2 回呼ばれる (1: alert 主体、2: dispatch failure)
		expect(loggerWarnMock.mock.calls.length).toBeGreaterThanOrEqual(2);
		// sendDiscordAlert は 1 回のみ (recursive alert 抑制、alert.ts L100-106 整合)
		expect(sendDiscordAlertMock).toHaveBeenCalledTimes(1);
	});

	it('正常 path (lookup_key 解決成功) では alert を起動しない (Discord channel ノイズ防止)', async () => {
		process.env.USE_LOOKUP_KEY = 'true';
		getPriceByLookupKeyMock.mockResolvedValue('price_lookup_success');

		const result = await getPriceId('standard');
		expect(result).toBe('price_lookup_success');

		expect(loggerWarnMock).not.toHaveBeenCalled();
		expect(sendDiscordAlertMock).not.toHaveBeenCalled();
	});

	it('CloudWatch Logs Insights query 例 (kind フィルタ) と整合する context structure を出力', async () => {
		// 本 test は alert.ts L82-92 の logger.warn 第 2 引数の structure を SSOT として固定する。
		// CloudWatch Logs Insights query:
		//   fields @timestamp, message, service, context.kind, context.plan, context.lookupKey, context.fallbackUsed
		//   | filter service = "stripe" and context.kind = "stripe-lookup-failed"
		//   | sort @timestamp desc
		//   | limit 50
		// この query が成立するためには context.kind が **第 2 引数 .context** に必ず存在する必要がある。
		process.env.USE_LOOKUP_KEY = 'true';
		process.env.STRIPE_PRICE_FAMILY_MONTHLY = 'price_env_fallback';
		getPriceByLookupKeyMock.mockRejectedValue(new Error('Stripe API timeout'));

		// getPriceId 完了まで await (notifyStripeAlert は内部で同期的に logger.warn 呼出)
		await getPriceId('premium');

		expect(loggerWarnMock).toHaveBeenCalled();
		const callArgs = loggerWarnMock.mock.calls[0];
		const ctx = callArgs?.[1];

		// CloudWatch Logs Insights query 適合: service + context.kind の 2 field 必須
		expect(ctx).toHaveProperty('service', 'stripe');
		expect(ctx).toHaveProperty('context');
		expect(ctx?.context).toHaveProperty('kind', 'stripe-lookup-failed');
		expect(ctx?.context).toHaveProperty('plan');
		expect(ctx?.context).toHaveProperty('lookupKey');
		expect(ctx?.context).toHaveProperty('fallbackUsed');
	});
});

// ---------------------------------------------------------------------------
// #4102 (QM 指摘 M1 / M2 / M6): alert が「鳴ったあと使えるか」の境界検証。
//
// 守る不変条件:
//   [T1] tags が Discord に**実際に届く** (embed の Details field)
//   [T2] tags が CloudWatch にも届く (logger は console に message 本文しか出さないため、
//        structured context だけに置くと Lambda 上では消える)
//   [T3] 実送出 payload に PII (email) が載らない — 引数ではなく送出内容を見る (ADR-0006)
//   [T4] await 版は送信完了まで待つ (cron の Lambda freeze で通知が消えないこと)
//
// 既存 test との差分: monitor 側の test は `notifyStripeAlert` を丸ごと mock するため、
// 「tags が外に出るか」を 1 層手前で見失う。本 describe は alert.ts の実装を通す。
// ---------------------------------------------------------------------------
describe('#4102 alert の triage 情報が実際に外へ出る (runbook 実行可能性)', () => {
	const TRIAGE_OPTIONS = {
		kind: 'stripe-webhook-undelivered' as const,
		message: 'Stripe webhook が 30 分以上未完了です',
		errorSummary: 'stripe-webhook-undelivered',
		tags: {
			staleCount: 2,
			oldestEventId: 'evt_oldest_1',
			sampleCheckoutEventId: 'evt_checkout_9',
			sampleCheckoutReason: 'no-subscription',
			truncated: false,
		},
	};

	it('[T1] runbook が参照する event id が Discord へ送る payload に載る', async () => {
		await notifyStripeAlertAsync(TRIAGE_OPTIONS);

		expect(sendDiscordAlertMock).toHaveBeenCalledTimes(1);
		const payload = JSON.stringify(sendDiscordAlertMock.mock.calls[0]?.[0]);
		// runbook §2.3 の手順 1 (oldestEventId を Stripe で開く) / 手順 3 (sampleCheckoutEventId
		// から checkout session を開く) が実行可能であること
		expect(payload).toContain('evt_oldest_1');
		expect(payload).toContain('evt_checkout_9');
		expect(payload).toContain('no-subscription');
	});

	it('[T2] 同じ id が logger の message 本文にも載る (CloudWatch は context を出さない)', async () => {
		await notifyStripeAlertAsync(TRIAGE_OPTIONS);

		// 第 1 引数 = console に出る本文。第 2 引数の context は writeLog が捨てるため当てにできない
		const loggerMessage = loggerWarnMock.mock.calls[0]?.[0] as string;
		expect(loggerMessage).toContain('evt_oldest_1');
		expect(loggerMessage).toContain('evt_checkout_9');
	});

	it('[T3] 実送出 payload に顧客 email が載らない (引数ではなく送出内容で検証)', async () => {
		await notifyStripeAlertAsync({
			kind: 'stripe-webhook-undelivered',
			message: 'checkout の顧客は secret-parent@example.com です',
			errorSummary: 'stripe-webhook-undelivered',
			tags: { customerEmail: 'other-parent@example.com', oldestEventId: 'evt_keep_1' },
		});

		const payload = JSON.stringify(sendDiscordAlertMock.mock.calls[0]?.[0]);
		expect(payload).not.toContain('secret-parent@example.com');
		expect(payload).not.toContain('other-parent@example.com');
		// Stripe 内部 ID は triage に必須なので redact されない
		expect(payload).toContain('evt_keep_1');
	});

	it('[T4] await 版は送信完了まで待つ / fire-and-forget 版は待たない', async () => {
		let delivered = false;
		let releaseSend: () => void = () => {};
		const sendGate = new Promise<void>((resolve) => {
			releaseSend = resolve;
		});
		sendDiscordAlertMock.mockImplementation(async () => {
			await sendGate;
			delivered = true;
		});

		// fire-and-forget 版: 呼び出しから戻った時点では送信は完了していない
		//   (cron がこの状態でレスポンスを返すと Lambda freeze で送信が消える)
		notifyStripeAlert(TRIAGE_OPTIONS);
		expect(delivered).toBe(false);

		// await 版: 完了するまで戻らない
		const pending = notifyStripeAlertAsync(TRIAGE_OPTIONS);
		expect(delivered).toBe(false);
		releaseSend();
		await pending;
		expect(delivered).toBe(true);
	});

	it('[T5] Discord 送信が失敗しても await 版は throw しない (呼び出し側の業務処理を壊さない)', async () => {
		sendDiscordAlertMock.mockRejectedValueOnce(new Error('Discord webhook 503'));

		await expect(notifyStripeAlertAsync(TRIAGE_OPTIONS)).resolves.toBeUndefined();
		// 送信失敗自体は log に残る (沈黙させない)
		expect(loggerWarnMock.mock.calls.length).toBeGreaterThanOrEqual(2);
	});
});
