<script lang="ts">
import { CARD_SIZE_CSS, type CardSize } from '#lib/domain/display-config.ts';
import type { ActivityId, CategoryId } from '#lib/domain/ids.ts';
import { UI_COMPONENTS_LABELS } from '#lib/domain/labels.ts';
import { getCategoryById } from '#lib/domain/validation/activity.ts';
import { normalizeUiMode } from '#lib/domain/validation/age-tier-types.ts';
import { showToast } from '#lib/ui/primitives/Toast.svelte';
import CompoundIcon from './CompoundIcon.svelte';

const ICON_SIZE_MAP: Record<CardSize, 'md' | 'lg' | 'xl'> = {
	small: 'md',
	medium: 'lg',
	large: 'xl',
};

interface Props {
	activityId?: ActivityId;
	icon: string;
	name: string;
	categoryId: CategoryId;
	cardSize?: CardSize;
	completed?: boolean;
	count?: number;
	streakDays?: number;
	isMission?: boolean;
	isPinned?: boolean;
	frozen?: boolean;
	triggerHint?: string | null;
	isMainQuest?: boolean;
	eventBadge?: string | null;
	/**
	 * #2146: priority='must' (今日のおやくそく) のカード演出統合フラグ。
	 * true のとき gold border + 左上「⭐ おやくそく」ribbon badge を表示する。
	 * 旧 MustProgressBar 専用セクションの代替（ADR-0012 anti-engagement 準拠で
	 * 完了時の追加アニメーションは行わず、既存 completed 演出のみ）。
	 */
	isMust?: boolean;
	/** #4690 F6: 年齢モード。must ribbon の表記（ひらがな / 漢字）を決める。 */
	uiMode?: string;
	onclick?: () => void;
	onlongpress?: () => void;
}

let {
	activityId,
	icon,
	name,
	categoryId,
	cardSize = 'medium',
	completed = false,
	count = 0,
	streakDays = 0,
	isMission = false,
	isPinned = false,
	frozen = false,
	triggerHint,
	isMainQuest = false,
	eventBadge = null,
	isMust = false,
	uiMode = 'preschool',
	onclick,
	onlongpress,
}: Props = $props();

// #4690 F6: 13-18 歳の画面はひらがな固定にしない (docs/DESIGN.md §8)。
const mustBadgeText = $derived(
	normalizeUiMode(uiMode) === 'junior' || normalizeUiMode(uiMode) === 'senior'
		? UI_COMPONENTS_LABELS.activityCardMustBadgeKanji
		: UI_COMPONENTS_LABELS.activityCardMustBadge,
);

const iconSize = $derived(ICON_SIZE_MAP[cardSize]);
const textSize = $derived(CARD_SIZE_CSS[cardSize].textSize);

const showMission = $derived(isMission && !completed);
const showMainQuest = $derived(isMainQuest && !completed);
// #2146: must badge は完了済みでも表示せず ribbon を撤去する（達成後は
// 通常カードと同じ完了演出のみ。anti-engagement 準拠で連続演出禁止）
const showMust = $derived(isMust && !completed);

const borderColor = $derived(getCategoryById(categoryId)?.color ?? 'var(--theme-primary)');

// Long press detection
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let longPressTriggered = false;

function handlePointerDown() {
	longPressTriggered = false;
	pressTimer = setTimeout(() => {
		longPressTriggered = true;
		onlongpress?.();
	}, 500);
}

function handlePointerUp() {
	if (pressTimer) {
		clearTimeout(pressTimer);
		pressTimer = null;
	}
}

function handleClick(e: Event) {
	if (longPressTriggered) {
		e.preventDefault();
		e.stopPropagation();
		longPressTriggered = false;
		return;
	}
	if (frozen) {
		showToast(UI_COMPONENTS_LABELS.activityCardFrozenToast, undefined, 'info');
		return;
	}
	onclick?.();
}
</script>

<button
	class="tap-target relative flex flex-col items-center justify-center gap-0.5
		w-full aspect-[4/5] min-h-[60px] rounded-[var(--radius-md)] shadow-sm
		border-2 transition-all
		{completed ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-300/50' : 'bg-white hover:shadow-md'}
		{frozen ? 'card-frozen' : ''}"
	class:card-mission={showMission}
	class:card-main-quest={showMainQuest}
	class:card-must={showMust}
	style:border-color={completed ? undefined : (showMainQuest ? 'var(--color-gold-500, #d97706)' : showMission ? 'gold' : (showMust ? 'var(--color-gold-400, #f59e0b)' : (frozen ? 'var(--color-neutral-300)' : borderColor)))}
	disabled={completed}
	data-testid={activityId != null ? `activity-card-${activityId}` : undefined}
	data-must={showMust ? '1' : undefined}
	aria-label="{name}{completed ? UI_COMPONENTS_LABELS.activityCardCompleted : ''}{showMainQuest ? UI_COMPONENTS_LABELS.activityCardMainQuest : ''}{showMission ? UI_COMPONENTS_LABELS.activityCardMission : ''}{showMust ? UI_COMPONENTS_LABELS.activityCardMust : ''}{isPinned ? UI_COMPONENTS_LABELS.activityCardPinned : ''}{frozen ? UI_COMPONENTS_LABELS.activityCardFrozen : ''}"
	onclick={handleClick}
	onpointerdown={handlePointerDown}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerUp}
	oncontextmenu={(e) => { e.preventDefault(); onlongpress?.(); }}
