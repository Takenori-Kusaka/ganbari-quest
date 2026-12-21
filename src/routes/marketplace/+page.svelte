<script lang="ts">
import {
	APP_LABELS,
	formatAgeRange,
	formatCount,
	MARKETPLACE_FILTER_LABELS,
	MARKETPLACE_LABELS,
	type MarketplaceSortKey,
} from '#lib/domain/labels.ts';
import type { MarketplaceGender } from '#lib/domain/marketplace-item.ts';
import { MARKETPLACE_TYPE_ICONS, MARKETPLACE_TYPE_LABELS } from '#lib/domain/marketplace-item.ts';
import {
	MARKETPLACE_BROWSE_TYPE_CODES,
	type MarketplaceBrowseTypeCode,
} from '#lib/marketplace/types.ts';
import Logo from '#lib/ui/components/Logo.svelte';
import Badge from '#lib/ui/primitives/Badge.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import Dialog from '#lib/ui/primitives/Dialog.svelte';
import Select from '#lib/ui/primitives/Select.svelte';

let { data } = $props();

// #2896: marketplace は活動 / ごほうび / チェックリストの 3 type に絞る (陳列 SSOT)。
// rule-preset / challenge-set は陳列対象外 (型 / 直リンク / admin の ?import= は残置)。
// counts は陳列対象 3 type のみの Record のため、index key 型も Browse 型に揃える。
const typeKeys: MarketplaceBrowseTypeCode[] = [...MARKETPLACE_BROWSE_TYPE_CODES];

const activeType = $derived(data.filters.type);
const activeAge = $derived(data.filters.age);
const activeTag = $derived(data.filters.tag);
const activeGender = $derived<MarketplaceGender | null>(data.filters.gender);
const activeSort = $derived<MarketplaceSortKey>(data.filters.sort);

const hasAnyFilter = $derived(
	Boolean(activeType || activeAge || activeTag || activeGender || activeSort !== 'popularity'),
);

let mobileFilterOpen = $state(false);

function filterUrl(overrides: Partial<Record<string, string | null>>): string {
	const params: Record<string, string | null> = {
		type: activeType,
		age: activeAge,
		tag: activeTag,
		gender: activeGender,
		sort: activeSort === 'popularity' ? null : activeSort,
		...overrides,
	};
	const sp = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) {
		if (v) sp.set(k, v);
	}
	const qs = sp.toString();
	return qs ? `/marketplace?${qs}` : '/marketplace';
}

// #1171: Select primitive 用の並び替えオプション
const sortSelectItems = Object.entries(MARKETPLACE_FILTER_LABELS.sortOptions).map(
	([value, label]) => ({ value, label }),
);
// svelte-ignore state_referenced_locally
let sortSelectValue = $state([activeSort]);
$effect(() => {
	sortSelectValue = [activeSort];
});
function onSortChange(details: { value: string[] }) {
	const next = details.value[0] as MarketplaceSortKey;
	if (next && next !== activeSort) {
		window.location.href = filterUrl({
			sort: next === 'popularity' ? null : next,
		});
	}
}

const genderKeys: MarketplaceGender[] = ['boy', 'girl', 'neutral'];

// Round 18 Cluster I (#11/#15/#19): tag chip 50+ 件並列が認知負荷過多のため、
// 人気 8 件 default + expansion (DESIGN.md §10 Hick's Law / ADR-0012 Anti-engagement)
// data.tags は getAllTags() で popularity 順 (frequency desc) に sort 済
const DEFAULT_TAG_LIMIT = 8;
let tagsExpandedDesktop = $state(false);
let tagsExpandedMobile = $state(false);
const totalTags = $derived(data.tags.length);
const hasMoreTags = $derived(totalTags > DEFAULT_TAG_LIMIT);
const hiddenTagsCount = $derived(Math.max(0, totalTags - DEFAULT_TAG_LIMIT));
</script>

<svelte:head>
	<title>{MARKETPLACE_LABELS.pageTitle}{APP_LABELS.pageTitleSuffix}</title>
	<meta name="description" content={MARKETPLACE_LABELS.metaDescription} />
</svelte:head>

