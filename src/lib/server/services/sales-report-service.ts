// src/lib/server/services/sales-report-service.ts
// 営業レポート: 前日 (JST) に増えた利用者と現在の契約状況を件数だけで組み立てる。
//
// 送り先は SNS topic `ganbari-quest-ops-alerts` (運用メール + Discord 転送)。Discord は外部 SaaS なので
// **件数以外 (テナント ID / 家族名 / メールアドレス / 解約の自由記述) を載せない** (#4174 Q3)。
// 契約状況は `/ops` と同じ getKpiSummary() の導出をそのまま使い、数え直さない (#4505)。

import { jstDateOfIso, prevDateJST, todayDateJST } from '#lib/domain/date-utils.ts';
import { getCancellationCategoryLabel, OPS_LABELS } from '#lib/domain/labels.ts';
import { getRepos } from '#lib/server/db/factory.ts';
import { formatOpsKpiReportText, getKpiSummary, type OpsKpiSummary } from './ops-service';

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
