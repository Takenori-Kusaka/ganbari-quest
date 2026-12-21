// tests/unit/services/cohort-analysis-service.test.ts
// コホート別 LTV / チャーン率推移サービスのユニットテスト (#838)

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUBSCRIPTION_PLAN } from '#lib/domain/constants/subscription-plan.ts';
import { SUBSCRIPTION_STATUS } from '#lib/domain/constants/subscription-status.ts';
import type { Tenant } from '../../../src/lib/server/auth/entities';

// --- Top-level mock fns ---

const mockListAllTenants = vi.fn<() => Promise<Tenant[]>>();
const mockIsStripeEnabled = vi.fn<() => boolean>();

vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		auth: { listAllTenants: mockListAllTenants },
	}),
}));

vi.mock('#lib/server/stripe/client.ts', () => ({
	isStripeEnabled: () => mockIsStripeEnabled(),
	getStripeClient: vi.fn(),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

// --- Import after mocks ---

import {
	getCohortAnalysis,
	RETENTION_DAYS,
	utcMonthKey,
} from '../../../src/lib/server/services/cohort-analysis-service';

// --- Helper ---

function makeTenant(overrides: Partial<Tenant> & { tenantId: string }): Tenant {
	return {
		name: `テナント-${overrides.tenantId}`,
		ownerId: 'owner-1',
		status: SUBSCRIPTION_STATUS.ACTIVE,
		createdAt: '2026-01-15T00:00:00Z',
		updatedAt: '2026-01-15T00:00:00Z',
		...overrides,
	};
}

/** 指定月の日付文字列を生成 */
function monthDate(yearMonth: string, day = 15): string {
	return `${yearMonth}-${String(day).padStart(2, '0')}T00:00:00Z`;
}

/** コホート配列から安全に先頭要素を取得 */
function firstCohort(cohorts: Awaited<ReturnType<typeof getCohortAnalysis>>['cohorts']) {
	const c = cohorts[0];
	if (!c) throw new Error('Expected at least one cohort');
	return c;
}

// =============================================================
// getCohortAnalysis
// =============================================================

describe('getCohortAnalysis', () => {
	// #3449 回帰テストの TZ pin (vacuous test 防止 / failing-test-first 成立条件):
	// 旧バグ (targetMonths をローカル `new Date(y, m-i, 1)` で列挙) は cohort 鍵 (createdAt の UTC 月) と
	// ローカル月がズレる **非 UTC TZ でのみ**顕在化する。CI 既定の UTC では旧 enumeration も UTC と一致し、
	// 月境界テナントが取りこぼされないため旧 (develop) コードでもテストが green = 回帰を検出できない。
	// 本ファイルを Asia/Tokyo に固定し、月末 UTC = JST 翌月になる境界クロック (下記 it.each) で
	// ローカル列挙が UTC コホート鍵から乖離する状況を再現する (UTC enumeration の HEAD のみ PASS)。
	// 注: TZ は Date 呼び出しごとに参照されるため beforeAll/afterAll の runtime set で scope 内に閉じる
	// (process.env.TZ 変更は次の Date 演算から反映、Node 実機検証済)。
	const ORIGINAL_TZ = process.env.TZ;
	beforeAll(() => {
		process.env.TZ = 'Asia/Tokyo';
	});
	afterAll(() => {
		process.env.TZ = ORIGINAL_TZ;
	});

	// 日付固定クロック (#2078 cohort flake の根治): 本サービスは getSignupMonth が
	// `createdAt.slice(0,7)` (UTC) でコホート月を決める一方、targetMonths / 各テストの
	// 月計算は `getMonth()` (ローカル=JST) を使う。両者が混在するため、実日付が UTC↔JST の
	// 月境界を跨ぐ日 (例: 2026-06-29 の「120 日前」= 2026-03-01) には、テナントが UTC 月の
	// コホートに入るのにテスト/targetMonths はローカル月を探す mismatch で retention が null になり、
	// 日付依存 flake を起こす。境界に十分余裕のある月央・正午 UTC に固定して決定的にする
	// (この時刻なら UTC と JST で年月が常に一致し、120 日前も月央のままで境界を跨がない)。
	beforeEach(() => {
		vi.clearAllMocks();
		mockIsStripeEnabled.mockReturnValue(false);
		// Date のみ偽装 (setTimeout 等は本物のまま = async hang 回避)。
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	// #3449 (prod latent バグの不変条件 lock): UTC↔ローカル月混在で月境界 signup テナントが
	// cohort key mismatch で取りこぼされる問題を、UTC 月 SSOT 統一 (utcMonthKey) で根治した。
	// fake clock を複数の境界日で parametrize し、境界テナントが正しい UTC 月コホートに入ることを固定する。
	// TZ pin が実際に効いていることの machine guard (vacuous 回帰の再発防止 / ADR-0061)。
	// この assert が落ちる = TZ pin 不全 = 下記境界テストが UTC で vacuous 化している、を即検出する。
	it('#3449 前提: テスト TZ が Asia/Tokyo に固定され UTC とローカル月の境界が再現される', () => {
		expect(process.env.TZ).toBe('Asia/Tokyo');
		// Asia/Tokyo が効いていれば local 2026-06-01 00:00 = UTC 前日 15:00 (UTC とローカル月の境界が発生)
		expect(new Date(2026, 5, 1).toISOString()).toBe('2026-05-31T15:00:00.000Z');
		// 2026-06-30T23:30Z の local 月は JST で 7 月 (getMonth=6) = 旧コードのローカル列挙が UTC とずれる時刻
		expect(new Date('2026-06-30T23:30:00Z').getMonth()).toBe(6);
	});

	it('#3449: utcMonthKey は境界時刻でも UTC 月を返す (JST 翌月になる UTC 月末も UTC 月)', () => {
		// 2026-05-31T23:00:00Z は JST(+9) では 2026-06-01 09:00 = 翌月。だが UTC 月は 2026-05。
		expect(utcMonthKey(new Date('2026-05-31T23:00:00Z'))).toBe('2026-05');
		expect(utcMonthKey(new Date('2026-06-01T00:00:00Z'))).toBe('2026-06');
		expect(utcMonthKey(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12'); // 年境界
	});

	it.each([
		// [signup createdAt(UTC), 期待 UTC 月コホート]
		['2026-05-31T23:00:00Z', '2026-05'], // UTC 月末 = JST 翌月境界
		['2026-05-01T00:00:00Z', '2026-05'], // UTC 月初
		['2026-06-30T23:30:00Z', '2026-06'], // 当月 UTC 月末 = JST 翌月境界
	])('#3449: 月境界 signup テナント (%s) が UTC 月コホート %s に取りこぼされず計上される', async (createdAt, expectedMonth) => {
		// failing-test-first 成立条件: TZ=Asia/Tokyo + 月末 UTC = JST 翌月になる境界クロックに上書きする。
		// この時刻だと旧コードのローカル列挙 (JST 7 月基準) targetMonths=[2026-06,2026-07] が
		// UTC コホート鍵 2026-05 を含まず取りこぼす → develop (旧) で FAIL。
		// HEAD の UTC 列挙は getUTCMonth=5(6月) 基準で targetMonths=[2026-05,2026-06] のため取りこぼさず PASS。
		vi.setSystemTime(new Date('2026-06-30T23:30:00Z'));
		mockListAllTenants.mockResolvedValue([
			makeTenant({ tenantId: 'boundary', createdAt, plan: SUBSCRIPTION_PLAN.MONTHLY }),
		]);
		// clock UTC=2026-06-30T23:30Z / monthsBack=2 → targetMonths(UTC)=[2026-05, 2026-06]
		const result = await getCohortAnalysis(2);
		const cohort = result.cohorts.find((c) => c.month === expectedMonth);
		expect(cohort, `cohort ${expectedMonth} が targetMonths に存在する`).toBeDefined();
		expect(cohort?.size).toBe(1); // 境界テナントが当該 UTC 月に計上される
	});

	it('テナントが 0 件の場合、空のコホートが返る', async () => {
		mockListAllTenants.mockResolvedValue([]);

		const result = await getCohortAnalysis(3);

		expect(result.cohorts).toHaveLength(3);
		expect(result.arpu).toBe(0);
		expect(result.monthlyChurnRate).toBe(0);
		expect(result.theoreticalLtv).toBe(0);
		expect(result.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});

	it('コホートがサインアップ月でグルーピングされる', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		mockListAllTenants.mockResolvedValue([
			makeTenant({ tenantId: 't1', createdAt: monthDate(thisMonth, 1) }),
			makeTenant({ tenantId: 't2', createdAt: monthDate(thisMonth, 10) }),
			makeTenant({ tenantId: 't3', createdAt: monthDate(thisMonth, 20) }),
		]);

		const result = await getCohortAnalysis(1);

		expect(result.cohorts).toHaveLength(1);
		const cohort = firstCohort(result.cohorts);
		expect(cohort.month).toBe(thisMonth);
		expect(cohort.size).toBe(3);
	});

	it('有料テナントの paidSize が正しく集計される', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: monthDate(thisMonth),
				plan: SUBSCRIPTION_PLAN.MONTHLY,
			}),
			makeTenant({
				tenantId: 't2',
				createdAt: monthDate(thisMonth),
				plan: SUBSCRIPTION_PLAN.FAMILY_MONTHLY,
			}),
			makeTenant({
				tenantId: 't3',
				createdAt: monthDate(thisMonth),
			}),
		]);

		const result = await getCohortAnalysis(1);

		expect(firstCohort(result.cohorts).paidSize).toBe(2);
	});

	it('サンプル不足が正しく判定される（有料コホート < 10）', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		const tenants = [];
		for (let i = 0; i < 5; i++) {
			tenants.push(
				makeTenant({
					tenantId: `t${i}`,
					createdAt: monthDate(thisMonth),
					plan: SUBSCRIPTION_PLAN.MONTHLY,
				}),
			);
		}
		mockListAllTenants.mockResolvedValue(tenants);

		const result = await getCohortAnalysis(1);

		expect(firstCohort(result.cohorts).insufficientSample).toBe(true);
	});

	it('十分なサンプルがある場合は insufficientSample = false', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		const tenants = [];
		for (let i = 0; i < 15; i++) {
			tenants.push(
				makeTenant({
					tenantId: `t${i}`,
					createdAt: monthDate(thisMonth),
					plan: SUBSCRIPTION_PLAN.MONTHLY,
				}),
			);
		}
		mockListAllTenants.mockResolvedValue(tenants);

		const result = await getCohortAnalysis(1);

		expect(firstCohort(result.cohorts).insufficientSample).toBe(false);
	});

	it('ARPU が有料プラン単価の加重平均で計算される', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: monthDate(thisMonth),
				plan: SUBSCRIPTION_PLAN.MONTHLY,
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
			makeTenant({
				tenantId: 't2',
				createdAt: monthDate(thisMonth),
				plan: SUBSCRIPTION_PLAN.FAMILY_MONTHLY,
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
		]);

		const result = await getCohortAnalysis(1);

		// ARPU = (500 + 780) / 2 = 640
		expect(result.arpu).toBe(640);
	});

	it('理論値 LTV = ARPU / 月次解約率 (§7.3)', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		// 10 active paid + 1 terminated this month
		const tenants = [];
		for (let i = 0; i < 10; i++) {
			tenants.push(
				makeTenant({
					tenantId: `t${i}`,
					createdAt: monthDate(thisMonth, 1),
					plan: SUBSCRIPTION_PLAN.MONTHLY,
					status: SUBSCRIPTION_STATUS.ACTIVE,
				}),
			);
		}
		tenants.push(
			makeTenant({
				tenantId: 'terminated',
				createdAt: monthDate(thisMonth, 1),
				plan: SUBSCRIPTION_PLAN.MONTHLY,
				status: SUBSCRIPTION_STATUS.TERMINATED,
				updatedAt: new Date().toISOString(), // terminated this month
			}),
		);
		mockListAllTenants.mockResolvedValue(tenants);

		const result = await getCohortAnalysis(1);

		// churnRate = 1/10 = 0.1
		// theoreticalLtv = 500 / 0.1 = 5000
		expect(result.monthlyChurnRate).toBe(0.1);
		expect(result.theoreticalLtv).toBe(5000);
	});

	it('解約率 0 の場合、理論値 LTV は 0 になる', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: monthDate(thisMonth),
				plan: SUBSCRIPTION_PLAN.MONTHLY,
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
		]);

		const result = await getCohortAnalysis(1);

		expect(result.monthlyChurnRate).toBe(0);
		expect(result.theoreticalLtv).toBe(0);
	});

	it('リテンションが Day N ごとに返される', async () => {
		// #2078: 120 日前のコホートを使い、Day 90 経過判定が確実に true になるよう余裕を持たせる。
		// 旧実装は 100 日前を `monthDate(oldMonth)` (day=15) に丸めていたため、暦の組合せで
		// 実際の経過日数が ~88 日になり Day 90 で eligibleTenants が空 → retention[90] = null になっていた。
		const now = new Date();
		const oldDate = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000);
		const oldMonth = `${oldDate.getFullYear()}-${String(oldDate.getMonth() + 1).padStart(2, '0')}`;

		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: oldDate.toISOString(),
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
		]);

		// 6ヶ月分取得して、古いコホートが含まれるようにする
		const result = await getCohortAnalysis(6);

		const oldCohort = result.cohorts.find((c) => c.month === oldMonth);
		expect(oldCohort).toBeDefined();
		// 120 日以上前なので全 Day N が計算されるはず (ADR-0006 assertion 強化、#2078)
		for (const dayN of RETENTION_DAYS) {
			expect(oldCohort?.retention[dayN]).not.toBeNull();
		}
	});

	it('まだ到来していない Day N は null', async () => {
		const now = new Date();
		const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

		// 本日サインアップ
		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: now.toISOString(),
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
		]);

		const result = await getCohortAnalysis(1);

		const cohort = result.cohorts.find((c) => c.month === thisMonth);
		if (cohort) {
			// Day 90 はまだ到来していない
			expect(cohort.retention[90]).toBeNull();
		}
	});

	it('コホートのない月は size=0 で返される', async () => {
		mockListAllTenants.mockResolvedValue([]);

		const result = await getCohortAnalysis(3);

		for (const cohort of result.cohorts) {
			expect(cohort.size).toBe(0);
			expect(cohort.paidSize).toBe(0);
		}
	});

	it('monthsBack パラメータでコホート数が変わる', async () => {
		mockListAllTenants.mockResolvedValue([]);

		const result3 = await getCohortAnalysis(3);
		const result6 = await getCohortAnalysis(6);

		expect(result3.cohorts).toHaveLength(3);
		expect(result6.cohorts).toHaveLength(6);
	});

	it('terminated テナントの Day N 前解約は retention に反映される', async () => {
		const now = new Date();
		// 60日前にサインアップ
		const signupDate = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
		const signupMonth = `${signupDate.getFullYear()}-${String(signupDate.getMonth() + 1).padStart(2, '0')}`;

		// 5日後に解約（Day 7 前）
		const terminatedDate = new Date(signupDate.getTime() + 5 * 24 * 60 * 60 * 1000);

		mockListAllTenants.mockResolvedValue([
			makeTenant({
				tenantId: 't1',
				createdAt: signupDate.toISOString(),
				status: SUBSCRIPTION_STATUS.ACTIVE,
			}),
			makeTenant({
				tenantId: 't2',
				createdAt: signupDate.toISOString(),
				status: SUBSCRIPTION_STATUS.TERMINATED,
				updatedAt: terminatedDate.toISOString(),
			}),
		]);

		const result = await getCohortAnalysis(6);
		const cohort = result.cohorts.find((c) => c.month === signupMonth);

		if (cohort) {
			// Day 1: t2 はまだ active (terminated は 5日後) → 100%
			expect(cohort.retention[1]).toBe(1.0);
			// Day 7: t2 は 5日目に terminated → Day 7 以降は不在
			// t1 は active なので retained
			expect(cohort.retention[7]).toBe(0.5);
			// Day 30: 同様
			expect(cohort.retention[30]).toBe(0.5);
		}
	});
});