>
	{#if isPinned}
		<div class="absolute -top-1.5 -right-1.5 z-10" aria-hidden="true">
			<span class="text-xs">📌</span>
		</div>
	{/if}

	{#if showMust}
		<span class="must-ribbon" aria-hidden="true" data-testid={activityId != null ? `must-ribbon-${activityId}` : undefined}>{mustBadgeText}</span>
	{/if}

	{#if showMission}
		<div class="card-mission__sparkle" aria-hidden="true"></div>
	{/if}

	{#if completed}
		<div class="absolute inset-0 flex items-center justify-center z-10" aria-hidden="true">
			<span class="text-3xl opacity-80 animate-bounce-in">💮</span>
		</div>
	{:else if count > 0}
		<div class="absolute -top-1 -right-1 z-10 flex items-center justify-center w-5 h-5 rounded-full bg-blue-500 text-white text-[10px] font-bold shadow-sm" aria-label={UI_COMPONENTS_LABELS.activityCardCountAriaLabel(count)}>
			{count}
		</div>
	{/if}

	{#if showMainQuest}
		<span class="main-quest-badge" aria-hidden="true">{UI_COMPONENTS_LABELS.activityCardMainQuestBadge}</span>
	{/if}

	{#if eventBadge && !completed}
		<div class="event-badge" aria-hidden="true">
			<span class="event-badge__icon">{eventBadge}</span>
		</div>
	{/if}

	<CompoundIcon {icon} size={iconSize} faded={completed} />
	<span class="font-bold leading-tight text-center line-clamp-2 {completed ? 'opacity-40' : ''}" style:font-size={textSize}>{name}</span>
	{#if triggerHint && !completed}
		<span
			class="text-[9px] font-bold text-[var(--color-text-warning-strong)] leading-tight text-center line-clamp-1 px-0.5"
		>{triggerHint}</span>
	{/if}

	{#if frozen}
		<div class="absolute top-1 right-1 z-10" aria-hidden="true">
			<span class="text-sm">⭐</span>
		</div>
	{/if}

	{#if streakDays >= 2}
		<div class="absolute -bottom-1 left-1/2 -translate-x-1/2 flex" aria-label={UI_COMPONENTS_LABELS.activityCardStreakAriaLabel(streakDays)}>
			{#each Array(Math.min(streakDays, 5)) as _, i}
				<span class="text-xs animate-flame" aria-hidden="true">🔥</span>
			{/each}
		</div>
	{/if}
</button>

<style>
	/* Holographic rainbow border (#0170) */
	.card-mission {
		position: relative;
		border-color: transparent !important;
		background-clip: padding-box;
		animation: breathing-glow 2s ease-in-out infinite;
	}

	.card-mission::before {
		content: '';
		position: absolute;
		inset: -2px;
		border-radius: inherit;
		background: linear-gradient(
			135deg,
			#ff6b6b, #ffd93d, #6bcb77, #4d96ff, #ff6b6b
		);
		background-size: 300% 300%;
		animation: holo-border 3s linear infinite;
		z-index: -1;
	}

	/* Shine sweep on tap (#0170) */
	.card-mission::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		background: linear-gradient(105deg, transparent 40%, rgba(255,255,255,0.6) 50%, transparent 60%);
		opacity: 0;
		pointer-events: none;
		z-index: 5;
	}

	.card-mission:active::after {
		opacity: 1;
		animation: card-shine 0.3s ease-out forwards;
	}

	/* Sparkle particles (#0170) */
	.card-mission__sparkle {
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: visible;
		z-index: 10;
	}

	.card-mission__sparkle::before,
	.card-mission__sparkle::after {
		content: '✦';
		position: absolute;
		font-size: 0.6rem;
		color: gold;
		animation: sparkle-float 2s ease-in-out infinite;
	}
	.card-mission__sparkle::before { top: -4px; left: -4px; animation-delay: 0s; }
	.card-mission__sparkle::after  { top: -4px; right: -4px; animation-delay: 0.5s; }

	/* Event badge */
	.event-badge {
		position: absolute;
		bottom: -2px;
		right: -2px;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 18px;
		height: 18px;
		border-radius: var(--radius-full, 9999px);
		background: var(--color-surface-warm, #fef3c7);
		border: 1.5px solid var(--color-border-warm, rgba(251, 191, 36, 0.4));
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
	}

	.event-badge__icon {
		font-size: 0.6rem;
		line-height: 1;
	}

	/* Frozen card (#0266) */
	:global(.card-frozen) {
		opacity: 0.5;
		filter: grayscale(0.3);
	}

	/* Main Quest styling */
	.card-main-quest {
		box-shadow: 0 0 12px rgba(217, 119, 6, 0.4);
		background: linear-gradient(135deg, #fffbeb, #fef3c7) !important;
	}
	.main-quest-badge {
		position: absolute;
		top: -0.375rem;
		right: -0.375rem;
		z-index: 10;
		padding: 0.125rem 0.375rem;
		border-radius: 9999px;
		background: linear-gradient(135deg, #f59e0b, #d97706);
		color: white;
		font-size: 0.625rem;
		font-weight: 700;
		line-height: 1;
		white-space: nowrap;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
	}

	/* #2146: priority='must' card decoration (replaces removed MustProgressBar bar).
	   border + top-left ribbon, no animation per ADR-0012 anti-engagement.
	   main-quest precedes (box-shadow/gradient wins) when both flags are set. */
	.card-must:not(.card-main-quest):not(.card-mission) {
		box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.35), 0 1px 3px rgba(0, 0, 0, 0.06);
		background: linear-gradient(135deg, #fffdf5, #fef9e7) !important;
	}
	.must-ribbon {
		position: absolute;
		top: -0.375rem;
		left: -0.375rem;
		z-index: 10;
		padding: 0.125rem 0.375rem;
		border-radius: 9999px;
		background: linear-gradient(135deg, #fbbf24, #f59e0b);
		color: white;
		font-size: 0.625rem;
		font-weight: 700;
		line-height: 1;
		white-space: nowrap;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
	}
</style>
