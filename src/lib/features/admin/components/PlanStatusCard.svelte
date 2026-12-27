<script lang="ts">
import { SUBSCRIPTION_PLAN } from '#lib/domain/constants/subscription-plan.ts';
import { FEATURES_LABELS } from '#lib/domain/labels.ts';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';

/**
 * 本カードが読む部分だけ (SSOT は `TrialStatus` / `TrialStatusView`、trial-service.ts)。
 * #4628: 描画しない `trialEndDate` を宣言していたため、`isTrialActive:true` + `trialEndDate:null`
 * という不正な組み合わせをここでも構成できた (実際 test fixture が構成していた)。読まない値は持たない。
 */
interface TrialStatusProp {
	isTrialActive: boolean;
	trialUsed: boolean;
	daysRemaining: number;
	trialTier?: 'standard' | 'family' | null;
}

interface Props {
	planTier: 'free' | 'standard' | 'family';
	activityCount?: number;
	activityMax?: number | null;
	childCount?: number;
	childMax?: number | null;
	retentionDays?: number | null;
	/** #730: トライアル中は plan が standard/family に解決済みでも trial 文脈を表示する */
	trialStatus?: TrialStatusProp | null;
	/**
	 * #767: ワンクリックアップグレード — planId を受け取って実際のアップグレード経路を起動する。
	 *
	 * #4139: **プランページ (/admin/subscription) 上で描画するときは必ず渡すこと**。
	 * 未指定時のフォールバックはプランページ自身へのリンクであり、プランページ上では
	 * 自己リンク (押しても何も起きない) になる。
	 */
	onUpgrade?: ((planId: string) => void) | null;
	/** #767: Checkout 処理中フラグ */
	upgradeLoading?: boolean;
	/** リンクのベースパス (デモ用) */
	basePath?: string;
}

let {
	planTier,
	activityCount = 0,
	activityMax = null,
	childCount = 0,
	childMax = null,
	retentionDays = null,
	trialStatus = null,
	onUpgrade = null,
	upgradeLoading = false,
	basePath = '/admin',
}: Props = $props();

const FREE_LABEL = { name: FEATURES_LABELS.planStatusCard.freePlan, icon: '' };
const planLabels: Record<string, { name: string; icon: string }> = {
	free: FREE_LABEL,
	standard: { name: FEATURES_LABELS.planStatusCard.standardPlan, icon: '⭐' },
	family: { name: FEATURES_LABELS.planStatusCard.familyPlan, icon: '⭐⭐' },
};

const label: { name: string; icon: string } = $derived(planLabels[planTier] ?? FREE_LABEL);
const retentionLabel = $derived(
	retentionDays === null
		? FEATURES_LABELS.planStatusCard.unlimited
		: FEATURES_LABELS.planStatusCard.retentionDays(retentionDays),
);

// #730: free + トライアル中 のケース。
// #4707: トライアル中は planTier がトライアルの tier に解決済み (resolvePlanTier) なので、
// trialNote の「○○ プランの全機能を体験中」は実 planTier のラベル (label.name) を出す。
// 別経路 (trialStatus.trialTier) から組み立てると、本契約後に DEBUG_PLAN=family 等で
// planTier と食い違う文言 (「スタンダード プランの全機能を体験中」) が残る。
// トライアル中でない (有料契約中を含む) なら trialStatus.isTrialActive=false で本 note 自体が出ない。
const isOnTrial = $derived(trialStatus?.isTrialActive === true);
const trialDaysRemaining = $derived(trialStatus?.daysRemaining ?? 0);
</script>

