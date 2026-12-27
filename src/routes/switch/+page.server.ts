import { redirect } from '@sveltejs/kit';
import { formIdString } from '#lib/domain/form-value.ts';
import { asChildId } from '#lib/domain/ids.ts';
import { SWITCH_PAGE_LABELS } from '#lib/domain/labels.ts';
import { getAuthMode, requireTenantId } from '#lib/server/auth/factory.ts';
import { setSelectedChildCookie } from '#lib/server/auth/selected-child-cookie.ts';
import { isPinConfigured } from '#lib/server/services/auth-service.ts';
import { resetChildData } from '#lib/server/services/child-data-reset-service.ts';
import { getAllChildren, getChildById } from '#lib/server/services/child-service.ts';
import {
	getOnboardingProgress,
	type OnboardingProgress,
} from '#lib/server/services/onboarding-service.ts';
import { PARENT_SESSION_COOKIE_NAME } from '#lib/server/services/parent-gate-session.ts';
import { dev } from '$app/env';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const tenantId = locals.context?.tenantId;
	if (!tenantId) {
		redirect(302, '/auth/login');
	}
	const reason = url.searchParams.get('reason');

	// 親管理画面で一定時間アイドル → /switch?timedOut=1 で自動リダイレクトされた旨を通知
	const timedOut = url.searchParams.get('timedOut') === '1';

	// EPIC #2310 子#2312: PIN gate modal 自動起動の query
	const pinRequired = url.searchParams.get('pinRequired') === '1';
	const rawNext = url.searchParams.get('next') ?? '/admin';
	// open redirect 防止: /admin 以下のみ許可
	const nextPath = rawNext.startsWith('/admin') ? rawNext : '/admin';

	let children = await getAllChildren(tenantId);

	// child ロールで childId が紐づけ済みの場合、自分のプロフィールのみ表示 (#0156)
	if (locals.context?.role === 'child' && locals.context.childId) {
		children = children.filter((c) => c.id === locals.context?.childId);
	}

	// #4641: **本画面では自動スキップしない**。子供用ナビの「きりかえ」と自動スリープ (#1292) が
	// ここへ来るため、無条件にホームへ送り返すとその 2 つが機能しなくなる (ボタンが無反応になり、
	// 15 分の休憩導線が消える)。ログイン直後の 1 回だけをホームへ送る責務は
	// `resolvePostLoginLanding` (`#lib/server/auth/post-login-landing.ts`) が持つ。

	const authMode = getAuthMode();
	// #4050: 親ゲート modal をクライアント側で開けるか (= 既にログイン済で /admin を要求できる状態)。
	// 旧実装は cognito モードで adminLink を常に '/auth/login' 固定にしていたため、ログイン済
	// ユーザが「ご家族の見守り画面」を click すると client 側 handler が早期 return し、
	// /auth/login → /admin → /switch?pinRequired=1 の同一 URL 往復に落ちていた。往復後は
	// component が再マウントされず data.pinRequired も true のままなので modal 自動 open の
	// $effect が no-op になり、modal が二度と開かない dead-end が発生する (無限ロックアウト)。
	const parentGateInteractive = authMode !== 'cognito' || locals.identity != null;
	// 未ログイン (cognito) のみ /auth/login。ログイン済 / local は /admin (JS 無効時も
	// middleware redirect で /switch?pinRequired=1 に戻り modal が初期表示される)。
	const adminLink = parentGateInteractive ? '/admin' : '/auth/login';
	// child ロールにはご家族の見守り画面リンクを非表示（local モードでは常に表示）
	const showAdminLink = authMode === 'local' || locals.context?.role !== 'child';

	// #2821: セットアップ再開導線。親が登録 (≥1 child) 後に setup を離脱して /switch に
	// 着地したとき、残りの初期設定 step への再入口が UI 上消えていた問題への対処。
	// 子ロールには出さない (親の見守り設定タスクのため)。onboarding 取得失敗は導線非表示で
	// ページ全体を守る。Anti-engagement (ADR-0012): allCompleted なら banner は描画されない。
	// #4712: demo は setup 完了を記録できない (write no-op) ため「あと 2 ステップ」バナーが
	// 常時出続け、しかも次の step の行き先が /switch 自身 = 自己ループになる。demo では出さない。
	const isParentContext =
		locals.isDemo !== true && (authMode === 'local' || locals.context?.role !== 'child');
	let onboarding: OnboardingProgress | null = null;
	// #4866 系 QM 監査 (onboarding) / PO 差し戻し 2026-09-09:
	// checklist の「お子さまの画面を確認する」は **`/switch` を開いただけでは完了しない**。
	// 完了を書くのは `(child)/+layout.server.ts`、つまり**子供を選んで子供画面に入った時点**。
	// リンクを踏んだ保護者には「押したのに終わらない」に見えるので、あと 1 タップ要ることを
	// この画面で出す。banner (SetupResumeBanner) は下の自己ループ回避で消えるため、
	// **banner を消したあとも残る**よう別の値として持つ。
	let childScreenPending = false;
	if (isParentContext) {
		try {
			onboarding = await getOnboardingProgress(tenantId, '/admin');
			childScreenPending =
				onboarding?.items?.some((item) => item.key === 'child_screen' && !item.completed) === true;
			// #4866 系 QM 監査 (onboarding) / PO 差し戻し 2026-09-09:
			// **本番でも同じ自己ループが起きる**。checklist の「お子さまの画面を確認する」は
			// `/switch` を踏んだだけでは完了せず (完了は子供を選んで子供画面に入った時点)、
			// その項目が最後の 1 つになると `nextRecommendation.href` が `/switch` 自身を指す。
			// **いま見ている画面へ「次はこちら」と誘う**バナーになり、押しても何も起きない。
			// demo の #4712 と同じ形なので、同じ場所で同じように出さない。
			// 子供カード本体は下にあるので導線は失われない。
			if (onboarding?.nextRecommendation?.href === '/switch') onboarding = null;
		} catch {
			onboarding = null;
		}
	}

	// #2992 (EPIC #2990): 「初回は作る・既存は入る」分岐。PIN 未設定 tenant には
	// gate modal を login でなく新規作成 (入力→確認) フローで表示する。
	const pinConfigured = await isPinConfigured(tenantId);

	return {
		children,
		adminLink,
		parentGateInteractive,
		showAdminLink,
		reason,
		timedOut,
		pinRequired,
		nextPath,
		onboarding,
		childScreenPending,
		pinConfigured,
		// #2993: PIN 忘れ救済 (/auth/reset-pin) は cognito identity でのみ提供 (local は operator reset #2994)
		pinResetAvailable: locals.identity?.type === 'cognito',
	};
};

