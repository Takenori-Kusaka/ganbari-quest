<script lang="ts">
import type { BattleResult, BattleStats, Enemy } from '#lib/domain/battle-types.ts';
import type { ChildId } from '#lib/domain/ids.ts';
import { getBattleLabels } from '#lib/domain/labels.ts';
import BattleScene from './BattleScene.svelte';

let {
	data,
	battleResult = null,
	loading = false,
}: {
	data: {
		child: { id: ChildId; uiMode: string } | null;
		battle: {
			battleId: string;
			enemy: Enemy;
			playerStats: BattleStats;
			scaledEnemyMaxHp: number;
			completed: boolean;
			result: { outcome: 'win' | 'lose'; rewardPoints: number; turnsUsed: number } | null;
		} | null;
	};
	battleResult: BattleResult | null;
	loading: boolean;
} = $props();

const uiMode = $derived(data.child?.uiMode ?? 'preschool');
const t = $derived(getBattleLabels(uiMode));
</script>

<div class="battle-page" data-testid="battle-page">
	<h2 class="page-title">{t.pageTitle}</h2>

	{#if data.battle}
		<BattleScene
			{uiMode}
			enemy={data.battle.enemy}
			playerStats={data.battle.playerStats}
			scaledEnemyMaxHp={data.battle.scaledEnemyMaxHp}
			{battleResult}
			completed={data.battle.completed}
		/>
	{:else}
		<div class="no-battle">
			<p>{t.loadError}</p>
		</div>
	{/if}

	{#if loading}
		<div class="loading-overlay">
			<span class="loading-spinner">⚔️</span>
			<p>{t.loadingText}</p>
		</div>
	{/if}
</div>

<style>
	.battle-page {
		padding: 1rem;
		min-height: 100dvh;
		background: var(--color-surface-base);
	}
	.page-title {
		text-align: center;
		font-size: 1.3rem;
		font-weight: 800;
		margin: 0 0 1rem;
		color: var(--color-text-primary);
	}
	.no-battle {
		text-align: center;
		padding: 2rem;
		color: var(--color-text-secondary);
	}
	.loading-overlay {
		position: fixed;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		background: rgba(0, 0, 0, 0.4);
		z-index: 100;
		color: white;
		font-size: 1.2rem;
		font-weight: 700;
	}
	.loading-spinner {
		font-size: 3rem;
		animation: pulse 1s ease-in-out infinite;
	}
	@keyframes pulse {
		0%, 100% { transform: scale(1); }
		50% { transform: scale(1.2); }
	}
</style>
