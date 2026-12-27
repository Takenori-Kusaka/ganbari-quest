// POST /api/v1/admin/downgrade-restore — アーカイブ済みリソースの復元 (#738)
//
// #4708: 復元は **有料プラン (standard / family) のときだけ** 通す。無料プランのまま復元できると
// 無料プランの上限で archive した意味が無くなる (上限の素通り)。有料化時の自動復元は Stripe webhook
// (W1 checkout / W2 invoice.paid / W4 subscription.updated=active) が担い、本 API は有料契約中に
// 何らかの理由で archive が残った場合の手動復元 (運用 / E2E のクリーンアップ) 用。

import { json } from '@sveltejs/kit';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { FEATURE_LABELS } from '#lib/domain/labels.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { requireRole } from '#lib/server/auth/guards.ts';
import { planLimitError } from '#lib/server/errors.ts';
import { logger } from '#lib/server/logger.ts';
import { isPaidTier, resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import { restoreArchivedResources } from '#lib/server/services/resource-archive-service.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals }) => {
	requireRole(locals, ['owner', 'parent']);
	const tenantId = requireTenantId(locals);

	const tier = await resolveFullPlanTier(
		tenantId,
		locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
		locals.context?.plan,
	);
	if (!isPaidTier(tier)) {
		// #4767 PO 回答 #4: 顧客に届く文言は errors.ts が機能名 + tier + 導線で 1 本に組み立てる
		return planLimitError('standard', FEATURE_LABELS.archiveRestore, { tenantId, tier });
	}

	await restoreArchivedResources(tenantId);

	logger.info('[DOWNGRADE-RESTORE] Archived resources restored', {
		context: { tenantId, tier },
	});

	return json({ ok: true });
};
