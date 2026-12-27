<script lang="ts">
import { clampBenchmarkAge, getBenchmarkGuideRange } from '#lib/domain/benchmark-defaults.ts';
import { asChildId, type ChildId } from '#lib/domain/ids.ts';
import { APP_LABELS, formatAge, PAGE_TITLES, STATUS_LABELS } from '#lib/domain/labels.ts';
import { CATEGORY_DEFS } from '#lib/domain/validation/activity.ts';
import {
	ANALYSIS_DEVIATION_HIGH,
	ANALYSIS_DEVIATION_MID,
	calcDeviationScore,
	getComparisonLabel,
} from '#lib/domain/validation/status.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import { SuccessAlert } from '#lib/ui/components/index.ts';
import RadarChart from '#lib/ui/components/RadarChart.svelte';
import { notifyActionError } from '#lib/ui/error-notify.ts';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import { invalidateAll } from '$app/navigation';
import { resolve } from '$app/paths';

let { data } = $props();

/** 偏差値帯から親向け自然言語へ変換 (#4669 F11: 文言は STATUS_LABELS SSOT、しきい値は domain 定数) */
function getAnalysisText(deviationScore: number): { text: string; color: string } {
	if (deviationScore >= ANALYSIS_DEVIATION_HIGH)
		return {
			text: STATUS_LABELS.analysisHigh,
			color: 'text-[var(--color-feedback-success-text)]',
		};
	if (deviationScore >= ANALYSIS_DEVIATION_MID)
		return { text: STATUS_LABELS.analysisMid, color: 'text-[var(--color-brand-600)]' };
	return { text: STATUS_LABELS.analysisLow, color: 'text-[var(--color-warning)]' };
}

let benchmarkSuccess = $state(false);

// ベンチマーク入力値のリアルタイム追跡
let bmInputMean: Record<string, string> = $state({});
let bmInputSd: Record<string, string> = $state({});

// プレビュー用の子供選択（override + $derived パターン）
let previewChildIdOverride = $state<ChildId | undefined>(undefined);
const previewChildId = $derived(
	previewChildIdOverride !== undefined && data.children.some((c) => c.id === previewChildIdOverride)
		? previewChildIdOverride
		: (data.children[0]?.id ?? asChildId('')),
);

const previewChild = $derived(data.children.find((c) => c.id === previewChildId));

// #4914: ベンチマーク年齢の初期選択が常に「4歳」固定で、選択中の子供 (例: 8歳) と食い違っていた。
// override + $derived パターン (previewChildId と同型) で、子供タブ切替に追従させつつ手動選択も
// 維持する。タブを切り替えると override は自動でリセットされる (下の $effect)。
let benchmarkAgeOverride = $state<number | undefined>(undefined);
const benchmarkAge = $derived(benchmarkAgeOverride ?? clampBenchmarkAge(previewChild?.age));
$effect(() => {
	// previewChildId を effect の依存として読むためだけの参照 (子供タブ切替を検知する)。
	// benchmarkAgeOverride 自体はここで読まないため、この effect は override の変化では発火しない。
	previewChildId;
	benchmarkAgeOverride = undefined;
});

const benchmarksForAge = $derived(data.benchmarks.filter((b) => b.age === benchmarkAge));

// 年齢別参考値ガイド（#4697: 既定値 SSOT の実値から出す）
// 旧実装はここで `(age - 2) * 80` という独自式を組んでおり、DB に seed される既定値
// （4 歳なら平均 18〜38 XP）に対してガイド文が「平均 128〜240 XP」と桁違いの数を出していた。
// 同じ画面に基準が 2 つ並ぶと、親はどちらに合わせて入力すればよいか判断できない。
const guideRange = $derived(getBenchmarkGuideRange(benchmarkAge));

// 未設定ベンチマーク警告
const hasUnsetBenchmarks = $derived(
	data.categoryDefs.some((catDef) => {
		const bm = benchmarksForAge.find((b) => b.categoryId === catDef.id);

		return !bm || (bm.mean === 0 && bm.stdDev === 10);
	}),
);

