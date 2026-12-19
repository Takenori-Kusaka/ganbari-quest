// src/lib/server/debug-plan.ts
// 開発モード専用 — プラン / トライアル状態を環境変数で上書きするデバッグ機構 (#758)
//
// ローカル開発・Playwright E2E で「free / standard / family」「trial 各状態」を
// 切り替えて動作確認するために使う。`dev === true` かつ env が設定されている
// 場合にのみ有効。本番 (`dev === false`) では常に無効。

import { dev } from '$app/env';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { SUBSCRIPTION_PLAN } from '#lib/domain/constants/subscription-plan.ts';
import { toJSTDateString } from '#lib/domain/date-utils.ts';
import type { AuthContext } from '#lib/server/auth/types.ts';
import type { TrialTier } from '#lib/server/services/trial-service.ts';

/** 許容される DEBUG_PLAN 値 */
export type DebugPlan = 'free' | 'standard' | 'family';

/** 許容される DEBUG_TRIAL 値 */
export type DebugTrial = 'active' | 'expired' | 'not-started';

export interface DebugPlanOverride {
	licenseStatus: AuthContext['licenseStatus'];
	plan?: string;
}

/**
 * #4628: 「期限があるならティアもある」(active) / 「どちらも無い」(expired / not-started) の
 * 2 状態しか存在しないので、直積ではなく union で表す。直積のままだと
 * `if (override.endDate)` で narrowing しても tier が `TrialTier | null` に残り、
 * 呼び出し側 (`computeTrialStatus`) が `?? 'standard'` で埋める band-aid を要求してしまう。
 */
export type DebugTrialOverride =
	| { endDate: string; tier: TrialTier; trialUsed: boolean }
	| { endDate: null; tier: null; trialUsed: boolean };

const VALID_PLANS: ReadonlySet<string> = new Set(['free', 'standard', 'family']);
const VALID_TRIALS: ReadonlySet<string> = new Set(['active', 'expired', 'not-started']);
const VALID_TRIAL_TIERS: ReadonlySet<string> = new Set(['standard', 'family']);

/**
 * DEBUG_PLAN env に基づくプラン上書きを返す。
 * dev モードでない、または env 未設定の場合は null。
 */
export function getDebugPlanOverride(): DebugPlanOverride | null {
	if (!dev) return null;
	const raw = process.env.DEBUG_PLAN?.trim().toLowerCase();
	if (!raw) return null;
	if (!VALID_PLANS.has(raw)) {
		console.warn(
			`[debug-plan] DEBUG_PLAN="${raw}" is invalid. Expected one of: free, standard, family`,
		);
		return null;
	}
	switch (raw as DebugPlan) {
		case 'free':
			return { licenseStatus: AUTH_LICENSE_STATUS.NONE, plan: undefined };
		case 'standard':
			return { licenseStatus: AUTH_LICENSE_STATUS.ACTIVE, plan: SUBSCRIPTION_PLAN.MONTHLY };
		case 'family':
			return { licenseStatus: AUTH_LICENSE_STATUS.ACTIVE, plan: SUBSCRIPTION_PLAN.FAMILY_MONTHLY };
	}
}

/**
 * DEBUG_PLAN による plan tier の直接 override を返す (#758 / #2919)。
 *
 * `resolvePlanTier` は AUTH_MODE=local (セルフホスト) / anonymous (demo) で tier を
 * 無条件 family に強制するため、licenseStatus 経由の `getDebugPlanOverride` だけでは
 * local モードの dev / E2E で free・standard の表示検証ができない (#758 の意図が半減する)。
 * 本関数を mode 強制より前に評価することで、dev 環境では DEBUG_PLAN が常に最優先になる。
 * dev でない、または env 未設定 / 不正値の場合は null (不正値の warn は
 * `getDebugPlanOverride` 側が担うため、ここでは黙って null を返す)。
 */
export function getDebugPlanTier(): DebugPlan | null {
	if (!dev) return null;
	const raw = process.env.DEBUG_PLAN?.trim().toLowerCase();
	if (!raw || !VALID_PLANS.has(raw)) return null;
	return raw as DebugPlan;
}

/**
 * DEBUG_TRIAL env に基づくトライアル上書きを返す。
 * dev モードでない、または env 未設定の場合は null。
 */
