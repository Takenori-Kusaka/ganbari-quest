// /admin/subscription/cancel/thanks — 解約理由送信完了後の thanks ページ (#1596)
//
// #4329: 「ありがとうございました」だけを見せて終わる画面ではない。**解約手続きが
// 残っている場合がある**ため、残っていることと、その場で続ける手段を出す責務を持つ。

import { fail, redirect } from '@sveltejs/kit';
import {
	buildPortalFallbackLocation,
	PORTAL_FALLBACK_CONTEXT,
	PORTAL_UNAVAILABLE_PARAM,
} from '#lib/domain/constants/stripe-portal.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { withParentGate } from '#lib/server/auth/parent-gate.ts';
import { logger } from '#lib/server/logger.ts';
import { getLicenseInfo } from '#lib/server/services/license-service.ts';
import { createPortalSession } from '#lib/server/services/stripe-service.ts';
import { isStripeEnabled } from '#lib/server/stripe/client.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const tenantId = requireTenantId(locals);
	const license = await getLicenseInfo(tenantId);

	const isPaidPlan = !!license?.stripeSubscriptionId;
	const hasStripeCustomer = !!license?.stripeCustomerId;
	const stripeEnabled = isStripeEnabled();

	return {
		isPaidPlan,
		hasStripeCustomer,
		stripeEnabled,
		// #4329: 解約 action が portal を作れなかったときだけ立つ。**契約が生きているのに
		// この画面に来た**時点で手続きは残っているため、param が無くても同じ扱いにする
		// (直リンク / 再読み込みで param が落ちても「解約できたつもり」を作らない)。
		portalUnavailable:
			url.searchParams.get(PORTAL_UNAVAILABLE_PARAM) === '1' ||
			(isPaidPlan && hasStripeCustomer && stripeEnabled),
		// #4329: `labels: CANCELLATION_LABELS` を返していたが、この定数は関数 (`freeTextHint`) を
		// 含むため **load の戻り値がシリアライズできず、この画面は常に 500 になっていた**
		// (解約導線の最後で顧客がエラーページに落ちる)。画面側は labels を直接 import しており
		// この受け渡しは元々使われていない。
	};
};

export const actions: Actions = withParentGate({
	// #4329: 「Stripe へ行く」と名乗る CTA が実際に Stripe へ行く唯一の手段。
	// 旧実装のボタンは自アプリのプラン画面へ戻すだけで、顧客は解約できたと誤解していた。
	openPortal: async ({ locals, url }) => {
		const tenantId = requireTenantId(locals);
		const returnUrl = new URL('/admin/subscription', url).toString();

		const portalResult = await createPortalSession(tenantId, returnUrl, {
			kind: 'subscription_cancel',
		});

		if ('url' in portalResult) {
			// flow が拒否された場合は portal ホームに着く。#4270 と同じく、どこで手続きを
			// 続けるかを示せる自画面へ戻す (顧客に原因は説明しない、ADR-0062)。
			if (portalResult.flowFallback) {
				// #4548: 理由も渡す (ご契約情報が確認できない場合は再試行では出口にならない)。
				throw redirect(
					303,
					buildPortalFallbackLocation(PORTAL_FALLBACK_CONTEXT.CANCEL, portalResult.flowFallback),
				);
			}
			// SvelteKit 3 は外部 URL への redirect を既定で拒否する (#5096)。Stripe カスタマーポータルだけを許可する
			throw redirect(303, portalResult.url, { external: ['https://billing.stripe.com'] });
		}

		logger.error(
			`[STRIPE] 解約 thanks からの portal 再試行に失敗しました: tenant=${tenantId} reason=${portalResult.error}`,
		);
		// 内部の失敗コードは載せない。顧客には「次に取れる手」だけを返す (ADR-0062)。
		return fail(503, { portalRetryFailed: true });
	},
} satisfies Actions);