// 成長レポート用のレーダーチャートデータ
const previewRadarCategories = $derived(
	previewChild?.status
		? CATEGORY_DEFS.map((catDef) => {
				const s = previewChild.status?.statuses[catDef.id];
				return {
					categoryId: catDef.id,
					name: catDef.name,
					value: s?.value ?? 0,
					maxValue: previewChild.status?.maxValue ?? 100000,
					level: s?.level ?? 1,
					deviationScore: s?.deviationScore ?? 50,
					stars: s?.stars ?? 0,
					trend: (s?.trend ?? 'stable') as 'up' | 'down' | 'stable',
				};
			})
		: [],
);

// 称号カスタマイズ
let showLevelTitles = $state(false);
let levelTitleSuccess = $state(false);
let levelTitleInputs: Record<number, string> = $state({});
</script>

<svelte:head>
	<title>{PAGE_TITLES.status}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<!-- #2905: ❓ ページガイド (STATUS_GUIDE) のアンカー。全 admin ページで ? が機能する規約のため
	page-guide-registry に登録し、本 wrapper を起点ステップの selector に紐付ける。 -->
<div class="space-y-6" data-tutorial="status-report">
	<!-- #4715: nav / title と同じ画面名を画面内にも出す (旧 title「ベンチマーク管理」は中身と別物だった) -->
	<div class="flex items-center justify-between gap-3">
		<h2 class="text-lg font-bold text-[var(--color-text-primary)]">{STATUS_LABELS.pageHeading}</h2>
		<a
			href={resolve('admin/children')}
			class="text-sm text-[var(--color-brand-500)] hover:text-[var(--color-brand-600)] font-bold"
			data-tutorial="status-edit-link"
		>
			{STATUS_LABELS.childrenEditLink}
		</a>
	</div>

	<!-- #4669 F2: 表示対象のお子さまを切り替えるタブ (全保護者に開放。旧実装は ops / NUC 限定の
	     「プレビュー」選択で、SaaS 保護者は children[0] 固定だった)。3 admin リソース画面と同じ
	     child-tab-row 共有 class / role=tablist (docs/DESIGN.md §10 正準スロット 2)。 -->
	{#if data.children.length > 0}
		<div
			class="child-tab-row"
			data-testid="admin-status-child-tabs"
			data-tutorial="status-child-tabs"
			role="tablist"
			aria-label={STATUS_LABELS.childTabsAriaLabel}
		>
			{#each data.children as child (child.id)}
				<Button
					variant={previewChildId === child.id ? 'primary' : 'ghost'}
					size="sm"
					class="child-tab {previewChildId === child.id ? '' : 'child-tab--inactive'}"
					data-testid="status-child-tab-{child.id}"
					role="tab"
					aria-selected={previewChildId === child.id}
					onclick={() => { previewChildIdOverride = child.id; }}
				>
					{child.nickname}
				</Button>
			{/each}
		</div>
	{:else}
		<!-- #4669 F1: 子供 0 人の家庭では成長レポートが描画されないため、登録への導線を出す -->
		<Card>
			<div class="text-center space-y-2" data-tutorial="status-empty" data-testid="status-empty-state">
				<p class="text-sm text-[var(--color-text-muted)]">{STATUS_LABELS.emptyNoChildren}</p>

				<a
					href={resolve('admin/children')}
					class="text-sm font-bold text-[var(--color-text-link)] underline"
				>{STATUS_LABELS.emptyNoChildrenLink}</a>
			</div>
		</Card>
	{/if}

	<!-- 成長レポート -->
	{#if previewChild?.status}
		<Card>
			<h3 class="text-lg font-bold text-[var(--color-text)] mb-3">
				{STATUS_LABELS.growthReportTitle(previewChild.nickname)}
			</h3>

			<!-- ベンチマーク比較レーダーチャート (G7) -->
			<div class="flex justify-center mb-4">
				<RadarChart
					categories={previewRadarCategories}
					comparisonValues={previewChild.benchmarkValues}
					comparisonLabel={STATUS_LABELS.comparisonLabel}
					size={280}
				/>
			</div>
			<p
				class="text-xs text-[var(--color-text-muted)] text-center mb-4"
				data-tutorial="status-radar-note"
			>
				{STATUS_LABELS.radarChartNote}
			</p>

			<!-- 分析サマリー (G8) -->
			<div class="bg-[var(--color-surface-muted)] rounded-lg p-3 mb-4" data-tutorial="status-summary">
				<h4 class="text-sm font-bold text-[var(--color-text)] mb-2">{STATUS_LABELS.analysisSummaryTitle}</h4>
				<div class="space-y-1">
					{#each CATEGORY_DEFS as catDef (catDef.id)}
						{@const stat = previewChild.status?.statuses[catDef.id]}
						{#if stat}
							{@const analysis = getAnalysisText(stat.deviationScore)}
							<div class="flex items-center gap-2 text-sm">
								<span class="w-5 text-center">{catDef.icon}</span>
								<span class="font-bold text-[var(--color-text)] w-20">{catDef.name}</span>
								<span class={analysis.color}>{analysis.text}</span>
							</div>
						{/if}
					{/each}
				</div>
			</div>

			<!-- 月次変化量テーブル (G9) -->
			{#if previewChild.monthlyComparison}
				{@const mc = previewChild.monthlyComparison}
				<div class="bg-[var(--color-surface-muted)] rounded-lg p-3" data-tutorial="status-monthly-change">
					<h4 class="text-sm font-bold text-[var(--color-text)] mb-2">{STATUS_LABELS.monthlyChangeTitle}</h4>
					<div class="space-y-1">
						{#each CATEGORY_DEFS as catDef (catDef.id)}
							{@const change = mc.changes[catDef.id] ?? 0}
							{@const arrow = change > 0 ? '↑' : change < 0 ? '↓' : '→'}
							{@const color = change > 0 ? 'text-[var(--color-feedback-success-text)]' : change < 0 ? 'text-[var(--color-feedback-error-text)]' : 'text-[var(--color-text-muted)]'}
							<div class="flex items-center gap-2 text-sm">
								<span class="w-5 text-center">{catDef.icon}</span>
								<span class="font-bold text-[var(--color-text)] w-20">{catDef.name}</span>
								<span class={color}>
									{change > 0 ? '+' : ''}{change} {arrow}
								</span>
							</div>
						{/each}
					</div>
				</div>
			{/if}
		</Card>
	{/if}

	<!-- 称号カスタマイズセクション (#4669 F3: ページガイド step の anchor) -->
	<Card padding="none" data-tutorial="status-level-titles">
		<Button
			type="button"
			variant="ghost"
			size="md"
			class="w-full flex items-center justify-between p-4 text-left hover:bg-[var(--color-surface-muted)]"
			onclick={() => { showLevelTitles = !showLevelTitles; }}
		>
			<h3 class="text-lg font-bold text-[var(--color-text)]">{STATUS_LABELS.levelTitleSectionTitle}</h3>
			<span class="text-[var(--color-text-muted)] text-sm">{showLevelTitles ? STATUS_LABELS.levelTitleCloseLabel : STATUS_LABELS.levelTitleOpenLabel}</span>
		</Button>

		{#if showLevelTitles}
			<div class="px-4 pb-4 space-y-3">
				<p class="text-xs text-[var(--color-text-muted)]">
					{STATUS_LABELS.levelTitleDesc}
				</p>

				{#if levelTitleSuccess}
					<SuccessAlert message={STATUS_LABELS.levelTitleSaveSuccess} />
				{/if}

				{#each data.levelTitles as lt (lt.level)}
					<div class="flex items-start gap-3 bg-[var(--color-surface-muted)] rounded-lg p-3">
						<div class="flex-1 min-w-0">
							<form
								method="POST"
								action="?/saveLevelTitle"
								use:enhance={() => {
									levelTitleSuccess = false;
									return async ({ result }) => {
										if (result.type === 'success') {
											levelTitleSuccess = true;
											delete levelTitleInputs[lt.level];
											await invalidateAll();
										} else {
											// #3225: 保存失敗を silent にしない (failure/error を error Toast 化)
											notifyActionError(result);
										}
									};
								}}
								class="flex items-end gap-2"
							>
								<input type="hidden" name="level" value={lt.level} />
								<FormField label="Lv.{lt.level}" class="flex-1">
									{#snippet children()}
										<input
											type="text"
											name="customTitle"
											maxlength={20}
											placeholder={lt.defaultTitle}
											value={levelTitleInputs[lt.level] ?? lt.customTitle ?? ''}
											oninput={(e) => { levelTitleInputs[lt.level] = e.currentTarget.value; }}
											class="w-full px-3 py-1.5 border rounded-[var(--input-radius)] bg-[var(--input-bg)] text-sm
												{lt.customTitle ? 'border-[var(--color-premium-bg)] bg-[var(--color-stat-purple-bg)]' : 'border-[var(--input-border)]'}"
										/>
									{/snippet}
								</FormField>
								<Button
									type="submit"
									variant="primary"
									size="sm"
									class="bg-[var(--color-stat-purple)] hover:brightness-110 text-xs whitespace-nowrap"
								>
									{STATUS_LABELS.levelTitleSaveButton}
								</Button>
							</form>
						</div>
						{#if lt.customTitle}
							<form
								method="POST"
								action="?/resetLevelTitle"
								use:enhance={() => {
									levelTitleSuccess = false;
									return async ({ result }) => {
										if (result.type === 'success') {
											levelTitleSuccess = true;
											delete levelTitleInputs[lt.level];
											await invalidateAll();
										} else {
											// #3225: 保存失敗を silent にしない (failure/error を error Toast 化)
											notifyActionError(result);
										}
									};
								}}
							>
								<input type="hidden" name="level" value={lt.level} />
								<Button
									type="submit"
									variant="ghost"
									size="sm"
									class="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-feedback-error-text)] whitespace-nowrap"
									title={STATUS_LABELS.levelTitleResetTooltip}
								>
									{STATUS_LABELS.levelTitleResetButton}
								</Button>
							</form>
						{/if}
					</div>
				{/each}

				<!-- 全リセットボタン -->
				{#if data.levelTitles.some((lt) => lt.customTitle)}
					<form
						method="POST"
						action="?/resetAllLevelTitles"
						use:enhance={() => {
							levelTitleSuccess = false;
							return async ({ result }) => {
								if (result.type === 'success') {
									levelTitleSuccess = true;
									levelTitleInputs = {};
									await invalidateAll();
								} else {
									// #3225: 一括リセット失敗を silent にしない
									notifyActionError(result);
								}
							};
						}}
						class="pt-2 border-t border-[var(--color-border-default)]"
					>
						<Button
							type="submit"
							variant="ghost"
							size="sm"
							class="text-sm text-[var(--color-feedback-error-text)] hover:brightness-75"
						>
							{STATUS_LABELS.levelTitleResetAllButton}
						</Button>
					</form>
				{/if}
			</div>
		{/if}
	</Card>

	<!-- #3824 (QM Tier2 H1): benchmark (全テナント共有グローバル master) 編集 UI は書込 authz と
		同一境界でゲートする。parent-admin (非 ops) には描画せず「見えるが必ず 403 で失敗する dead-form」+
		内部概念の英語露出 (NN/G #1 visibility 違反) を防ぐ。read-only 比較は上の成長レポート
		(RadarChart + comparisonValues) が担う。書込は updateBenchmark action が server で再強制する
		(UI hide + server enforce の防御多層)。 -->
	{#if data.canEditBenchmark}
		<div data-tutorial="status-benchmark-edit">
			<!-- 機能説明 -->
		<div class="bg-[var(--color-feedback-info-bg)] border border-[var(--color-feedback-info-border)] rounded-lg p-3 mb-4 text-sm text-[var(--color-feedback-info-text)]">
				<p class="font-bold mb-1">{STATUS_LABELS.benchmarkInfoTitle}</p>
				<p>
					{STATUS_LABELS.benchmarkInfoDesc1}
				{STATUS_LABELS.benchmarkInfoDesc2}
				</p>
			</div>

			<!-- #4669 F2: プレビュー用の子供選択はページ上部の child-tab-row (全保護者共通) に統合済 -->

			<!-- 年齢選択 -->
			<div class="flex gap-1 mb-2 overflow-x-auto pb-2">
				{#each Array.from({ length: 10 }, (_, i) => i + 3) as age (age)}
					<Button
						type="button"
						variant={benchmarkAge === age ? 'success' : 'outline'}
						size="sm"
					class="text-xs whitespace-nowrap {benchmarkAge === age ? '' : 'bg-[var(--color-surface-card)] text-[var(--color-text)] border-[var(--color-border-default)] hover:bg-[var(--color-surface-muted)]'}"
					onclick={() => { benchmarkAgeOverride = age; benchmarkSuccess = false; bmInputMean = {}; bmInputSd = {}; }}
				>
					{formatAge(age)}
				</Button>
				{/each}
			</div>

			<!-- 年齢別参考値ガイド -->
			{#if guideRange}
			<p class="text-xs text-[var(--color-text-muted)] mb-4" data-testid="benchmark-guide">
					{STATUS_LABELS.benchmarkGuide(benchmarkAge, guideRange.meanLow, guideRange.meanHigh, guideRange.sdLow, guideRange.sdHigh)}
				</p>
			{/if}

			<!-- 未設定警告 -->
			{#if hasUnsetBenchmarks}
			<div class="bg-[var(--color-feedback-warning-bg)] border border-[var(--color-feedback-warning-border)] rounded-lg p-3 text-sm text-[var(--color-feedback-warning-text)] mb-4">
					{STATUS_LABELS.benchmarkUnsetWarning(benchmarkAge)}
				</div>
			{/if}

			{#if benchmarkSuccess}
				<SuccessAlert message={STATUS_LABELS.benchmarkSaveSuccess} />
			{/if}

			<div class="flex flex-col gap-3">
				{#each data.categoryDefs as catDef (catDef.id)}
					{@const bm = benchmarksForAge.find((b) => b.categoryId === catDef.id)}
					{@const bmKey = `${benchmarkAge}-${catDef.id}`}
					{@const inputMean = Number(bmInputMean[bmKey] ?? String(bm?.mean ?? 0))}
					{@const inputSd = Number(bmInputSd[bmKey] ?? String(bm?.stdDev ?? 10))}
				<Card><form
							method="POST"
							action="?/updateBenchmark"
							use:enhance={() => {
								benchmarkSuccess = false;
								return async ({ result }) => {
									if (result.type === 'success') {
										benchmarkSuccess = true;
										delete bmInputMean[bmKey];
										delete bmInputSd[bmKey];
										await invalidateAll();
									} else {
										// #3225: ベンチマーク更新失敗を silent にしない
										notifyActionError(result);
									}
								};
							}}
						>
							<input type="hidden" name="age" value={benchmarkAge} />
							<input type="hidden" name="categoryId" value={catDef.id} />
							<div class="flex items-end gap-3 flex-wrap">
								<span class="text-lg self-center">{catDef.icon}</span>
						<span class="font-bold text-[var(--color-text)] w-24 self-center">{catDef.name}</span>
								<FormField label={STATUS_LABELS.meanLabel} class="w-24">
									{#snippet children()}
										<input
											type="number"
											name="mean"
											step="0.1"
											min="0"
											value={bm?.mean ?? 0}
									oninput={(e) => { bmInputMean[bmKey] = e.currentTarget.value; }}
											class="w-full px-2 py-1 border rounded-[var(--input-radius)] bg-[var(--input-bg)] text-sm text-right"
										/>
									{/snippet}
								</FormField>
								<FormField label={STATUS_LABELS.sdLabel} class="w-24">
									{#snippet children()}
										<input
											type="number"
											name="stdDev"
											step="0.1"
											min="0.1"
											value={bm?.stdDev ?? 10}
									oninput={(e) => { bmInputSd[bmKey] = e.currentTarget.value; }}
											class="w-full px-2 py-1 border rounded-[var(--input-radius)] bg-[var(--input-bg)] text-sm text-right"
										/>
									{/snippet}
								</FormField>
								<Button
									type="submit"
									variant="success"
									size="sm"
									class="text-xs"
						>
							{STATUS_LABELS.benchmarkSaveButton}
						</Button>
							</div>

							<!-- 偏差値プレビュー -->
							{#if previewChild?.status}
								{@const stat = previewChild.status.statuses[catDef.id]}
								{#if stat}
									{@const childVal = stat.value}
									{@const deviation = calcDeviationScore(childVal, inputMean, inputSd)}
									{@const label = getComparisonLabel(deviation)}
							<p class="text-xs text-[var(--color-text-muted)] mt-2 ml-8">
										{STATUS_LABELS.deviationPreview(previewChild.nickname, deviation, label.emoji, label.text)}
									</p>
								{/if}
							{/if}
				</form></Card>
				{/each}
			</div>
		</div>
	{/if}
</div>
