import { json } from '@sveltejs/kit';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { isFreeTextMessageUnlocked } from '#lib/domain/free-text-message-gate.ts';
import { asChildId } from '#lib/domain/ids.ts';
import { CHEER_LABELS } from '#lib/domain/labels.ts';
import { messageQuerySchema, sendMessageSchema } from '#lib/domain/validation/message.ts';
import { requireChildAccess } from '#lib/server/auth/factory.ts';
import { planLimitError, validationError } from '#lib/server/errors.ts';
import {
	getMessageHistory,
	getUnshownMessage,
	getUnshownMessageCount,
	sendMessage,
} from '#lib/server/services/message-service.ts';
import { resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	const parsed = messageQuerySchema.safeParse({ childId: params.childId });
	if (!parsed.success) {
		return validationError(parsed.error.issues[0]?.message ?? 'パラメータが不正です');
	}
	// 親から兄弟への私信は「その子だけのもの」。child ロールが URL の childId を
	// 差し替えて履歴を読むのを止める (家庭内 IDOR / CWE-639)。
	requireChildAccess(locals, parsed.data.childId);

	const mode = url.searchParams.get('mode');

	if (mode === 'unshown') {
		const message = await getUnshownMessage(parsed.data.childId, tenantId);
		const count = await getUnshownMessageCount(parsed.data.childId, tenantId);
		return json({ message: message ?? null, unshownCount: count });
	}

	const limit = Number(url.searchParams.get('limit') ?? '20');
	const messages = await getMessageHistory(parsed.data.childId, tenantId, limit);
	return json({ messages });
};

export const POST: RequestHandler = async ({ request, params, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	// child ロールが親を騙って兄弟へメッセージを送るのを止める (家庭内 IDOR / CWE-639)。
	// body の読み取りやプラン解決 (DB アクセス) より**前**に置く。
	requireChildAccess(locals, asChildId(params.childId));

	const body = await request.json();

	const parsed = sendMessageSchema.safeParse({
		...body,
		childId: params.childId,
	});
	if (!parsed.success) {
		return validationError(parsed.error.issues[0]?.message ?? '入力が不正です');
	}

	// #4504: 自由テキストは premium 限定 (LP の訴求どおり)。UI を隠すだけでは直接 POST を
	// 素通しするため server で強制する (AI 提案の validateSuggestRequest と同型)。
	// 定型スタンプ (`messageType: 'stamp'`) は全プランのままにする。
	if (parsed.data.messageType === 'text') {
		const licenseStatus = context.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
		const tier = await resolveFullPlanTier(tenantId, licenseStatus, context.plan);
		if (!isFreeTextMessageUnlocked(tier)) {
			// #4710: プラン制限の 403 は要求 tier つきで返す。固定 userMessage だと
			// 「スタンダード以上に」しか言えず、スタンダード契約者が premium 限定の
			// 本機能を叩いたときに次の行動を示せない。自由テキストは premium 限定 (#4504)。
			// #4767 PO 回答 #4: 顧客に届く文言は errors.ts が機能名 + tier + 導線で 1 本に組み立てる
			return planLimitError('family', CHEER_LABELS.freeTextFeatureName, { tenantId, tier });
		}
	}

	const message = await sendMessage(parsed.data, tenantId);
	return json(message, { status: 201 });
};
