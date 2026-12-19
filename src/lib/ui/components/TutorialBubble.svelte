<script lang="ts">
import { getChildTutorialLabels, TUTORIAL_LABELS } from '#lib/domain/labels.ts';
import { budoux } from '#lib/ui/actions/budoux.ts';
import {
	endTutorial,
	getChapters,
	getCurrentChapterInfo,
	getProgress,
	nextStep,
	prevStep,
	skipToChapter,
} from '#lib/ui/tutorial/tutorial-store.svelte.ts';
import type { TutorialStep } from '#lib/ui/tutorial/tutorial-types.ts';

interface Props {
	step: TutorialStep;
	/**
	 * spotlight 対象の矩形。#4651: 対象が無い step (概要 step / 対象未発見) は **null**。
	 * その場合バブルは画面中央に置き、overlay 側も cutout / ring を描かない
	 * (中央に偽の spotlight を描いて「対象があるかのように」見せない)。
	 */
	targetRect: DOMRect | null;
	animKey: number;
	/**
	 * 子供画面で表示するときの年齢モード。ボタンの文言を本文と同じ年齢帯 variant にする
	 * (baby / preschool / elementary = ひらがな、junior / senior = 漢字。src/routes/CLAUDE.md §年齢帯 variant)。
	 * 未指定は漢字 (親向け)。
	 */
	childUiMode?: string;
}

let { step, targetRect, animKey, childUiMode }: Props = $props();
let showChapterMenu = $state(false);
let bubbleEl = $state<HTMLDivElement | null>(null);

// {#key animKey} によるDOM再生成を廃止し Web Animations API でアニメーションを再トリガー (#1468)
$effect(() => {
	animKey;
	if (!bubbleEl) return;
	for (const a of bubbleEl.getAnimations()) a.cancel();
	bubbleEl.animate(
		[
			{ opacity: '0', transform: 'translateY(8px) scale(0.95)' },
			{ opacity: '1', transform: 'translateY(0) scale(1)' },
		],
		{ duration: 300, easing: 'ease-out', fill: 'forwards' },
	);
});

const progress = $derived(getProgress());
const chapterInfo = $derived(getCurrentChapterInfo());
const chapters = getChapters();

/**
 * 動的コリジョン回避バブル位置決めアルゴリズム
 *
 * 1. ビューポート上の固定UI要素（ヘッダー・ボトムナビ）の占有領域を検出
 * 2. ターゲット要素の上下左右の利用可能スペースを計算
 * 3. step.position がヒントとして使える場合はそれを優先し、
 *    スペース不足時は最もスペースの大きい方向にフリップ
 * 4. ビューポート境界 + 固定要素を避けてクランプ
 */
