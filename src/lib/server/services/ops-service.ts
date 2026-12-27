// src/lib/server/services/ops-service.ts
// 運営管理ダッシュボード: テナントKPI集計サービス (#0176)

import { formatYen } from '#lib/domain/constants/plan-price.ts';
import {
	SUBSCRIPTION_PLAN,
	type SubscriptionPlan,
} from '#lib/domain/constants/subscription-plan.ts';
import { SUBSCRIPTION_STATUS } from '#lib/domain/constants/subscription-status.ts';
import { MS_PER_DAY } from '#lib/domain/constants/time.ts';
import {
	jstDateOfIso,
	monthStartJST,
	prevDateJST,
	todayDateJST,
	utcMonthKey,
} from '#lib/domain/date-utils.ts';
import { getCancellationCategoryLabel, OPS_LABELS } from '#lib/domain/labels.ts';
import { buildOpsPlanRows, type OpsPlanRow, sumOpsPlanMrr } from '#lib/domain/ops-plan-rows.ts';
import type { Tenant } from '#lib/server/auth/entities.ts';
import { getRepos } from '#lib/server/db/factory.ts';
import { logger } from '#lib/server/logger.ts';
import { getStripeClient, isStripeEnabled } from '#lib/server/stripe/client.ts';

// ============================================================
// Types
// ============================================================

export interface TenantStats {
	total: number;
	active: number;
	gracePeriod: number;
	suspended: number;
	terminated: number;
	/**
	 * プラン別内訳の行 (#4505)。**全プランを必ず 1 行ずつ持つ** (`ALL_SUBSCRIPTION_PLANS` 由来)。
	 *
	 * 旧実装はここが手書きの 5 フィールド (`planBreakdown`) + 別の手書き MRR 表 (`mrrBreakdown`)
	 * で、画面もプランを手で並べていた。プレミアムを足したときに描画側だけ追従漏れし、
	 * **契約中のテナントがどの行にも出ず、合計 MRR からも欠落**した。
	 * 呼出側 (`+page.svelte` / `getRevenueData`) はこの配列を描くだけで、単価を掛け直さない。
	 */
	planRows: OpsPlanRow[];
	/** プラン未設定の active テナント数 (サインアップ直後 / トライアル中)。**正常な状態**。 */
	noPlan: number;
	/**
	 * プランが設定されているのに**プラン集合に無い値**を持つ active テナント数。
	 *
	 * これは正常には 0 で、1 以上なら plan 値の書き手がずれている (rename ドリフト / 手動投入)。
	 * `noPlan` と混ぜないのは、混ぜると「トライアルが少し増えただけ」に見えて異常が埋もれるため。
	 *
	 * 既知プランの合計と `noPlan` の差で求めるので、**行の合計 + noPlan + unknownPlan = `active`**
	 * が常に成り立つ。旧実装は `!t.plan` だけを数えており、プラン集合に無い値を持つテナントが
	 * どの行にも出ず未設定にも入らなかった (画面の行合計がアクティブ数と合わない)。
	 * #4505 でオーナーが実測した「総テナント 3・アクティブ 3 に対し行合計 2」と同じ見え方になる。
	 */
	unknownPlan: number;
	/** 月次経常収益の合計 (円) = `planRows` の MRR の和。 */
	totalMrr: number;
	newThisMonth: number;
}

export interface OpsKpiSummary {
	tenantStats: TenantStats;
	activeRate: number;
	stripeEnabled: boolean;
	fetchedAt: string;
}

// ============================================================
// Service
// ============================================================

/**
 * 全テナントの KPI サマリーを取得
 */
export async function getKpiSummary(): Promise<OpsKpiSummary> {
	const tenantStats = await getTenantStats();
	const activeRate = tenantStats.total > 0 ? tenantStats.active / tenantStats.total : 0;

	return {
		tenantStats,
		activeRate,
		stripeEnabled: isStripeEnabled(),
		fetchedAt: new Date().toISOString(),
	};
}

/**
 * テナント統計を集計
 */
