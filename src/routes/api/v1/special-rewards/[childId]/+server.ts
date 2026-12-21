import { json } from '@sveltejs/kit';
import * as v from 'valibot';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { isCustomRewardUnlocked } from '#lib/domain/custom-reward-gate.ts';
import { asChildId } from '#lib/domain/ids.ts';
import { PLAN_GATE_LABELS } from '#lib/domain/labels.ts';
import {
	grantSpecialRewardSchema,
	specialRewardQuerySchema,
} from '#lib/domain/validation/special-reward.ts';
import { requireChildAccess } from '#lib/server/auth/factory.ts';
import { parentGateResponse } from '#lib/server/auth/owner-gate.ts';
import { notFound, planLimitError, validationError } from '#lib/server/errors.ts';
import { resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import {
	getChildSpecialRewards,
	grantSpecialReward,
} from '#lib/server/services/special-reward-service.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	const parsed = v.safeParse(specialRewardQuerySchema, { childId: params.childId });
	if (!parsed.success) {
		return validationError(parsed.issues[0]?.message ?? 'パラメータが不正です');
	}
	// child ロールは自分のごほうびのみ。
	requireChildAccess(locals, parsed.output.childId);

	const result = await getChildSpecialRewards(parsed.output.childId, tenantId);
	return json(result);
};

export const POST: RequestHandler = async ({ request, params, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	// #4866 系 QM 監査 (security) / PO 差し戻し 2026-09-09:
	// `requireChildAccess` は「child が**兄弟**に付与する」ことしか止めておらず、
	// **child が自分自身に特別なごほうびを付与できた**。特別なごほうびは
	// 「親が子に贈る」ものなので (`/admin` の 1 画面からしか作られない)、親限定にする。
	// role 判定はルート横断の唯一の seam 経由 (#3528 / 14-セキュリティ設計書 §5.2.3 §5.2.5)。
	const roleGate = parentGateResponse(locals);
	if (roleGate) return roleGate;
	// 親が他テナントの子 id を渡す経路も塞ぐ (tenant 跨ぎの IDOR)。プラン解決 (DB アクセス)
	// より**前**に置く — 権限の無い要求のために課金状態を引きに行かない。
	requireChildAccess(locals, asChildId(params.childId));

	// #4705: ごほうび (ショップ商品) の登録は有料プランの機能。form action 側 (#4584) にしか
	// gate が無く、本 endpoint は無料プランのまま 201 を返していた。**同じ述語**を読む。
	const tier = await resolveFullPlanTier(
		tenantId,
		context.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
		context.plan,
	);
	if (!isCustomRewardUnlocked(tier)) {
		// #4767 PO 回答 #4: 顧客に届く文言は errors.ts が機能名 + tier + 導線で 1 本に組み立てる
		return planLimitError('standard', PLAN_GATE_LABELS.rewardCustomizeFeature, { tenantId, tier });
	}

	const body = await request.json();

	const parsed = v.safeParse(grantSpecialRewardSchema, {
		...body,
		childId: params.childId,
	});
	if (!parsed.success) {
		return validationError(parsed.issues[0]?.message ?? '入力が不正です');
	}

	const result = await grantSpecialReward(parsed.output, tenantId);

	if ('error' in result) {
		if (result.error === 'NOT_FOUND') {
			return notFound('こどもがみつかりません');
		}
	}

	return json(result, { status: 201 });
};