// =============================================================
// RETENTION_DAYS
// =============================================================

describe('RETENTION_DAYS', () => {
	it('6 つのリテンション計測ポイントが定義されている', () => {
		expect(RETENTION_DAYS).toHaveLength(6);
	});

	it('Day 1, 7, 14, 30, 60, 90 が含まれる', () => {
		expect([...RETENTION_DAYS]).toEqual([1, 7, 14, 30, 60, 90]);
	});
});

describe('#3987: チャーン KPI が実データで 0 以外を返す', () => {
	// terminated は退会 (アカウント削除) を意味し、物理削除で families 行ごと消えるため
	// 通常運用では観測されない。解約は「契約終了 (S5) = suspended + subscription なし」で
	// 表現される。旧実装は terminated だけを見ていたため恒常的に 0 を返していた。
	function paidActive(tenantId: string, month: string): Tenant {
		return makeTenant({
			tenantId,
			createdAt: monthDate(month, 1),
			plan: SUBSCRIPTION_PLAN.MONTHLY,
			status: SUBSCRIPTION_STATUS.ACTIVE,
			stripeSubscriptionId: `sub_${tenantId}`,
		});
	}

	it('S5 契約終了 (suspended + subscription なし) を当月チャーンとして数える', async () => {
		const thisMonth = utcMonthKey(new Date());
		const tenants = Array.from({ length: 10 }, (_, i) => paidActive(`t${i}`, thisMonth));
		tenants.push(
			makeTenant({
				tenantId: 'churned',
				createdAt: monthDate(thisMonth, 1),
				// 解約確定後は plan / sub が NULL クリアされる (TERMINAL_CONTRACT_STATE)
				status: SUBSCRIPTION_STATUS.SUSPENDED,
				stripeSubscriptionId: undefined,
				plan: undefined,
				updatedAt: new Date().toISOString(),
			}),
		);
		mockListAllTenants.mockResolvedValue(tenants);

		const result = await getCohortAnalysis(1);

		// 旧実装ではここが 0 になっていた
		expect(result.monthlyChurnRate).toBeGreaterThan(0);
		expect(result.monthlyChurnRate).toBe(0.1);
		expect(result.theoreticalLtv).toBe(5000);
	});

	it('S4 停止 (suspended + subscription あり) はチャーンに数えない — 復帰しうる', async () => {
		const thisMonth = utcMonthKey(new Date());
		const tenants = Array.from({ length: 10 }, (_, i) => paidActive(`t${i}`, thisMonth));
		tenants.push(
			makeTenant({
				tenantId: 'suspended-but-contracted',
				createdAt: monthDate(thisMonth, 1),
				plan: SUBSCRIPTION_PLAN.MONTHLY,
				status: SUBSCRIPTION_STATUS.SUSPENDED,
				stripeSubscriptionId: 'sub_still_there',
				updatedAt: new Date().toISOString(),
			}),
		);
		mockListAllTenants.mockResolvedValue(tenants);

		const result = await getCohortAnalysis(1);

		expect(result.monthlyChurnRate).toBe(0);
	});
});