const bubbleStyle = $derived.by(() => {
	const spotlightRingPad = 12; // スポットライトリングの外側拡張（8px mask + 2px border + 2px glow）
	const gap = 16 + spotlightRingPad; // ベースgap + リング分 = 28px（リング端から16pxの余白）
	const bubbleWidth = 320;
	const bubbleEstHeight = 280; // バブルの推定高さ（チャプターヘッダー+コンテンツ+プログレス+ナビ）
	const edgePad = 12;

	// --- 固定要素の占有領域を動的に検出 ---
	const stickyHeader = document.querySelector('.admin-header, [class*="sticky"][class*="top-"]');
	// #4651 (b): 下端セーフゾーンは admin の mobile nav だけでなく子供画面の BottomNav も見る
	// (子供画面ではバブルが固定ナビに被っていた)。
	const bottomNav = document.querySelector(
		'[data-tutorial="nav-primary"], [data-testid="bottom-nav"]',
	);

	const headerRect = stickyHeader?.getBoundingClientRect();
	const navRect = bottomNav?.getBoundingClientRect();
	const headerH =
		headerRect && headerRect.width > 0 && headerRect.height > 0 ? headerRect.bottom : 0;
	const navTop =
		navRect && navRect.width > 0 && navRect.height > 0 ? navRect.top : window.innerHeight;

	// セーフゾーン: ヘッダー下端 ～ ボトムナビ上端
	const safeTop = Math.max(headerH + edgePad, edgePad);
	const safeBottom = Math.min(navTop - edgePad, window.innerHeight - edgePad);

	// #4651: 対象が無い step は画面中央 (セーフゾーン内) に置く
	if (!targetRect) {
		const centerTop = Math.max(
			safeTop,
			Math.min((window.innerHeight - bubbleEstHeight) / 2, safeBottom - bubbleEstHeight),
		);
		const centerLeft = Math.max(
			edgePad,
			Math.min((window.innerWidth - bubbleWidth) / 2, window.innerWidth - bubbleWidth - edgePad),
		);
		return {
			top: `${Math.round(centerTop)}px`,
			left: `${Math.round(centerLeft)}px`,
			width: `${bubbleWidth}px`,
			placement: 'bottom' as const,
		};
	}

	// --- 各方向の利用可能スペースを計算 ---
	const spaceAbove = targetRect.top - safeTop;
	const spaceBelow = safeBottom - targetRect.bottom;
	const spaceLeft = targetRect.left - edgePad;
	const spaceRight = window.innerWidth - targetRect.right - edgePad;

	// --- 方向決定: ヒント優先 → スペース不足時フリップ ---
	type Placement = 'top' | 'bottom' | 'left' | 'right';
	const hint: Placement = step.position === 'auto' ? 'bottom' : step.position;

	function canFit(dir: Placement): boolean {
		if (dir === 'bottom') return spaceBelow >= bubbleEstHeight + gap;
		if (dir === 'top') return spaceAbove >= bubbleEstHeight + gap;
		if (dir === 'left') return spaceLeft >= bubbleWidth + gap;
		return spaceRight >= bubbleWidth + gap;
	}

	let placement: Placement = hint;
	if (!canFit(hint)) {
		// ヒント方向に収まらない場合、対向方向を試す
		const opposite: Record<Placement, Placement> = {
			top: 'bottom',
			bottom: 'top',
			left: 'right',
			right: 'left',
		};
		if (canFit(opposite[hint])) {
			placement = opposite[hint];
		} else {
			// 対向もダメなら最もスペースが大きい方向を選択
			const spaces: [Placement, number][] = [
				['bottom', spaceBelow],
				['top', spaceAbove],
				['right', spaceRight],
				['left', spaceLeft],
			];
			spaces.sort((a, b) => b[1] - a[1]);
			placement = spaces[0]?.[0] ?? 'bottom';
		}
	}

	// --- 位置計算 ---
	let top = 0;
	let left = 0;

	if (placement === 'bottom') {
		top = targetRect.bottom + gap;
		left = targetRect.left + targetRect.width / 2 - bubbleWidth / 2;
	} else if (placement === 'top') {
		top = targetRect.top - gap - bubbleEstHeight;
		left = targetRect.left + targetRect.width / 2 - bubbleWidth / 2;
	} else if (placement === 'left') {
		top = targetRect.top + targetRect.height / 2 - bubbleEstHeight / 2;
		left = targetRect.left - bubbleWidth - gap;
	} else {
		top = targetRect.top + targetRect.height / 2 - bubbleEstHeight / 2;
		left = targetRect.right + gap;
	}

	// --- セーフゾーンにクランプ ---
	left = Math.max(edgePad, Math.min(left, window.innerWidth - bubbleWidth - edgePad));
	top = Math.max(safeTop, Math.min(top, safeBottom - bubbleEstHeight));

	return {
		top: `${top}px`,
		left: `${left}px`,
		width: `${bubbleWidth}px`,
		placement,
	};
});

const isFirst = $derived(progress.current === 1);
const isLast = $derived(progress.current === progress.total);
// 1 step だけのガイドでは「おわり」と「おしまい！」が並ぶ (どちらも閉じる) ので、閉じるボタンは 1 つにする
const isSingleStep = $derived(progress.total <= 1);

const L = $derived(childUiMode ? getChildTutorialLabels(childUiMode).dialog : TUTORIAL_LABELS);
const labelNext = $derived(isLast ? L.bubbleDone : L.bubbleNext);

function handleEnd() {
	endTutorial();
}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={bubbleEl}
	class="tutorial-bubble"
	data-step-id={step.id}
	data-has-target={step.selector ? 'true' : 'false'}
	style:top={bubbleStyle.top}
	style:left={bubbleStyle.left}
	style:width={bubbleStyle.width}
	class:bubble-top={bubbleStyle.placement === 'top'}
