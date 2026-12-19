import { fail } from '@sveltejs/kit';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { monthKeyJST } from '#lib/domain/date-utils.ts';
import { createPlanLimitError } from '#lib/domain/errors.ts';
import { PLAN_GATE_LABELS, REPORTS_LABELS } from '#lib/domain/labels.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { withParentGate } from '#lib/server/auth/parent-gate.ts';
import { getSettings, setSetting } from '#lib/server/db/settings-repo.ts';
import { DEMO_FIXTURE_MONTH_KEY } from '#lib/server/demo/demo-data.ts';
import { logger } from '#lib/server/logger.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import { resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import { computeAllChildrenDetailedReport } from '#lib/server/services/report-service.ts';
import {
	getMonthlyRanking,
	getRankingTrend,
	getWeeklyRanking,
	isRankingEnabled,
} from '#lib/server/services/sibling-ranking-service.ts';
import { generateReportsForChildren } from '#lib/server/services/weekly-report-service.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url, parent }) => {
	const tenantId = requireTenantId(locals);

	// 月パラメータ（デフォルト: 今月）。月キーは JST SSOT 経由 (#4015) —
	// ローカル getter だと Lambda (UTC) で月初 00:00〜09:00 に前月レポートが既定表示になる。
	// #4712: デモは fixture 基準日 (固定) のデータしか持たないため、実時刻の当月を既定にすると
	// 全員「活動 0 回」に見える。デモのときだけ fixture の月を既定にする (月送りは従来どおり)。
	const defaultMonth = locals.isDemo ? DEMO_FIXTURE_MONTH_KEY : monthKeyJST();
	const selectedMonth = url.searchParams.get('month') ?? defaultMonth;

	const [children, reportSettings] = await Promise.all([
		getAllChildren(tenantId),
		getSettings(['weekly_report_enabled', 'weekly_report_day'], tenantId),
	]);

	const childList = children.map((c) => ({ id: c.id, nickname: c.nickname }));

	// ランキングデータ取得（PLAN_LABELS.family 用、#373）
	const parentData = await parent();
	const isFamily = parentData.planTier === 'family';
	// #735: 週次メールレポートは standard+ 特典。free はプレビューのみ、設定不可
	const planTier = parentData.planTier;
	const canReceiveWeeklyEmail = planTier !== 'free';

	let rankingData: Awaited<ReturnType<typeof getWeeklyRanking>> | null = null;
	let monthlyRankingData: Awaited<ReturnType<typeof getMonthlyRanking>> | null = null;
	let trendData: Awaited<ReturnType<typeof getRankingTrend>> | null = null;
	if (isFamily) {
		try {
			const rankingOn = await isRankingEnabled(tenantId);
			if (rankingOn && children.length > 1) {
				[rankingData, monthlyRankingData, trendData] = await Promise.all([
					getWeeklyRanking(tenantId),
					getMonthlyRanking(tenantId),
					getRankingTrend(tenantId, 4),
				]);
			}
		} catch (err) {
			logger.error('[reports] ランキング取得失敗', { error: String(err) });
		}
	}

	// 週次 + 月次レポートを並行取得
	let monthlyReports: Awaited<ReturnType<typeof computeAllChildrenDetailedReport>> = [];
	try {
		const [weeklyReports, monthly] = await Promise.all([
			generateReportsForChildren(childList, tenantId),
			computeAllChildrenDetailedReport(tenantId, selectedMonth),
		]);
		monthlyReports = monthly;

		// 先月のデータも取得（比較用）
		const [prevY, prevM] = getPrevMonth(selectedMonth);
		const prevMonthStr = `${prevY}-${String(prevM).padStart(2, '0')}`;
		let prevMonthlyReports: typeof monthlyReports = [];
		try {
			prevMonthlyReports = await computeAllChildrenDetailedReport(tenantId, prevMonthStr);
		} catch (err) {
			logger.error('[reports] 先月レポート取得失敗', { error: String(err) });
		}

		return {
			reports: weeklyReports,
			monthlyReports,
			prevMonthlyReports,
			selectedMonth,
			settings: {
				enabled: reportSettings.weekly_report_enabled !== '0',
				day: reportSettings.weekly_report_day ?? 'monday',
			},
			rankingData,
			monthlyRankingData,
			trendData,
			isFamily,
			planTier,
			canReceiveWeeklyEmail,
		};
	} catch (e) {
		logger.error('月次レポート取得エラー', { context: { error: String(e) } });
		const weeklyReports = await generateReportsForChildren(childList, tenantId);
		return {
			reports: weeklyReports,
			monthlyReports: [],
			prevMonthlyReports: [],
			selectedMonth,
			settings: {
				enabled: reportSettings.weekly_report_enabled !== '0',
				day: reportSettings.weekly_report_day ?? 'monday',
			},
			rankingData: null,
			monthlyRankingData: null,
			trendData: null,
			isFamily,
			planTier,
			canReceiveWeeklyEmail,
		};
	}
};

function getPrevMonth(yearMonth: string): [number, number] {
	const parts = yearMonth.split('-').map(Number);
	const y = parts[0] ?? 2026;
	const m = parts[1] ?? 1;
	if (m === 1) return [y - 1, 12];
	return [y, m - 1];
}

export const actions: Actions = withParentGate({
	updateSettings: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);

		// #735: 無料プランは週次メールレポート設定を変更できない（サーバ側ゲート）。
		// クライアント側で disabled 表示するが、フォーム改竄による回避を防ぐため
		// サーバ側でも必ずプランを解決して拒否する。
		const planTier = await resolveFullPlanTier(
			tenantId,
			locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
			locals.context?.plan,
		);
		if (planTier === 'free') {
			return fail(403, {
				error: createPlanLimitError(
					planTier,
					'standard',
					PLAN_GATE_LABELS.standardOrAboveFor('週次メールレポート'),
				),
			});
		}

		const fd = await request.formData();
		const enabled = fd.get('enabled') === 'on' ? '1' : '0';
		const day = String(fd.get('day') ?? 'monday');

		const validDays = [
			'monday',
			'tuesday',
			'wednesday',
			'thursday',
			'friday',
			'saturday',
			'sunday',
		];
		if (!validDays.includes(day)) {
			return fail(400, { error: REPORTS_LABELS.weeklySettingsDayInvalid });
		}

		await setSetting('weekly_report_enabled', enabled, tenantId);
		await setSetting('weekly_report_day', day, tenantId);

		return { settingsUpdated: true };
	},
} satisfies Actions);