async function getTenantStats(): Promise<TenantStats> {
	const repos = getRepos();
	const tenants = await repos.auth.listAllTenants();

	// 月初境界は JST SSOT 経由 (#4015)。旧実装はローカル月初 (Lambda=UTC / dev=JST) で
	// 環境ごとに「今月の新規テナント数」が変わっていた。
	const monthStart = new Date(`${monthStartJST()}T00:00:00+09:00`);

	const { tenantsByPlan, noPlan, unknownPlan } = countPlans(tenants);
	const planRows = buildOpsPlanRows(tenantsByPlan);

	return {
		total: tenants.length,
		active: tenants.filter((t) => t.status === SUBSCRIPTION_STATUS.ACTIVE).length,
		gracePeriod: tenants.filter((t) => t.status === SUBSCRIPTION_STATUS.GRACE_PERIOD).length,
		suspended: tenants.filter((t) => t.status === SUBSCRIPTION_STATUS.SUSPENDED).length,
		terminated: tenants.filter((t) => t.status === SUBSCRIPTION_STATUS.TERMINATED).length,
		planRows,
		noPlan,
		unknownPlan,
		totalMrr: sumOpsPlanMrr(planRows),
		newThisMonth: tenants.filter((t) => new Date(t.createdAt) >= monthStart).length,
	};
}

/**
 * active テナントをプラン別に数える (#4505)。
 *
 * 戻り値を `Record<SubscriptionPlan, number>` にしているので、プランを足したら
 * **ここがコンパイルエラーになる** (数え漏れたプランが 0 件として静かに消えない)。
 *
 * `unknownPlan` は **残り全部** (`active - 既知プランの合計 - 未設定`) として求める。
 * 差で求めることで **行の合計 + noPlan + unknownPlan = active** が構造的に成り立ち、
 * プラン集合に無い値 (rename 途中の旧値など) を持つテナントが画面から消えない。
 * 未設定と混ぜないのは、正常 (トライアル) と異常 (値のずれ) を運営が読み分けられるようにするため。
 */
function countPlans(tenants: Tenant[]): {
	tenantsByPlan: Record<SubscriptionPlan, number>;
	noPlan: number;
	unknownPlan: number;
} {
	const activeTenants = tenants.filter((t) => t.status === SUBSCRIPTION_STATUS.ACTIVE);
	const count = (plan: SubscriptionPlan) => activeTenants.filter((t) => t.plan === plan).length;
	const tenantsByPlan: Record<SubscriptionPlan, number> = {
		[SUBSCRIPTION_PLAN.MONTHLY]: count(SUBSCRIPTION_PLAN.MONTHLY),
		[SUBSCRIPTION_PLAN.YEARLY]: count(SUBSCRIPTION_PLAN.YEARLY),
		[SUBSCRIPTION_PLAN.FAMILY_MONTHLY]: count(SUBSCRIPTION_PLAN.FAMILY_MONTHLY),
		[SUBSCRIPTION_PLAN.FAMILY_YEARLY]: count(SUBSCRIPTION_PLAN.FAMILY_YEARLY),
		[SUBSCRIPTION_PLAN.LIFETIME]: count(SUBSCRIPTION_PLAN.LIFETIME),
	};
	const classified = Object.values(tenantsByPlan).reduce((sum, n) => sum + n, 0);
	const noPlan = activeTenants.filter((t) => !t.plan).length;
	return { tenantsByPlan, noPlan, unknownPlan: activeTenants.length - classified - noPlan };
}

/**
 * 週次運営レポート (weekly-report.yml) の「利用状況」節を組み立てる (#4962)。
 *
 * 数値は getKpiSummary() の導出だけを使い、ラベルも `/ops` と同じ OPS_LABELS を引く。
 * レポート側で数え直したり単価を掛け直したりしない (2 つ目の集計を作らない、#4505)。
 * Discord の code block にそのまま入れる複数行テキストを返す。プラン行は 0 件でも出す。
 */