export function getDebugTrialOverride(): DebugTrialOverride | null {
	if (!dev) return null;
	const rawTrial = process.env.DEBUG_TRIAL?.trim().toLowerCase();
	if (!rawTrial) return null;
	if (!VALID_TRIALS.has(rawTrial)) {
		console.warn(
			`[debug-plan] DEBUG_TRIAL="${rawTrial}" is invalid. Expected one of: active, expired, not-started`,
		);
		return null;
	}

	const rawTier = process.env.DEBUG_TRIAL_TIER?.trim().toLowerCase();
	let tier: TrialTier = 'standard';
	if (rawTier) {
		if (!VALID_TRIAL_TIERS.has(rawTier)) {
			console.warn(
				`[debug-plan] DEBUG_TRIAL_TIER="${rawTier}" is invalid. Expected one of: standard, family`,
			);
		} else {
			tier = rawTier as TrialTier;
		}
	}

	switch (rawTrial as DebugTrial) {
		case 'active': {
			// 7 日後を終了日とする（JST固定）
			const d = new Date();
			d.setDate(d.getDate() + 7);
			return { endDate: toJSTDateString(d), tier, trialUsed: true };
		}
		case 'expired':
			// #783: expired は trialUsed=true（archive トリガー判定に必要）
			return { endDate: null, tier: null, trialUsed: true };
		case 'not-started':
			return { endDate: null, tier: null, trialUsed: false };
	}
}

/**
 * デバッグ上書きが有効かどうか（インジケータ表示用）
 *
 * #2813 (Epic #2525 Phase 7 PR-L2): license key 全廃に伴い `DEBUG_LICENSE_KEY_VALID`
 * 上書きを撤廃。`DEBUG_PLAN` (subscription tier 切替) / `DEBUG_TRIAL` は残す。
 */
export function isDebugPlanActive(): boolean {
	return (
		getDebugPlanOverride() !== null ||
		getDebugTrialOverride() !== null ||
		getDebugCancelAtPeriodEnd() !== null
	);
}

/**
 * DEBUG_CANCEL_AT_PERIOD_END env に基づく「期末解約の予約中」上書きを返す (#3991)。
 *
 * 期末解約の予約状態は Stripe が SSOT (NFR-2) なので、`STRIPE_SECRET_KEY` を持たない
 * ローカル backend (sqlite / demo / pglite) では `getCancellationState()` が必ず null を返し、
 * 解約手続き中バナーの表示・取り消し導線を**一度も目視検証できない**。DEBUG_PLAN (#758) と
 * 同じ dev 限定 override でこれを検証可能にする。
 *
 * 値は請求期間の終了日 (`YYYY-MM-DD`)。`true` / `1` を渡した場合は 14 日後を使う。
 * dev でない、または env 未設定 / 不正値の場合は null (本番ビルドでは常に無効)。
 */
export function getDebugCancelAtPeriodEnd(): string | null {
	if (!dev) return null;
	const raw = process.env.DEBUG_CANCEL_AT_PERIOD_END?.trim();
	if (!raw) return null;
	if (raw === 'true' || raw === '1') {
		return new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
	}
	const parsed = new Date(raw);
	if (Number.isNaN(parsed.getTime())) {
		console.warn(
			`[debug-plan] DEBUG_CANCEL_AT_PERIOD_END="${raw}" is invalid. Expected YYYY-MM-DD or true`,
		);
		return null;
	}
	return parsed.toISOString();
}

/**
 * 現在のデバッグ状態を短い表示文字列として返す
 * 例: "plan=family", "trial=active(family)", "plan=standard trial=expired"
 */
export function getDebugPlanSummary(): string | null {
	if (!dev) return null;
	const parts: string[] = [];
	const rawPlan = process.env.DEBUG_PLAN?.trim().toLowerCase();
	if (rawPlan && VALID_PLANS.has(rawPlan)) {
		parts.push(`plan=${rawPlan}`);
	}
	const rawTrial = process.env.DEBUG_TRIAL?.trim().toLowerCase();
	if (rawTrial && VALID_TRIALS.has(rawTrial)) {
		// tier はアクティブ時のみ表示（expired/not-started では tier 無関係）
		const rawTier = process.env.DEBUG_TRIAL_TIER?.trim().toLowerCase();
		const tierStr =
			rawTrial === 'active' && rawTier && VALID_TRIAL_TIERS.has(rawTier) ? `(${rawTier})` : '';
		parts.push(`trial=${rawTrial}${tierStr}`);
	}
	return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * AuthContext に DEBUG_PLAN 上書きを適用した新しい context を返す。
 * 上書きが無い場合は元の context をそのまま返す。
 */
export function applyDebugPlanOverride(context: AuthContext | null): AuthContext | null {
	if (!context) return context;
	const override = getDebugPlanOverride();
	if (!override) return context;
	return {
		...context,
		licenseStatus: override.licenseStatus,
		plan: override.plan,
	};
}
