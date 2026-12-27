<script lang="ts">
import type { Snippet } from 'svelte';
import AdminLayout from '#lib/features/admin/components/AdminLayout.svelte';
import ArchivedResourceBanner from '#lib/features/admin/components/ArchivedResourceBanner.svelte';
import DeletionGraceBanner from '#lib/features/admin/components/DeletionGraceBanner.svelte';
import ParentGateReauthDialog from '#lib/features/admin/components/ParentGateReauthDialog.svelte';
import SetupResumeBanner from '#lib/features/admin/components/SetupResumeBanner.svelte';
import TrialBanner from '#lib/features/admin/components/TrialBanner.svelte';
import TrialEndedDialog from '#lib/features/admin/components/TrialEndedDialog.svelte';
import TrialStartedNotice from '#lib/features/admin/components/TrialStartedNotice.svelte';
import { startParentGateInactivityRedirect } from '#lib/features/admin/parent-gate-inactivity.ts';
import type { OnboardingProgress } from '#lib/server/services/onboarding-service.ts';
import DebugPlanIndicator from '#lib/ui/components/DebugPlanIndicator.svelte';
import { page } from '$app/state';

interface Props {
	data: {
		isPremium?: boolean;
		planTier?: 'free' | 'standard' | 'family';
		authMode?: string;
		debugPlanSummary?: string | null;
		trialJustExpired?: boolean;
		// PO 決裁 2026-09-10 決定 3(a): 自動開始の告知 (着地直後の 1 回だけ非 null)
		trialStartedNoticeEndDate?: string | null;
		trialStatus?: {
			isTrialActive: boolean;
			daysRemaining: number;
			trialUsed: boolean;
		};
		// #4708: 無料プランの上限で archive 中の 3 資源の件数 (+layout.server.ts が配布)
		archivedSummary?: {
			archivedChildCount: number;
			archivedActivityCount: number;
			archivedChecklistTemplateCount: number;
			totalCount: number;
			hasArchivedResources: boolean;
		};
		// #2821: setup 由来遷移 (`?from=setup`) 時のみ非 null
		setupOnboarding?: OnboardingProgress | null;
		// parent-gate inactivity redirect 起動フラグ (PIN gate 有効時のみ true)
		pinGateActive?: boolean;
		// #3291: ADR-0040 実行モード (`+layout.server.ts` が locals.runtimeMode を配布)。
		// AdminLayout へ橋渡しし、NUC で SaaS 専用ガイド手順を除外するために使う。
		runtimeMode?: string;
		// #3296: Stripe 決済の有効性 (`+layout.server.ts` が isStripeEnabled() を配布)。
		// AdminLayout へ橋渡しし、Stripe 無効時に requiredStripe='enabled' ガイド手順を除外する。
		stripeEnabled?: boolean;
		// #1781 / #4699: 退会 (アカウント削除) 申請中の猶予状態。全 admin ページで
		// 「あと N 日 / 復元する」を出すために layout が受け取る
		gracePeriodStatus?: {
			isSoftDeleted: boolean;
			softDeletedAt: string | null;
			gracePeriodDays: number;
			physicalDeletionDate: string | null;
			daysRemaining: number;
			isExpired: boolean;
			planTier: string | null;
		} | null;
	};
	children: Snippet;
}

let { data, children }: Props = $props();

// parent-gate inactivity redirect: PIN gate 有効時のみ、15 分アイドルで親 session を logout し
// /switch (子供選択画面) へ自動リダイレクトする。放置画面を子供が触れない本来の意図を、
// 「固める」のでなく「子供選択画面に戻す」挙動で達成する (ユーザ報告: 放置でタイムアウト→操作不能)。
$effect(() => {
	if (!data.pinGateActive) return;
	return startParentGateInactivityRedirect({
		onTimeout: async () => {
			try {
				await fetch('/api/v1/parent-gate/logout', { method: 'POST' });
			} catch {
				// logout 失敗時も /switch には戻す (server session は遅くとも 15 分で失効する)
			}
			window.location.href = '/switch?timedOut=1';
		},
	});
});