export function formatOpsKpiReportText(summary: OpsKpiSummary): string {
	const s = summary.tenantStats;
	const activePercent = Math.round(summary.activeRate * 100);
	const lines = [
		`${OPS_LABELS.kpiLabelTotal}: ${s.total} (${OPS_LABELS.kpiNewThisMonth(s.newThisMonth)})`,
		`${OPS_LABELS.kpiLabelActive}: ${s.active} (${activePercent}%)`,
		`${OPS_LABELS.kpiLabelGracePeriod}: ${s.gracePeriod}`,
		`${OPS_LABELS.kpiLabelSuspended}: ${s.suspended}`,
		`${OPS_LABELS.kpiLabelTerminated}: ${s.terminated}`,
		'',
		OPS_LABELS.planBreakdownTitle,
		...s.planRows.map(
			(row) =>
				`${OPS_LABELS.planRowLabels[row.plan]}: ${row.tenants} / ${
					row.mrr === null ? OPS_LABELS.planMrrNone : formatYen(row.mrr)
				}`,
		),
		`${OPS_LABELS.planNone}: ${s.noPlan}`,
		`${OPS_LABELS.planUnknown}: ${s.unknownPlan}`,
		`${OPS_LABELS.planTotalMrr}: ${formatYen(s.totalMrr)}`,
	];
	return lines.join('\n');
}

// ============================================================
// 営業レポート (sales-report.yml)
// ============================================================
//
// 前日 (JST) に増えた利用者と現在の契約状況を件数だけで組み立てる。送り先は SNS topic
// `ganbari-quest-ops-alerts` (運用メール + Discord 転送)。Discord は外部 SaaS なので
// **件数以外 (テナント ID / 家族名 / メールアドレス / 解約の自由記述) を載せない** (#4174 Q3)。

const CANCELLATION_WINDOW_DAYS = 7;

export interface SalesReport {
	/** 対象日 (JST 暦日) */
	date: string;
	newTenants: number;
	trialsStarted: number;
	recentCancellations: { total: number; breakdown: Array<{ label: string; count: number }> };
	kpi: OpsKpiSummary;
}

export async function getSalesReport(
	date: string = prevDateJST(todayDateJST()),
): Promise<SalesReport> {
	const repos = getRepos();
	const [tenants, trials, cancellations, kpi] = await Promise.all([
		repos.auth.listAllTenants(),
		repos.trialHistory.findActiveTrials(),
		repos.cancellationReason.aggregateRecent(CANCELLATION_WINDOW_DAYS),
		getKpiSummary(),
	]);

	return {
		date,
		newTenants: tenants.filter((t) => jstDateOfIso(t.createdAt) === date).length,
		trialsStarted: trials.filter((t) => t.startDate === date).length,
		recentCancellations: {
			total: cancellations.total,
			breakdown: cancellations.breakdown
				.filter((b) => b.count > 0)
				.map((b) => ({ label: getCancellationCategoryLabel(b.category), count: b.count })),
		},
		kpi,
	};
}

/** 送る価値のある動き (新規登録 / 無料体験の開始) があったか。無い日は送らない。 */
export function hasSalesActivity(report: SalesReport): boolean {
	return report.newTenants > 0 || report.trialsStarted > 0;
}

export function formatSalesReportText(report: SalesReport): string {
	const { recentCancellations: c } = report;
	return [
		OPS_LABELS.salesReportTitle(report.date),
		'',
		OPS_LABELS.salesReportNewTenants(report.newTenants),
		OPS_LABELS.salesReportTrialsStarted(report.trialsStarted),
		OPS_LABELS.salesReportCancellations(CANCELLATION_WINDOW_DAYS, c.total),
		...c.breakdown.map((b) => `- ${b.label}: ${b.count}`),
		'',
		formatOpsKpiReportText(report.kpi),
	].join('\n');
}

// ============================================================
// Revenue (Stripe)
// ============================================================

export interface InvoiceRow {
	id: string;
	customerId: string;
	customerEmail: string;
	amount: number;
	stripeFee: number;
	paidAt: string;
	planDescription: string;
}

export interface MonthlyRevenue {
	month: string; // YYYY-MM
	revenue: number;
	invoiceCount: number;
	stripeFees: number;
}

export interface RevenueData {
	invoices: InvoiceRow[];
	totalRevenue: number;
	totalStripeFees: number;
	monthlyBreakdown: MonthlyRevenue[];
	mrr: number;
	arr: number;
}

/**
 * Stripe 収益データを取得（指定期間の paid 請求書）
 */
