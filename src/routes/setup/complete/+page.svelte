<script lang="ts">
import { formatChildName } from '#lib/domain/child-display.ts';
import {
	APP_LABELS,
	OYAKAGI_LABELS,
	PAGE_TITLES,
	SETUP_COMPLETE_LABELS,
} from '#lib/domain/labels.ts';

let { data } = $props();

// 最初の子供の画面URL を算出
const firstChild = $derived(data.children[0]);
const childHomeUrl = $derived(firstChild ? `/${firstChild.uiMode}/home` : '/switch');
</script>

<svelte:head>
	<title>{PAGE_TITLES.setupComplete}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="text-center complete-screen">
	<div class="text-4xl mb-2">⚔️</div>
	<h2 class="text-xl font-bold text-[var(--color-text)] mb-1">{SETUP_COMPLETE_LABELS.title}</h2>
	<p class="text-sm text-[var(--color-text-muted)] mb-4">
		{formatChildName(firstChild?.nickname, 'possessive')}{SETUP_COMPLETE_LABELS.descPart1}<br />{SETUP_COMPLETE_LABELS.descPart2}
	</p>

	<!-- ステータスサマリ -->
	<div class="flex gap-3 justify-center mb-5">
		<div class="flex-1 max-w-[120px] bg-[var(--color-brand-50)] border border-[var(--color-brand-200)] rounded-xl py-3 px-2">
			<div class="text-2xl mb-1">👦</div>
			<div class="text-xl font-extrabold text-[var(--color-brand-800)]">{data.childCount + SETUP_COMPLETE_LABELS.childCountUnit}</div>
			<div class="text-[0.625rem] text-[var(--color-text-muted)]">{SETUP_COMPLETE_LABELS.childCountLabel}</div>
		</div>
		{#if data.importedActivities > 0}
			<div class="flex-1 max-w-[120px] bg-[var(--color-brand-50)] border border-[var(--color-brand-200)] rounded-xl py-3 px-2">
				<div class="text-2xl mb-1">📋</div>
				<div class="text-xl font-extrabold text-[var(--color-brand-800)]">{data.importedActivities}{SETUP_COMPLETE_LABELS.activityCountUnit}</div>
				<div class="text-[0.625rem] text-[var(--color-text-muted)]">{SETUP_COMPLETE_LABELS.activityCountLabel}</div>
			</div>
		{/if}
	</div>

	<!-- 次のミッション -->
	<div class="bg-[var(--gradient-gold)] border border-[var(--color-gold-400)] rounded-xl py-3 px-4 mb-5">
		<p class="text-[0.625rem] font-bold text-[var(--color-gold-700)] uppercase tracking-wide m-0 mb-1">{SETUP_COMPLETE_LABELS.nextMissionLabel}</p>
		<p class="text-sm font-semibold text-[var(--color-gold-700)] m-0">
			{SETUP_COMPLETE_LABELS.nextMissionText}
		</p>
	</div>

	<!-- CTA ボタン -->
	<div class="flex flex-col gap-2 mb-4">
		<a href={childHomeUrl} class="cta-primary">
			{SETUP_COMPLETE_LABELS.ctaPrimary}
		</a>
		<a href="/admin" class="cta-secondary">
			{SETUP_COMPLETE_LABELS.ctaSecondary}
		</a>
	</div>

	<!-- PINヒント (#2992: 初回は新規作成フローのため、旧 5086 既定値注記から作成案内に変更) -->
	<p class="text-[0.6875rem] text-[var(--color-neutral-400)] mt-2">
		{SETUP_COMPLETE_LABELS.pinHintPrefix}{OYAKAGI_LABELS.name}{SETUP_COMPLETE_LABELS.pinHintMiddle}{SETUP_COMPLETE_LABELS.pinHintSuffix}
	</p>
</div>

<style>
	.complete-screen {
		animation: fadeIn 0.3s ease-out;
	}

	@keyframes fadeIn {
		from { opacity: 0; transform: translateY(8px); }
		to { opacity: 1; transform: translateY(0); }
	}

	.cta-primary {
		display: block;
		padding: 14px;
		background: var(--gradient-brand);
		color: white;
		font-weight: 700;
		font-size: 0.9375rem;
		text-decoration: none;
		border-radius: 12px;
		transition: opacity 0.15s;
	}

	.cta-primary:hover {
		opacity: 0.9;
	}

	.cta-secondary {
		display: block;
		padding: 12px;
		background: var(--color-neutral-100);
		color: var(--color-neutral-600);
		font-weight: 600;
		font-size: 0.8125rem;
		text-decoration: none;
		border-radius: 12px;
		transition: background 0.15s;
	}

	.cta-secondary:hover {
		background: var(--color-neutral-200);
	}
</style>