export const actions: Actions = {
	select: async ({ request, cookies, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const childId = formData.get('childId');

		if (!childId) {
			return { error: SWITCH_PAGE_LABELS.errorChildRequired };
		}

		// child ロールは紐づけ済みの自分のプロフィールのみ選択可 (#0156)
		if (locals.context?.role === 'child' && locals.context.childId) {
			if (asChildId(String(childId)) !== locals.context.childId) {
				return { error: SWITCH_PAGE_LABELS.errorChildNotSelectable };
			}
		}

		setSelectedChildCookie(cookies, asChildId(String(childId)));

		// EPIC #2310 子#2314: 子供モード切替時の PIN session 破棄 (構造的核心)
		// 親が /admin で作業 → /switch で別の子供 profile 選択 → cookie 削除しないと
		// 次に子が「ご家族の見守り画面」リンク click した時に再 PIN 要求なしで /admin 即到達 = privacy リスク継続
		cookies.delete(PARENT_SESSION_COOKIE_NAME, { path: '/' });

		const child = await getChildById(asChildId(String(childId)), tenantId);
		const uiMode = child?.uiMode ?? 'preschool';
		redirect(303, `/${uiMode}/home`);
	},

	resetChild: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		if (!dev) {
			return { error: 'Not available in production' };
		}

		const formData = await request.formData();
		const childId = asChildId(formIdString(formData.get('childId')));

		if (!childId) {
			return { error: 'Invalid childId' };
		}

		// route↔DB 境界 (CLAUDE.md / ADR-0061): raw ORM 削除は service 層へ移譲。
		// tenant scoping は resetChildData が getChildById で検証する。
		const result = await resetChildData(childId, tenantId);
		if (!result.reset) {
			return { error: 'Invalid childId' };
		}
		return result;
	},
};