export async function getRevenueData(from: Date, to: Date): Promise<RevenueData> {
	if (!isStripeEnabled()) {
		return emptyRevenueData();
	}

	try {
		const stripe = getStripeClient();
		const invoices = await stripe.invoices.list({
			status: 'paid',
			created: {
				gte: Math.floor(from.getTime() / 1000),
				lte: Math.floor(to.getTime() / 1000),
			},
			limit: 100,
		});

		const rows: InvoiceRow[] = invoices.data.map((inv) => {
			// Stripe手数料: 概算（日本: 3.6% + ¥40/件）
			const stripeFee = Math.round(inv.amount_paid * 0.036 + 40);

			return {
				id: inv.id,
				customerId: (inv.customer as string) ?? '',
				customerEmail: inv.customer_email ?? '',
				amount: inv.amount_paid,
				stripeFee,
				paidAt: inv.status_transitions?.paid_at
					? new Date(inv.status_transitions.paid_at * 1000).toISOString()
					: '',
				planDescription: inv.lines?.data?.[0]?.description ?? '',
			};
		});

		const totalRevenue = rows.reduce((sum, r) => sum + r.amount, 0);
		const totalStripeFees = rows.reduce((sum, r) => sum + r.stripeFee, 0);

		// 月次集計
		const monthMap = new Map<string, MonthlyRevenue>();
		for (const row of rows) {
			if (!row.paidAt) continue;
			const month = utcMonthKey(new Date(row.paidAt)); // ops 集計は UTC 月で揃える (#3449)
			const existing = monthMap.get(month) ?? { month, revenue: 0, invoiceCount: 0, stripeFees: 0 };
			existing.revenue += row.amount;
			existing.invoiceCount += 1;
			existing.stripeFees += row.stripeFee;
			monthMap.set(month, existing);
		}
		const monthlyBreakdown = [...monthMap.values()].sort((a, b) => a.month.localeCompare(b.month));

		// MRR/ARR: KPI のプラン内訳ベース（Stripe請求ベースでなく、DB のテナント情報から算出）。
		// 算出は `getTenantStats()` の `totalMrr` (単一 SSOT) を使う。ここで再計算式を
		// 持つと `/ops` の合計 MRR と乖離しうる (#4505 の再発防止)。
		const tenantStats = await getTenantStats();
		const mrr = tenantStats.totalMrr;
		const arr = mrr * 12;

		return { invoices: rows, totalRevenue, totalStripeFees, monthlyBreakdown, mrr, arr };
	} catch (e) {
		logger.error('[OPS] Failed to fetch Stripe revenue data', {
			context: { error: e instanceof Error ? e.message : String(e) },
		});
		return emptyRevenueData();
	}
}

function emptyRevenueData(): RevenueData {
	return {
		invoices: [],
		totalRevenue: 0,
		totalStripeFees: 0,
		monthlyBreakdown: [],
		mrr: 0,
		arr: 0,
	};
}

// ============================================================
// AWS Costs
// ============================================================

export interface ServiceCost {
	service: string;
	amount: number;
	unit: string;
}

export interface AWSCostData {
	month: string;
	services: ServiceCost[];
	total: number;
	fetchedAt: string;
}

// メモリキャッシュ（Lambda warm instance 内で1日保持）
let _costCache: { key: string; data: AWSCostData; fetchedAt: number } | null = null;
const COST_CACHE_TTL_MS = MS_PER_DAY;

/**
 * AWS Cost Explorer から当月の費用データを取得（1日キャッシュ）
 */
