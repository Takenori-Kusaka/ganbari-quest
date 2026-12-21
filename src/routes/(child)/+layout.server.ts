import { redirect } from '@sveltejs/kit';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { asChildId, type ChildId } from '#lib/domain/ids.ts';
import type { CurrencyCode, PointSettings, PointUnitMode } from '#lib/domain/point-display.ts';
import { DEFAULT_POINT_SETTINGS } from '#lib/domain/point-display.ts';
import { hasAgeTierCapability, UI_MODES } from '#lib/domain/validation/age-tier.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { setSelectedChildCookie } from '#lib/server/auth/selected-child-cookie.ts';
import { getSetting, getSettings } from '#lib/server/db/settings-repo.ts';
import { getAllChildren, getChildById } from '#lib/server/services/child-service.ts';
import { markChildScreenVisited } from '#lib/server/services/onboarding-service.ts';
import {
	getPlanLimits,
	isPaidTier,
	resolveFullPlanTier,
} from '#lib/server/services/plan-limit-service.ts';
import { getPointBalance } from '#lib/server/services/point-service.ts';
import { getStampCardStatus } from '#lib/server/services/stamp-card-service.ts';
import { getChildStatus } from '#lib/server/services/status-service.ts';
import {
	getTenantValuePreview,
	type MilestoneAchievement,
} from '#lib/server/services/value-preview-service.ts';
import type { LayoutServerLoad } from './$types';

/**
 * #1600 ADR-0023 I9: 指定 child のマイルストーン進捗を取得する。
 * 取得失敗時は空配列フォールバック（バナー非表示）で child UI 全体を守る。
 */
async function loadMilestonesForChild(
	tenantId: string,
	childId: ChildId,
): Promise<MilestoneAchievement[]> {
	try {
		const preview = await getTenantValuePreview(tenantId);
		const childPreview = preview.children.find((c) => c.childId === childId);
		return childPreview?.milestones ?? [];
	} catch {
		return [];
	}
}

/**
 * #2353 設計欠陥 6: PIN gate 初心者導線 dialog の表示要否を判定する。
 * baby モードはゲーミフィケーション非適用 (ADR-0011) のため常に「表示済」扱い。
 * 取得失敗時は安全側 (表示しない) に倒す。
 */
async function loadPinGateOnboardingSeen(
	tenantId: string,
	effectiveMode: string,
): Promise<boolean> {
	if (effectiveMode === 'baby') return true;
	try {
		const value = await getSetting('pin_gate_onboarding_seen', tenantId);
		return value === 'true';
	} catch {
		return true;
	}
}

export const load: LayoutServerLoad = async ({ cookies, url, locals }) => {
	const tenantId = requireTenantId(locals);
	let childIdStr = cookies.get('selectedChildId');

	// context.childId がある場合（招待紐づけ済みの child ロール）は自動選択 (#0156)
	// #4641: cookie の属性は selected-child-cookie.ts に集約した。旧実装はここだけ httpOnly:false /
	// 有効期限なしで書いており、ブラウザを閉じると選択が消える (毎回選び直し) 挙動になっていた。
	if (!childIdStr && locals.context?.childId) {
		childIdStr = String(locals.context.childId);
		setSelectedChildCookie(cookies, childIdStr);
	}

	// 子供未選択の場合は /switch にリダイレクト
	if (!childIdStr) {
		redirect(302, '/switch');
	}

	const childId = asChildId(childIdStr);
	const child = await getChildById(childId, tenantId);
	if (!child) {
		cookies.delete('selectedChildId', { path: '/' });
		redirect(302, '/switch');
	}

	const uiMode = child.uiMode ?? 'preschool';

	// 全モード実装済み (#0167)
	const effectiveMode = UI_MODES.includes(uiMode as (typeof UI_MODES)[number])
		? uiMode
		: 'preschool';

	// 年齢帯不一致チェック: 異なるモードのルートにアクセスした場合リダイレクト
	const pathSegment = url.pathname.split('/')[1];
	if (
		pathSegment &&
		UI_MODES.includes(pathSegment as (typeof UI_MODES)[number]) &&
		pathSegment !== effectiveMode
	) {
		redirect(302, `/${effectiveMode}/home`);
	}

	// 独立したDB呼び出しを並列実行（LCP改善）
	const [balanceResult, statusResult, allChildren, pointSettingsRaw, stampCardResult] =
		await Promise.all([
			getPointBalance(childId, tenantId),
			getChildStatus(childId, tenantId),
			getAllChildren(tenantId),
			getSettings(['point_unit_mode', 'point_currency', 'point_rate'], tenantId),
			getStampCardStatus(childId, tenantId),
		]);

	// #1600 ADR-0023 I9: マイルストーン進捗を child layout で取得
	const milestones = await loadMilestonesForChild(tenantId, childId);

	const balance = 'error' in balanceResult ? 0 : balanceResult.balance;
	const level = 'error' in statusResult ? 1 : statusResult.level;
	const levelTitle = 'error' in statusResult ? 'かけだし' : statusResult.levelTitle;

	const pointSettings: PointSettings = {
		mode: (pointSettingsRaw.point_unit_mode as PointUnitMode) ?? DEFAULT_POINT_SETTINGS.mode,
		currency: (pointSettingsRaw.point_currency as CurrencyCode) ?? DEFAULT_POINT_SETTINGS.currency,
		rate: Number.parseFloat(pointSettingsRaw.point_rate ?? '') || DEFAULT_POINT_SETTINGS.rate,
	};

	// #4685 (ADR-0011): 準備モード (baby) はスタンプカード (収集) を持たない。
	// ヘッダーの「💮 0/5」+ カード dialog が出ないよう、layout の時点で null にする。
	const stampProgress =
		!hasAgeTierCapability(effectiveMode, 'stampCard') ||
		!stampCardResult ||
		'error' in stampCardResult
			? null
			: { filled: stampCardResult.filledSlots, total: stampCardResult.totalSlots };

	// オンボーディング「子供の画面を確認する」を自動マーク（fire-and-forget）
	markChildScreenVisited(tenantId).catch(() => {});

	// #2353 設計欠陥 6: PIN gate 初心者導線 dialog の表示要否判定 (補助関数に分離して complexity 抑止)
	const pinGateOnboardingSeen = await loadPinGateOnboardingSeen(tenantId, effectiveMode);

	// #789: プラン情報を child UI 配下で一元的に参照できるよう layout に集約する。
	// 従来は各 +page.server.ts が個別に resolveFullPlanTier を呼び直しており、
	// 「child 側で planTier を取得する手段が無い」状態だった。
	// 本 layout で 1 回だけ解決し、planTier / planLimits / isPremium を配布する。
	const planTier = await resolveFullPlanTier(
		tenantId,
		locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
		locals.context?.plan,
	);
	const planLimits = getPlanLimits(planTier);
	const isPremium = isPaidTier(planTier);

	return {
		child,
		balance,
		level,
		levelTitle,
		allChildren,
		uiMode: effectiveMode,
		pointSettings,
		stampProgress,
		stampCard: !stampCardResult || 'error' in stampCardResult ? null : stampCardResult,
		isPremium,
		planTier,
		planLimits,
		milestones,
		pinGateOnboardingSeen,
	};
};
