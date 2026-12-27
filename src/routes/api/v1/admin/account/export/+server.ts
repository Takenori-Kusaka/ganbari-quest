// GET /api/v1/admin/account/export — 削除前データエクスポート (#740)
//
// アカウント削除確認画面からダウンロードリンクを提供する。
// プラン別にエクスポート範囲が異なる:
//   free:     子供名・活動サマリ（最小限）
//   standard: フルエクスポート
//   family:   フル + きょうだい比較

import { json } from '@sveltejs/kit';
import { todayDateJST } from '#lib/domain/date-utils.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { requireRole } from '#lib/server/auth/guards.ts';
import { generateDeletionExportForTenant } from '#lib/server/services/deletion-export-service.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals }) => {
	requireRole(locals, ['owner']);
	const tenantId = requireTenantId(locals);
	const licenseStatus = locals.context?.licenseStatus ?? 'none';
	const planId = locals.context?.plan;

	const result = await generateDeletionExportForTenant(tenantId, licenseStatus, planId);

	// ブラウザに JSON を表示させず、ファイルとして保存させる (#4472)。
	// 応答は子供の氏名を含む PII なので、戻る操作 / 中間キャッシュに残さない。
	return json(result, {
		headers: {
			'Content-Disposition': `attachment; filename="ganbari-quest-deletion-export-${todayDateJST()}.json"`,
			'Cache-Control': 'no-store',
		},
	});
};
