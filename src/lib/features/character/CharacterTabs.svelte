<script lang="ts">
import {
	getChildStatusIcon,
	ICON_ACHIEVEMENTS,
	ICON_BATTLE,
	ICON_HISTORY,
} from '#lib/domain/icons.ts';
// #4715: 年齢モード別ラベルの SSOT は icons.ts から labels.ts へ移設済 (旧 getModeLabels)。
import { FEATURES_LABELS, getChildNavModeLabels } from '#lib/domain/labels.ts';
import { page } from '$app/state';

interface Props {
	uiMode: string;
}

let { uiMode }: Props = $props();

const labels = $derived(getChildNavModeLabels(uiMode));

interface TabDef {
	label: string;
	icon: string;
	path: string;
}

const TAB_LABELS = FEATURES_LABELS.character;

const tabsByMode: Record<string, TabDef[]> = {
	// つよさ / ステータスのアイコンは子供の ❓ の章見出しと同じ getChildStatusIcon から引く
	baby: [
		{ label: TAB_LABELS.tabStatusYoung, icon: getChildStatusIcon('baby'), path: 'status' },
		// #2175: rename achievements → challenges (route + tab path 整合)
		{ label: TAB_LABELS.tabChallenge, icon: ICON_ACHIEVEMENTS, path: 'challenges' },
	],
	preschool: [
		{ label: TAB_LABELS.tabStatusYoung, icon: getChildStatusIcon('preschool'), path: 'status' },
		// #2175: rename achievements → challenges (route + tab path 整合)
		{ label: TAB_LABELS.tabChallenge, icon: ICON_ACHIEVEMENTS, path: 'challenges' },
		{ label: TAB_LABELS.tabHistoryYoung, icon: ICON_HISTORY, path: 'history' },
	],
	// #4681: elementary 以上にバトル入口 (BottomNav つよさ → バトル = 2 タップ)。
	// baby / preschool はバトル非提供 (route 側 404) のため tab を出さない。
	elementary: [
		{ label: TAB_LABELS.tabStatusYoung, icon: getChildStatusIcon('elementary'), path: 'status' },
		// #2175: rename achievements → challenges (route + tab path 整合)
		{ label: TAB_LABELS.tabChallenge, icon: ICON_ACHIEVEMENTS, path: 'challenges' },
		{ label: TAB_LABELS.tabBattle, icon: ICON_BATTLE, path: 'battle' },
		{ label: TAB_LABELS.tabHistoryOlder, icon: ICON_HISTORY, path: 'history' },
	],
	junior: [
		{ label: TAB_LABELS.tabStatusOlder, icon: getChildStatusIcon('junior'), path: 'status' },
		// #2175: rename achievements → challenges (route + tab path 整合)
		{ label: TAB_LABELS.tabChallenge, icon: ICON_ACHIEVEMENTS, path: 'challenges' },
		{ label: TAB_LABELS.tabBattle, icon: ICON_BATTLE, path: 'battle' },
		{ label: TAB_LABELS.tabHistoryOlder, icon: ICON_HISTORY, path: 'history' },
	],
	senior: [
		{ label: TAB_LABELS.tabStatusOlder, icon: getChildStatusIcon('senior'), path: 'status' },
		// #2175: rename achievements → challenges (route + tab path 整合)
		{ label: TAB_LABELS.tabChallenge, icon: ICON_ACHIEVEMENTS, path: 'challenges' },
		{ label: TAB_LABELS.tabBattle, icon: ICON_BATTLE, path: 'battle' },
		{ label: TAB_LABELS.tabHistoryOlder, icon: ICON_HISTORY, path: 'history' },
	],
};

const tabs = $derived(tabsByMode[uiMode] ?? tabsByMode.preschool);
</script>

<nav
	class="character-tabs"
	data-testid="character-tabs"
>
	{#each tabs as tab (tab.path)}
		{@const active = page.url.pathname.endsWith(`/${tab.path}`)}
		<a
			href="/{uiMode}/{tab.path}"
			data-sveltekit-reset="false"
			class="character-tab"
			class:active
			aria-current={active ? 'page' : undefined}
			data-testid="character-tab-{tab.path}"
		>
			<span class="character-tab__icon">{tab.icon}</span>
			<span class="character-tab__label">{tab.label}</span>
		</a>
	{/each}
</nav>

<style>
	.character-tabs {
		display: flex;
		gap: 4px;
		background: var(--theme-nav);
		border-radius: var(--radius-md);
		padding: 4px;
		margin: 0 var(--sp-md) var(--sp-md);
	}

	.character-tab {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 8px 4px;
		border-radius: var(--radius-sm);
		text-decoration: none;
		color: var(--color-text-muted);
		transition: all 0.15s ease;
		min-height: 56px;
		justify-content: center;
	}

	.character-tab.active {
		background: white;
		color: var(--theme-primary);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
	}

	.character-tab__icon {
		font-size: 1.25rem;
		line-height: 1;
	}

	.character-tab__label {
		font-size: 0.6875rem;
		font-weight: 700;
		line-height: 1.2;
		text-align: center;
		white-space: nowrap;
	}

	/* baby/preschool: enlarge icons */
	:global([data-age-tier="baby"]) .character-tab__icon,
	:global([data-age-tier="preschool"]) .character-tab__icon {
		font-size: 1.5rem;
	}

	:global([data-age-tier="baby"]) .character-tab,
	:global([data-age-tier="preschool"]) .character-tab {
		min-height: 60px;
		padding: 10px 4px;
	}
</style>
