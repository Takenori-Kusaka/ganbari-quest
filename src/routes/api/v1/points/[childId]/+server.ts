import { json } from '@sveltejs/kit';
import { asChildId } from '#lib/domain/ids.ts';
import { requireChildAccess } from '#lib/server/auth/factory.ts';
import { notFound, validationError } from '#lib/server/errors.ts';
import { getPointBalance } from '#lib/server/services/point-service.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	const childId = asChildId(params.childId);
	if (!childId) return validationError('IDが不正です');
	// child ロールは自分の残高のみ (兄弟のポイントを覗けない)。
	requireChildAccess(locals, childId);

	const result = await getPointBalance(childId, tenantId);
	if ('error' in result) {
		return notFound('こどもがみつかりません');
	}

	return json(result);
};