<Card class="plan-status-card plan-status-card--{planTier}">
	<div class="plan-status" data-testid="plan-status-card" data-plan-tier={planTier}>
		<h3 class="plan-status__title">
			{#if label.icon}<span class="plan-status__icon">{label.icon}</span>{/if}
			{label.name}
			{#if isOnTrial}
				<span class="plan-status__trial-badge" data-testid="plan-status-trial-badge">
					{FEATURES_LABELS.planStatusCard.trialBadge(trialDaysRemaining)}
				</span>
			{/if}
		</h3>

		<div class="plan-status__stats">
			<div class="plan-status__stat">
				<span class="plan-status__stat-label">{FEATURES_LABELS.planStatusCard.statCustomActivity}</span>
				<span class="plan-status__stat-value">
					{activityCount} / {activityMax === null ? FEATURES_LABELS.planStatusCard.unlimited : activityMax}
				</span>
			</div>
			<div class="plan-status__stat">
				<span class="plan-status__stat-label">{FEATURES_LABELS.planStatusCard.statChildren}</span>
				<span class="plan-status__stat-value">
					{childCount} / {childMax === null ? FEATURES_LABELS.planStatusCard.unlimited : childMax}
				</span>
			</div>
			<div class="plan-status__stat">
				<span class="plan-status__stat-label">{FEATURES_LABELS.planStatusCard.statRetention}</span>
				<span class="plan-status__stat-value">{retentionLabel}</span>
			</div>
		</div>

		{#if isOnTrial}
			<p class="plan-status__trial-note" data-testid="plan-status-trial-note">
				{FEATURES_LABELS.planStatusCard.trialNote(label.name)}
			</p>
			{#if onUpgrade}
				<Button
					variant="primary"
					size="md"
					class="plan-status__cta--upgrade-btn"
					disabled={upgradeLoading}
					data-testid="plan-status-trial-cta"
					onclick={() => onUpgrade?.(SUBSCRIPTION_PLAN.MONTHLY)}
				>
					{upgradeLoading ? FEATURES_LABELS.planStatusCard.processingText : FEATURES_LABELS.planStatusCard.makeContractBtn}
				</Button>
			{:else}
				<a
					href="{basePath}/subscription"
					class="plan-status__cta plan-status__cta--upgrade"
					data-testid="plan-status-trial-cta"
				>
					{FEATURES_LABELS.planStatusCard.makeContractBtn}
				</a>
			{/if}
		{:else if planTier === 'free'}
			{#if onUpgrade}
				<Button
					variant="primary"
					size="md"
					class="plan-status__cta--upgrade-btn"
					disabled={upgradeLoading}
					data-testid="plan-status-free-cta"
					onclick={() => onUpgrade?.(SUBSCRIPTION_PLAN.MONTHLY)}
				>
					{upgradeLoading ? FEATURES_LABELS.planStatusCard.processingText : FEATURES_LABELS.planStatusCard.upgradeBtn}
				</Button>
			{:else}
				<a
					href="{basePath}/subscription"
					class="plan-status__cta plan-status__cta--upgrade"
					data-testid="plan-status-free-cta"
				>
					{FEATURES_LABELS.planStatusCard.upgradeBtn}
				</a>
			{/if}
		{:else if planTier === 'standard'}
			<div class="plan-status__actions">
				{#if onUpgrade}
					<!-- #4139: プランページ上ではアップグレードを実行する。
					     「プランの詳細」リンクはこのページ自身を指すため描画しない (自己リンク解消)。 -->
					<Button
						variant="primary"
						size="sm"
						class="plan-status__cta--family-btn"
						disabled={upgradeLoading}
						data-testid="plan-status-family-cta"
						onclick={() => onUpgrade?.(SUBSCRIPTION_PLAN.FAMILY_MONTHLY)}
					>
						{upgradeLoading ? FEATURES_LABELS.planStatusCard.processingText : FEATURES_LABELS.planStatusCard.familyUpgradeBtn}
					</Button>
				{:else}
					<a href="{basePath}/subscription" class="plan-status__cta plan-status__cta--detail">{FEATURES_LABELS.planStatusCard.planDetailLink}</a>
					<a
						href="{basePath}/subscription"
						class="plan-status__cta plan-status__cta--family"
						data-testid="plan-status-family-cta"
					>{FEATURES_LABELS.planStatusCard.familyUpgradeBtn}</a>
				{/if}
			</div>
		{/if}
	</div>
</Card>

<style>
	.plan-status {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.plan-status__title {
		font-size: 0.95rem;
		font-weight: 700;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.375rem;
	}
	.plan-status__trial-badge {
		font-size: 0.7rem;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--color-premium-bg);
		color: var(--color-premium);
		border: 1px solid var(--color-border-premium);
	}
	.plan-status__trial-note {
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		margin: 0;
		line-height: 1.4;
	}
	:global(.plan-status-card--free) .plan-status__title {
		color: var(--color-text-secondary);
	}
	:global(.plan-status-card--standard) .plan-status__title {
		color: var(--color-premium);
	}
	:global(.plan-status-card--family) .plan-status__title {
		color: var(--color-gold-700, var(--color-amber-700));
	}
	:global(.plan-status-card--standard) {
		border-color: var(--color-premium-bg);
		background: linear-gradient(135deg, var(--color-premium-bg), var(--color-surface-card));
	}
	:global(.plan-status-card--family) {
		border-color: var(--color-gold-200, var(--color-amber-200));
		background: linear-gradient(135deg, var(--color-gold-50, var(--color-amber-50)), var(--color-surface-card));
	}
	.plan-status__stats {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.5rem;
	}
	.plan-status__stat {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
	}
	.plan-status__stat-label {
		font-size: 0.7rem;
		color: var(--color-text-tertiary);
	}
	.plan-status__stat-value {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--color-text-primary);
	}
	.plan-status__cta {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.25rem;
		padding: 0.5rem 1rem;
		border-radius: var(--radius-md);
		font-size: 0.8rem;
		font-weight: 700;
		text-decoration: none;
		transition: all 0.15s;
	}
	.plan-status__cta--upgrade {
		background: linear-gradient(135deg, var(--color-premium), var(--color-premium-light));
		color: white;
	}
	.plan-status__cta--upgrade:hover {
		opacity: 0.9;
	}
	.plan-status__actions {
		display: flex;
		gap: 0.5rem;
	}
	.plan-status__cta--detail {
		background: var(--color-surface-secondary);
		color: var(--color-text-secondary);
		flex: 1;
	}
	.plan-status__cta--detail:hover {
		background: var(--color-surface-tertiary);
	}
	.plan-status__cta--family {
		background: var(--color-surface-warm);
		color: var(--color-gold-700, var(--color-amber-700));
		flex: 1;
	}
	.plan-status__cta--family:hover {
		background: var(--color-gold-200, var(--color-amber-200));
	}
</style>
