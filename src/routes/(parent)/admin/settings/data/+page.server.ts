// #2323 (EPIC #2319 ④): data グループ load + action。
// 旧 /admin/settings/+page.server.ts から data / cloud / clear 関連を移行。

import { fail } from '@sveltejs/kit';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { isCustomRewardUnlocked } from '#lib/domain/custom-reward-gate.ts';
import type { ChildId } from '#lib/domain/ids.ts';
// #4512: 確認テキストの合言葉と文言は labels SSOT (画面側と同じ定数を見る)
import { SETTINGS_LABELS } from '#lib/domain/labels.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { withParentGate } from '#lib/server/auth/parent-gate.ts';
import { notYetExportedSourceLabels } from '#lib/server/db/backup-entity-registry.ts';
import { findAllChildren } from '#lib/server/db/child-repo.ts';
import { logger } from '#lib/server/logger.ts';
import { getActivityQuotaArchiveNotice } from '#lib/server/services/activity-quota.ts';
import { clearAllFamilyData, getDataSummary } from '#lib/server/services/data-service.ts';
import { resolveMaxImportBytes } from '#lib/server/services/import-limit.ts';
import { getPlanLimits, resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const tenantId = requireTenantId(locals);

	// #4696: 取得に失敗したときだけ使う fallback (件数 0 の表示は「消えるものが無い」と誤読させるため、
	// 失敗時は dataSummary を null にして件数ブロックごと出さない)。
	let dataSummary: Awaited<ReturnType<typeof getDataSummary>> | null = null;

	const planTier = await resolveFullPlanTier(
		tenantId,
		locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
		locals.context?.plan,
	);
	const planLimits = getPlanLimits(planTier);

	try {
		dataSummary = await getDataSummary(tenantId);
	} catch (err) {
		logger.error('[settings/data] load failed', { error: String(err) });
	}

	// #2362 PR-3 Phase 7b-2: cloud import template (v2.0.0) は targetChildIds 必須
	// (CWE-639 IDOR 排除 + child 別 export shape の復元先指定)。
	// ChildSelectionDialog で表示する child 一覧を load 時に取得する。
	let children: Array<{ id: ChildId; nickname: string; age: number }> = [];
	try {
		const allChildren = await findAllChildren(tenantId);
		children = allChildren
			.filter((c) => !c.isArchived)
			.map((c) => ({ id: c.id, nickname: c.nickname, age: c.age }));
	} catch (err) {
		logger.error('[settings/data] findAllChildren failed', { error: String(err) });
	}

	return {
		dataSummary,
		canExport: planLimits.canExport,
		// #4992 Q4-c: 復元後に「編集できない」理由を出すか (表示と実ゲートは同じ述語を読む、#4584)
		customRewardUnlocked: isCustomRewardUnlocked(planTier),
		maxCloudExports: planLimits.maxCloudExports,
		children,
		// #3325 AC3: 実行環境の実効 import 上限 (AWS = Function URL 6MB 弱 / NUC・local = 100MB)。
		// UI 側のファイル選択時 client-side pre-check に使う (送信前に気付ける、NN/G error prevention)。
		maxImportBytes: resolveMaxImportBytes(),
		// #3372: registry 駆動の partial-backup 警告 (未 export source の表示名。空なら警告非表示)。
		notYetExportedLabels: notYetExportedSourceLabels(),
		// #4693 (QM 再レビュー): 過去の復元が上限で保管した記録 (無ければ null)。行の
		// archived_reason では「親が自分で選んだ保管」と区別が付かないため、あとからでも
		// 「いつ・何件を上限で保管したか」を親が確認できるようにする。
		activityQuotaArchiveNotice: await getActivityQuotaArchiveNotice(tenantId),
	};
};

export const actions = withParentGate({
	clearData: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const form = await request.formData();
		const confirm = form.get('confirm')?.toString() ?? '';
		const agree = form.get('agree')?.toString() ?? '';

		if (confirm !== SETTINGS_LABELS.clearConfirmKeyword) {
			return fail(400, { clearError: SETTINGS_LABELS.clearConfirmRequired });
		}
		if (agree !== 'true') {
			return fail(400, { clearError: SETTINGS_LABELS.clearAgreeRequired });
		}

		try {
			const result = await clearAllFamilyData(tenantId);
			logger.info(`[data-clear] 家庭 ${tenantId} のデータクリア完了`);
			return { clearSuccess: true, cleared: result.deleted };
		} catch (err) {
			logger.error('[data-clear] データクリア失敗', { error: String(err) });
			return fail(500, { clearError: SETTINGS_LABELS.clearFailed });
		}
	},
} satisfies Actions);