>
	<!-- Chapter header -->
	<div class="tutorial-chapter-header">
		<button
			class="tutorial-chapter-btn"
			onclick={() => (showChapterMenu = !showChapterMenu)}
		>
			{chapterInfo?.icon ?? '📖'}
			<span>{chapterInfo?.title ?? ''}</span>
			<span class="tutorial-chapter-arrow">{showChapterMenu ? '▲' : '▼'}</span>
		</button>
	</div>

	{#if showChapterMenu}
		<div class="tutorial-chapter-menu">
			{#each chapters as ch}
				<button
					class="tutorial-chapter-menu-item"
					class:active={ch.id === chapterInfo?.id}
					onclick={() => {
						showChapterMenu = false;
						skipToChapter(ch.id);
					}}
				>
					<span>{ch.icon}</span>
					<span>{ch.title}</span>
				</button>
			{/each}
		</div>
	{/if}

	<!-- Content -->
	<div class="tutorial-content">
		<h3 class="tutorial-title" use:budoux>{step.title}</h3>
		<p class="tutorial-description" use:budoux>{step.description}</p>
	</div>

	<!-- Progress -->
	<div class="tutorial-progress">
		<span class="tutorial-progress-text">{progress.current} / {progress.total}</span>
		<div class="tutorial-progress-bar">
			<div
				class="tutorial-progress-fill"
				style:width="{(progress.current / progress.total) * 100}%"
			></div>
		</div>
	</div>

	<!-- Navigation -->
	<div class="tutorial-nav" class:single={isSingleStep}>
		{#if !isSingleStep}
			<button
				class="tutorial-nav-btn tutorial-nav-end"
				onclick={handleEnd}
			>
				{L.bubbleEnd}
			</button>
		{/if}
		<div class="tutorial-nav-right">
			{#if !isFirst}
				<button
					class="tutorial-nav-btn tutorial-nav-prev"
					onclick={() => prevStep()}
				>
					{L.bubblePrev}
				</button>
			{/if}
			<button
				class="tutorial-nav-btn tutorial-nav-next"
				onclick={() => nextStep()}
			>
				{labelNext}
			</button>
		</div>
	</div>
</div>

<style>
	.tutorial-bubble {
		position: fixed;
		/* #2106: DESIGN section 10 z-index token migration (replaces hardcoded z-index: 110).
		   Bubble sits +10 above TutorialOverlay (--z-tutorial=100) via calc(). */
		z-index: calc(var(--z-tutorial) + 10);
		background: white;
		border-radius: 16px;
		box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2), 0 0 0 1px rgba(0, 0, 0, 0.05);
		padding: 0;
		overflow: hidden;
		pointer-events: auto;
	}

	@keyframes bubble-appear {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.95);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.tutorial-chapter-header {
		background: linear-gradient(135deg, #3b82f6, #2563eb);
		padding: 8px 12px;
	}

	.tutorial-chapter-btn {
		display: flex;
		align-items: center;
		gap: 6px;
		color: white;
		font-size: 0.8rem;
		font-weight: 600;
		background: none;
		border: none;
		cursor: pointer;
		padding: 2px 4px;
		border-radius: 4px;
		width: 100%;
	}

	.tutorial-chapter-btn:hover {
		background: rgba(255, 255, 255, 0.15);
	}

	.tutorial-chapter-arrow {
		margin-left: auto;
		font-size: 0.65rem;
	}

	.tutorial-chapter-menu {
		background: #f8fafc;
		border-bottom: 1px solid #e2e8f0;
		padding: 4px;
	}

	.tutorial-chapter-menu-item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 8px 12px;
		font-size: 0.8rem;
		border: none;
		background: none;
		border-radius: 8px;
		cursor: pointer;
		color: #475569;
	}

	.tutorial-chapter-menu-item:hover {
		background: #e2e8f0;
	}

	.tutorial-chapter-menu-item.active {
		background: #dbeafe;
		color: #1d4ed8;
		font-weight: 600;
	}

	.tutorial-content {
		padding: 16px 16px 8px;
	}

	.tutorial-title {
		font-size: 1rem;
		font-weight: 700;
		color: #1e293b;
		margin: 0 0 6px;
	}

	.tutorial-description {
		font-size: 0.85rem;
		color: #475569;
		line-height: 1.5;
		margin: 0;
		/* #4651 (c): keep the newline paragraph breaks of step.description visible
		   (they used to collapse into a single line). */
		white-space: pre-line;
	}

	.tutorial-progress {
		padding: 8px 16px;
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.tutorial-progress-text {
		font-size: 0.7rem;
		color: #94a3b8;
		white-space: nowrap;
		min-width: 36px;
	}

	.tutorial-progress-bar {
		flex: 1;
		height: 4px;
		background: #e2e8f0;
		border-radius: 2px;
		overflow: hidden;
	}

	.tutorial-progress-fill {
		height: 100%;
		background: linear-gradient(90deg, #3b82f6, #8b5cf6);
		border-radius: 2px;
		transition: width 0.3s ease;
	}

	.tutorial-nav {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 12px 12px;
		gap: 8px;
	}

	.tutorial-nav.single {
		justify-content: flex-end;
	}

	.tutorial-nav-right {
		display: flex;
		gap: 6px;
	}

	.tutorial-nav-btn {
		padding: 6px 14px;
		border-radius: 8px;
		font-size: 0.8rem;
		font-weight: 600;
		border: none;
		cursor: pointer;
		transition: all 0.15s;
	}

	.tutorial-nav-end {
		background: #f1f5f9;
		color: #64748b;
	}

	.tutorial-nav-end:hover {
		background: #e2e8f0;
	}

	.tutorial-nav-prev {
		background: #f1f5f9;
		color: #475569;
	}

	.tutorial-nav-prev:hover {
		background: #e2e8f0;
	}

	.tutorial-nav-next {
		background: linear-gradient(135deg, #3b82f6, #2563eb);
		color: white;
	}

	.tutorial-nav-next:hover {
		background: linear-gradient(135deg, #2563eb, #1d4ed8);
	}

	.tutorial-nav-next:active {
		transform: scale(0.97);
	}

	/* Age-tier font size adjustments (G3) */
	:global([data-age-tier="baby"]) .tutorial-title,
	:global([data-age-tier="preschool"]) .tutorial-title {
		font-size: 1.25rem;
	}

	:global([data-age-tier="baby"]) .tutorial-description,
	:global([data-age-tier="preschool"]) .tutorial-description {
		font-size: 1.05rem;
	}

	:global([data-age-tier="elementary"]) .tutorial-title {
		font-size: 1.125rem;
	}

	:global([data-age-tier="elementary"]) .tutorial-description {
		font-size: 0.95rem;
	}
</style>