export async function getAWSCostData(year: number, month: number): Promise<AWSCostData> {
	const cacheKey = `${year}-${String(month).padStart(2, '0')}`;

	if (
		_costCache &&
		_costCache.key === cacheKey &&
		Date.now() - _costCache.fetchedAt < COST_CACHE_TTL_MS
	) {
		return _costCache.data;
	}

	try {
		const { CostExplorerClient, GetCostAndUsageCommand } = await import(
			'@aws-sdk/client-cost-explorer'
		);

		const client = new CostExplorerClient({ region: 'us-east-1' });
		const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
		const nextMonth =
			month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;

		const result = await client.send(
			new GetCostAndUsageCommand({
				TimePeriod: { Start: startDate, End: nextMonth },
				Granularity: 'MONTHLY',
				GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
				Metrics: ['UnblendedCost'],
			}),
		);

		const services: ServiceCost[] =
			result.ResultsByTime?.[0]?.Groups?.filter((g) => {
				const amt = Number.parseFloat(g.Metrics?.UnblendedCost?.Amount ?? '0');
				return amt > 0;
			}).map((g) => ({
				service: g.Keys?.[0] ?? 'Unknown',
				amount: Number.parseFloat(g.Metrics?.UnblendedCost?.Amount ?? '0'),
				unit: g.Metrics?.UnblendedCost?.Unit ?? 'USD',
			})) ?? [];

		services.sort((a, b) => b.amount - a.amount);

		const total = services.reduce((sum, s) => sum + s.amount, 0);
		const data: AWSCostData = {
			month: cacheKey,
			services,
			total,
			fetchedAt: new Date().toISOString(),
		};

		_costCache = { key: cacheKey, data, fetchedAt: Date.now() };
		return data;
	} catch (e) {
		logger.error('[OPS] Failed to fetch AWS cost data', {
			context: { error: e instanceof Error ? e.message : String(e) },
		});
		return {
			month: cacheKey,
			services: [],
			total: 0,
			fetchedAt: new Date().toISOString(),
		};
	}
}

// ============================================================
// CSV Export
// ============================================================

/**
 * 売上台帳CSV（青色申告用）
 */
export function generateSalesLedgerCsv(invoices: InvoiceRow[]): string {
	const header = '取引日,顧客ID（匿名化）,摘要,金額(税込),消費税,金額(税抜),備考';
	const rows = invoices.map((inv) => {
		const date = inv.paidAt ? jstDateOfIso(inv.paidAt) : '';
		const custId = `${inv.customerId.slice(0, 12)}...`;
		return `${date},${custId},${inv.planDescription},${inv.amount},0,${inv.amount},Stripe ${inv.id}`;
	});
	return [header, ...rows].join('\n');
}

/**
 * 経費台帳CSV（青色申告用）
 */
export function generateExpenseLedgerCsv(
	costs: AWSCostData,
	stripeFees: number,
	month: string,
): string {
	const header = '取引日,勘定科目,摘要,金額(税込),消費税率,金額(税抜),支払先';
	const lastDay = `${month}-28`; // 月末概算
	const rows: string[] = [];

	// AWS 各サービス
	for (const svc of costs.services) {
		const jpy = Math.round(svc.amount * 150); // USD→JPY概算
		const taxExcl = Math.round(jpy / 1.1);
		rows.push(
			`${lastDay},通信費,${svc.service}（${month}分）,${jpy},10%,${taxExcl},Amazon Web Services`,
		);
	}

	// Stripe 手数料
	if (stripeFees > 0) {
		const taxExcl = Math.round(stripeFees / 1.1);
		rows.push(
			`${lastDay},支払手数料,Stripe決済手数料（${month}分）,${stripeFees},10%,${taxExcl},Stripe Inc.`,
		);
	}

	return [header, ...rows].join('\n');
}

/**
 * 収支サマリーテキスト
 */
export function generatePLSummary(revenue: RevenueData, costs: AWSCostData): string {
	const awsTotalJpy = Math.round(costs.total * 150);
	const profit = revenue.totalRevenue - revenue.totalStripeFees - awsTotalJpy;

	return [
		`【${costs.month} 事業収支サマリー】 がんばりクエスト`,
		'',
		'■ 収入の部',
		`  サービス売上（サブスクリプション）  ¥${revenue.totalRevenue.toLocaleString()}`,
		'  ─────────────────────────────',
		`  売上合計                          ¥${revenue.totalRevenue.toLocaleString()}`,
		'',
		'■ 経費の部',
		`  通信費（AWS）                     ¥${awsTotalJpy.toLocaleString()}`,
		`  支払手数料（Stripe）                ¥${revenue.totalStripeFees.toLocaleString()}`,
		'  ─────────────────────────────',
		`  経費合計                          ¥${(revenue.totalStripeFees + awsTotalJpy).toLocaleString()}`,
		'',
		`■ 差引利益（事業所得概算）            ¥${profit.toLocaleString()}`,
		'  ※ 青色申告特別控除（65万円/55万円/10万円）は別途適用',
		'  ※ 本サマリーは概算値です。正式な申告は税理士または e-Tax で確認ください。',
	].join('\n');
}