// #4866 系 / PO 決裁 2026-09-10 決定 4(a): form action が親 PIN gate で止められたとき、
// **この画面のまま**おやカギを入れ直せるようにする。
//
// 旗を立てるのは `withParentGate` (単一の seam) なので、どの admin 画面のどの action で
// 起きても同じ体験になる。各 page が `form?.error` を描いているとは限らない
// (実測: 22 file 中、汎用の `error` を画面に出しているのは一部だけ) ため、
// **layout 側で旗を拾う**のが要点。
const parentGateRequired = $derived(
	(page.form as { parentGateRequired?: boolean } | null | undefined)?.parentGateRequired === true,
);
let parentGateReauthOpen = $state(false);
$effect(() => {
	// 保護者が閉じた後に再度開かないよう、旗が false → true に変わったときだけ開く。
	if (parentGateRequired) parentGateReauthOpen = true;
});

const trial = $derived(data.trialStatus);
// #3033 (PO 指摘 2026-06-12): body バナーは urgent (trial 残 1 日以下) のみ。
// 残日数 = header pill / 開始導線 = /admin/subscription / 期限切れ = TrialEndedDialog (#770)。
// 全ページ常設の販促バナーは無料版ユーザーの不利益になるため置かない (ADR-0012 準用)
const showTrialBanner = $derived(
	data.authMode !== 'local' && trial && trial.isTrialActive && trial.daysRemaining <= 1,
);
// #3033: header pill 用 (trial 非 active 時は null で非表示)
const trialDaysRemaining = $derived(trial?.isTrialActive ? trial.daysRemaining : null);

// #770: トライアル終了検知 — server から trialJustExpired が来たらダイアログを表示
// $effect で一度 true になったら dismiss するまで維持する
let showTrialEndedDialog = $state(false);
$effect(() => {
	if (data.trialJustExpired) {
		showTrialEndedDialog = true;
	}
});

// #2904: 旧 #839 FeedbackFab (右下常設バルーン) は撤去。フィードバック導線は
// 設定 > サポート (/admin/settings/support) の単独 SSOT (PO 判断: 各ページには不要)。
</script>

<AdminLayout mode="live" basePath="/admin" isPremium={data.isPremium ?? false} planTier={data.planTier ?? 'free'} authMode={data.authMode} {trialDaysRemaining} runtimeMode={data.runtimeMode} stripeEnabled={data.stripeEnabled}>
	<!-- PO 決裁 2026-09-10 決定 3(a): 申込経路から自動開始した無料体験を着地直後に 1 度告げる。
	     `?trialStarted=1` が付いた最初の描画だけ非 null になる (次の遷移で query が落ちて消える)。 -->
	<TrialStartedNotice endDate={data.trialStartedNoticeEndDate ?? null} />
	<!-- #4699: 退会 (アカウント削除) 申請中は全 admin ページで状態と復元導線を出す。
	     旧実装は設定 > アカウントの 1 画面だけで、申請を忘れた保護者が猶予経過で全データを失っていた -->
	{#if data.gracePeriodStatus?.isSoftDeleted}
		<div style:margin-bottom="16px">
			<DeletionGraceBanner status={data.gracePeriodStatus} testid="admin-deletion-grace-banner" />
		</div>
	{/if}
	<!-- #2821: setup 由来で admin に着地したときの文脈バナー (続きの step へ戻る導線) -->
	{#if data.setupOnboarding}
		<div style:margin-bottom="16px">
			<SetupResumeBanner onboarding={data.setupOnboarding} variant="context" />
		</div>
	{/if}
	{#if showTrialBanner && trial}
		<div style:margin-bottom="16px">
			<TrialBanner isTrialActive={trial.isTrialActive} daysRemaining={trial.daysRemaining} />
		</div>
	{/if}
	<!-- #4708: 無料プランの上限で archive 中のお子さま / 活動 / チェックリストの告知 (件数 + プラン導線)。
	     FAQ / pricing「削除されず、管理画面で確認でき、有料プランで元に戻る」を画面で成立させる -->
	{#if data.archivedSummary?.hasArchivedResources}
		<div style:margin-bottom="16px">
			<ArchivedResourceBanner summary={data.archivedSummary} basePath="/admin" />
		</div>
	{/if}
	{@render children()}
</AdminLayout>
<TrialEndedDialog
	bind:open={showTrialEndedDialog}
	onDismiss={() => { showTrialEndedDialog = false; }}
/>
<ParentGateReauthDialog
	bind:open={parentGateReauthOpen}
	onClose={() => { parentGateReauthOpen = false; }}
/>
<DebugPlanIndicator summary={data.debugPlanSummary ?? null} />