{#snippet filterPanel(variant: 'desktop' | 'mobile')}
	<div class="flex flex-col gap-4" data-testid="filter-panel-{variant}">
		<!-- Age -->
		<div>
			<h3 class="text-xs font-bold text-[var(--color-text-primary)] mb-2">
				{MARKETPLACE_FILTER_LABELS.age}
			</h3>
			<div class="flex flex-wrap gap-1">
				{#each data.ageBands as band (band.id)}
					<a
						href={filterUrl({ age: activeAge === band.id ? null : band.id })}
						data-testid="filter-age-{band.id}"
						class="px-3 py-1 rounded-full text-xs font-medium transition-all {activeAge === band.id
							? 'bg-[var(--color-action-primary-strong)] text-white shadow'
							: 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-secondary)]'}"
					>
						{band.label}
					</a>
				{/each}
			</div>
		</div>

		<!-- Gender -->
		<div>
			<h3 class="text-xs font-bold text-[var(--color-text-primary)] mb-2">
				{MARKETPLACE_FILTER_LABELS.gender}
			</h3>
			<div class="flex flex-wrap gap-1">
				<a
					href={filterUrl({ gender: null })}
					data-testid="filter-gender-all"
					class="px-3 py-1 rounded-full text-xs font-medium transition-all {activeGender === null
						? 'bg-[var(--color-action-primary-strong)] text-white shadow'
						: 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-secondary)]'}"
				>
					{MARKETPLACE_FILTER_LABELS.genderOptions.all}
				</a>
				{#each genderKeys as g (g)}
					<a
						href={filterUrl({ gender: activeGender === g ? null : g })}
						data-testid="filter-gender-{g}"
						class="px-3 py-1 rounded-full text-xs font-medium transition-all {activeGender === g
							? 'bg-[var(--color-action-primary-strong)] text-white shadow'
							: 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-secondary)]'}"
					>
						{MARKETPLACE_FILTER_LABELS.genderOptions[g]}
					</a>
				{/each}
			</div>
		</div>

		<!-- Tag cloud (Round 18 Cluster I: default 人気 8 件 + expansion) -->
		{#if data.tags.length > 0}
			{@const expanded = variant === 'desktop' ? tagsExpandedDesktop : tagsExpandedMobile}
			{@const visibleTags = expanded ? data.tags : data.tags.slice(0, DEFAULT_TAG_LIMIT)}
			<div>
				<h3 class="text-xs font-bold text-[var(--color-text-primary)] mb-2">
					{MARKETPLACE_FILTER_LABELS.tag}
				</h3>
				<div class="flex flex-wrap gap-1">
					{#each visibleTags as tag (tag)}
						<a
							href={filterUrl({ tag: activeTag === tag ? null : tag })}
							data-testid="filter-tag-{tag}"
							class="px-2.5 py-1.5 rounded-full text-xs font-medium transition-all {activeTag === tag
								? 'bg-[var(--color-action-primary-strong)] text-white'
								: 'bg-[var(--color-surface-muted)] text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]'}"
						>
							{tag}
						</a>
					{/each}
				</div>
				{#if hasMoreTags}
					<button
						type="button"
						data-testid="filter-tag-toggle-{variant}"
						onclick={() => {
							if (variant === 'desktop') tagsExpandedDesktop = !tagsExpandedDesktop;
							else tagsExpandedMobile = !tagsExpandedMobile;
						}}
						class="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--color-action-primary)] hover:underline"
						aria-expanded={expanded}
					>
						{expanded
							? MARKETPLACE_FILTER_LABELS.collapseTags
							: MARKETPLACE_FILTER_LABELS.expandTags(hiddenTagsCount)}
					</button>
				{/if}
			</div>
		{/if}

		<!-- Reset -->
		{#if hasAnyFilter}
			<div>
				<a
					href="/marketplace"
					data-testid="filter-reset"
					class="inline-flex items-center gap-1 text-sm text-[var(--color-action-primary)] hover:underline"
				>
					✕ {MARKETPLACE_FILTER_LABELS.reset}
				</a>
			</div>
		{/if}
	</div>
{/snippet}

<div class="min-h-dvh bg-[var(--color-surface-base)]">
	<div class="max-w-5xl mx-auto px-4 py-8">
		<!-- #2900: 認証済みの親向け header 戻り導線 (browse-first journey の dead-end 解消)。
			未認証 (公開閲覧) では非表示にして marketplace の公開ページ性を維持。 -->
		{#if data.isAuthenticated}
			<div class="mb-4">
				<a
					href="/admin"
					data-testid="marketplace-back-to-admin"
					class="inline-flex items-center gap-1 text-sm font-medium text-[var(--color-action-primary)] hover:underline"
				>
					{MARKETPLACE_LABELS.backToAdmin}
				</a>
			</div>
		{/if}

		<!-- Header -->
		<div class="text-center mb-8">
			<div class="flex justify-center mb-3">
				<Logo variant="compact" size={160} />
			</div>
			<h1 class="text-2xl font-bold text-[var(--color-text-primary)] mb-2">
				{MARKETPLACE_LABELS.pageTitle}
			</h1>
			<p class="text-sm text-[var(--color-text-secondary)]">
				{MARKETPLACE_LABELS.pageDescription}
			</p>
		</div>

		<!-- Type counts summary (#2896: 3 type / mobile 3 列・desktop 3 列) -->
		<!-- #3263 (EPIC #3260 F2) / #4677: ページガイド marketplace-browse step のスポットライト対象 -->
		<div class="grid grid-cols-3 gap-2 mb-6" data-tutorial="marketplace-type-filter">
			{#each typeKeys as t (t)}
				<a
					href={filterUrl({ type: activeType === t ? null : t })}
					data-testid="filter-type-{t}"
					class="rounded-xl p-3 text-center transition-all {activeType === t
						? 'bg-[var(--color-action-primary-strong)] text-white shadow-md'
						: 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:shadow-sm'}"
				>
					<span class="text-xl block">{MARKETPLACE_TYPE_ICONS[t]}</span>
					<span class="text-xs font-bold block mt-1">{MARKETPLACE_TYPE_LABELS[t]}</span>
					<span class="text-xs opacity-70">{data.counts[t]}{MARKETPLACE_LABELS.typeCountSuffix}</span>
				</a>
			{/each}
		</div>

		<!-- Round 18 Cluster C: 年齢 filter 自動適用 hint + 解除動線
			LP「お子さまの年齢にぴったり」訴求 (ADR-0013) と実装の事実を整合化 -->
		{#if data.ageAutoApplied}
			<div
				class="mb-4 flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border-success)] bg-[var(--color-feedback-success-bg)] px-3 py-2"
				data-testid="age-auto-filter-hint"
				data-tutorial="marketplace-age-auto-filter"
			>
				<span class="text-xs font-medium text-[var(--color-feedback-success-text)]">
					{MARKETPLACE_FILTER_LABELS.autoAgeFilterApplied(
						data.ageAutoApplied.childName,
						data.ageAutoApplied.ageTierLabel,
					)}
				</span>
				<a
					href="/marketplace?age="
					data-testid="age-auto-filter-clear"
					class="text-xs font-medium text-[var(--color-action-primary)] hover:underline whitespace-nowrap"
				>
					{MARKETPLACE_FILTER_LABELS.clearAgeFilter}
				</a>
			</div>
		{/if}

		<!-- Result count + sort + mobile filter button -->
		<div class="flex items-center justify-between gap-2 mb-4">
			<span
				class="text-sm font-medium text-[var(--color-text-secondary)]"
				data-testid="result-count"
			>
				{MARKETPLACE_FILTER_LABELS.resultCount(data.items.length)}
			</span>
			<div class="flex items-center gap-2">
				<!-- Mobile filter open button -->
				<button
					type="button"
					class="md:hidden tap-target inline-flex items-center gap-1 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--color-surface-card)] border border-[var(--color-border-default)] text-sm font-medium text-[var(--color-text-primary)]"
					data-testid="filter-open-button"
					data-tutorial="marketplace-filter-open"
					onclick={() => {
						mobileFilterOpen = true;
					}}
				>
					⚙️ {MARKETPLACE_FILTER_LABELS.open}
				</button>
				<!-- Sort select -->
				<div class="w-36" data-testid="sort-select" data-tutorial="marketplace-sort">
					<Select
						label=""
						items={sortSelectItems}
						bind:value={sortSelectValue}
						onValueChange={onSortChange}
					/>
				</div>
			</div>
		</div>

		<!-- Desktop layout: filter sidebar + items grid -->
		<div class="md:grid md:grid-cols-[240px_1fr] md:gap-6">
			<!-- Desktop filter sidebar -->
			<aside class="hidden md:block">
				<div
					class="sticky top-4 bg-[var(--color-surface-card)] rounded-xl p-4 border border-[var(--color-border-light)]"
					data-tutorial="marketplace-filter-panel"
				>
					<h2 class="text-sm font-bold text-[var(--color-text-primary)] mb-3">
						{MARKETPLACE_FILTER_LABELS.sectionTitle}
					</h2>
					{@render filterPanel('desktop')}
				</div>
			</aside>

			<div>
				<!-- Items grid -->
				<div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8">
					{#each data.items as item, i (item.type + '/' + item.itemId)}
						<!-- #3269 (EPIC #3260 C5): ページガイド marketplace-open step のスポットライト対象。
							巨大コンテナ (grid 全体) を避け、先頭カード 1 枚のみに data-tutorial を付与する。 -->
						<a
							href="/marketplace/{item.type}/{item.itemId}"
							data-tutorial={i === 0 ? 'marketplace-item-card' : undefined}
							class="block hover:shadow-md transition-shadow"
						>
							<Card padding="lg">
								{#snippet children()}
									<div class="flex items-start gap-3">
										<span class="text-3xl">{item.icon}</span>
										<div class="flex-1 min-w-0">
											<div class="flex items-center gap-1 mb-1">
												<Badge variant="info" size="sm">
													{MARKETPLACE_TYPE_ICONS[item.type]} {MARKETPLACE_TYPE_LABELS[item.type]}
												</Badge>
											</div>
											<h2
												class="text-sm font-bold text-[var(--color-text-primary)] truncate"
											>
												{item.name}
											</h2>
											<p
												class="text-xs text-[var(--color-text-secondary)] mt-1 line-clamp-2"
											>
												{item.description}
											</p>
											<div class="flex items-center gap-2 mt-2">
												<span class="text-[10px] text-[var(--color-text-tertiary)]">
													{formatAgeRange(item.targetAgeMin, item.targetAgeMax)}
												</span>
												{#if item.itemCount > 0}
													<span class="text-[10px] text-[var(--color-text-tertiary)]">
														{formatCount(item.itemCount)}
													</span>
												{/if}
											</div>
											<div class="flex flex-wrap gap-1 mt-2">
												{#each item.tags.slice(0, 3) as tag (tag)}
													<span
														class="text-[10px] bg-[var(--color-surface-muted)] text-[var(--color-text-tertiary)] px-1.5 py-0.5 rounded-full"
													>
														{tag}
													</span>
												{/each}
											</div>
										</div>
									</div>
								{/snippet}
							</Card>
						</a>
					{/each}
				</div>

				{#if data.items.length === 0}
					<div class="text-center py-12">
						<p class="text-lg text-[var(--color-text-secondary)]">
							{MARKETPLACE_FILTER_LABELS.empty}
						</p>
						<!-- #4677: ページガイド marketplace-empty step (0 件時) のスポットライト対象 -->
						<a
							href="/marketplace"
							data-tutorial="marketplace-empty-reset"
							class="text-sm text-[var(--color-action-primary)] hover:underline mt-2 inline-block"
						>
							{MARKETPLACE_FILTER_LABELS.reset}
						</a>
					</div>
				{/if}

				<!-- CTA (#4711: 「アカウント登録後…」は未認証の訪問者向け。認証済の親には出さない) -->
				{#if !data.isAuthenticated}
					<Card variant="default" padding="lg">
						{#snippet children()}
							<div class="text-center" data-testid="marketplace-signup-cta-card">
								<p class="text-sm font-bold text-[var(--color-text-primary)] mb-1">
									{MARKETPLACE_LABELS.ctaHeading}
								</p>
								<p class="text-xs text-[var(--color-text-secondary)] mb-3">
									{MARKETPLACE_LABELS.ctaSubheading}
								</p>
								<!-- #2303: 未ログイン CTA は /auth/login 経由 (誤新規登録防止 / data integrity 保護)。
									login 画面内「新規アカウント作成」リンクで signup へ到達可能 -->
								<a
									href="/auth/login"
									class="inline-block px-6 py-2.5 bg-[var(--color-action-primary-strong)] text-white font-bold rounded-xl text-sm hover:opacity-90 transition-opacity"
								>
									{MARKETPLACE_LABELS.ctaStart}
								</a>
							</div>
						{/snippet}
					</Card>
				{/if}

				<!-- Back links (#4677 は「デモを体験」が href="/demo" = legacy-url-map で LP トップへ
					redirect されデモに到達しないことを理由にリンクを撤去した。#4511 で href を
					実在するデモ環境 (DEMO_SITE_TERMS.url) の atom 参照に是正したためリンクを残す。
					href="/demo" の直書きは復活させない) -->
				<div class="text-center mt-6 flex justify-center gap-4">
					<a href="/" class="text-sm text-[var(--color-action-primary)] hover:underline">
						{MARKETPLACE_LABELS.backToHome}
					</a>
					<a
						href={MARKETPLACE_LABELS.backToDemoHref}
						class="text-sm text-[var(--color-action-primary)] hover:underline"
					>
						{MARKETPLACE_LABELS.backToDemo}
					</a>
				</div>
			</div>
		</div>
	</div>
</div>

<!-- Mobile bottom-sheet filter Dialog -->
<Dialog
	bind:open={mobileFilterOpen}
	title={MARKETPLACE_FILTER_LABELS.sectionTitle}
	size="md"
	testid="filter-dialog-mobile"
>
	{#snippet children()}
		{@render filterPanel('mobile')}
		<div class="mt-6 flex justify-end">
			<Button
				variant="primary"
				size="md"
				onclick={() => {
					mobileFilterOpen = false;
				}}
			>
				{MARKETPLACE_FILTER_LABELS.apply}
			</Button>
		</div>
	{/snippet}
</Dialog>
