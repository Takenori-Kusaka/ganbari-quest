<script lang="ts">
// #2322 (EPIC #2319 ③): activities グループ — decay / point / defaultChild / sibling
// 旧 /admin/settings/+page.svelte 行 771 (decay) / 813 (defaultChild) / 868 (sibling) / 1086 (point) を移行。

import { getErrorMessage } from '#lib/domain/errors.ts';
import { APP_LABELS, PAGE_TITLES, SETTINGS_LABELS } from '#lib/domain/labels.ts';
import type { CurrencyCode, PointUnitMode } from '#lib/domain/point-display.ts';
import { CURRENCY_CODES, CURRENCY_DEFS, formatPointValue } from '#lib/domain/point-display.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import { ErrorAlert, SuccessAlert } from '#lib/ui/components/index.ts';
import { notifyActionError, notifyApiError, notifyNetworkError } from '#lib/ui/error-notify.ts';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import NativeSelect from '#lib/ui/primitives/NativeSelect.svelte';

let { data, form } = $props();

const siblingErrorMessage = $derived(getErrorMessage(form?.siblingError));

// 共通: 同時操作排他制御
let decaySaving = $state(false);
let decaySuccess = $state(false);
let pointSubmitting = $state(false);
let pointSuccess = $state(false);
const anyFormBusy = $derived(decaySaving || pointSubmitting);

// ステータス減少
let decayIntensity = $state<string>('normal');
$effect(() => {
	decayIntensity = data.decayIntensity ?? 'normal';
});

// #4663 F7: ラベル / 説明は SETTINGS_LABELS が SSOT (ページガイドが同じ語を引けるようにする)。
const DECAY_OPTIONS = [
	{
		value: 'none',
		label: SETTINGS_LABELS.decayOptionNone,
		desc: SETTINGS_LABELS.decayOptionNoneDesc,
	},
	{
		value: 'gentle',
		label: SETTINGS_LABELS.decayOptionGentle,
		desc: SETTINGS_LABELS.decayOptionGentleDesc,
	},
	{
		value: 'normal',
		label: SETTINGS_LABELS.decayOptionNormal,
		desc: SETTINGS_LABELS.decayOptionNormalDesc,
	},
	{
		value: 'strict',
		label: SETTINGS_LABELS.decayOptionStrict,
		desc: SETTINGS_LABELS.decayOptionStrictDesc,
	},
] as const;

async function saveDecayIntensity() {
	if (anyFormBusy) return;
	decaySaving = true;
	decaySuccess = false;
	try {
		const res = await fetch('/api/v1/settings/decay', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ intensity: decayIntensity }),
		});
		// #3225: 保存失敗を silent にしない (error Toast でユーザに通知)
		if (!res.ok) {
			await notifyApiError(res);
			return;
		}
		decaySuccess = true;
		setTimeout(() => {
			decaySuccess = false;
		}, 3000);
	} catch {
		notifyNetworkError();
	} finally {
		decaySaving = false;
	}
}

// ポイント表示
let pointMode = $state<PointUnitMode>('point');
let pointCurrency = $state<CurrencyCode>('JPY');
let pointRate = $state('1');
$effect(() => {
	pointMode = data.pointSettings.mode;
	pointCurrency = data.pointSettings.currency;
	pointRate = String(data.pointSettings.rate);
});

const previewPoints = 100;
const previewFormatted = $derived(
	formatPointValue(previewPoints, pointMode, pointCurrency, Number.parseFloat(pointRate) || 1),
);
</script>

<svelte:head>
	<title>{SETTINGS_LABELS.groupActivitiesTitle} | {PAGE_TITLES.settings}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="space-y-6">
	<!-- ステータス減少設定 -->
	<!-- #4663: ページガイド ② の anchor -->
	<Card padding="lg" data-testid="settings-decay-section" data-tutorial="settings-decay-section">
		<h3 class="text-lg font-bold text-[var(--color-text)] mb-4">
			{SETTINGS_LABELS.decaySectionTitle}
		</h3>
		<p class="text-sm text-[var(--color-text-muted)] mb-4">
			{SETTINGS_LABELS.decaySectionDesc}
		</p>

		{#if decaySuccess}
			<SuccessAlert message={SETTINGS_LABELS.decaySaved} />
		{/if}

		<div class="space-y-3 mb-4">
			{#each DECAY_OPTIONS as opt}
				<label
					class="flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors {decayIntensity === opt.value
						? 'border-[var(--color-brand-400)] bg-[var(--color-feedback-info-bg)]'
						: 'border-[var(--color-border-default)] hover:bg-[var(--color-surface-muted)]'}"
				>
					<input
						type="radio"
						name="decayIntensity"
						value={opt.value}
						bind:group={decayIntensity}
						class="mt-0.5 accent-[var(--color-brand-500)]"
					/>
					<div>
						<span class="font-semibold text-[var(--color-text)]">{opt.label}</span>
						<p class="text-xs text-[var(--color-text-muted)] mt-0.5">{opt.desc}</p>
					</div>
				</label>
			{/each}
		</div>

		<Button
			type="button"
			variant="primary"
			size="md"
			class="w-full"
			onclick={saveDecayIntensity}
			disabled={decaySaving}
		>
			{decaySaving ? SETTINGS_LABELS.decaySaving : SETTINGS_LABELS.decaySaveAction}
		</Button>
	</Card>

	<!-- ポイント表示設定 -->
	<!-- #4663: ページガイド ③ の anchor (id は既存の hash 遷移用に残す) -->
	<Card padding="lg" id="point-settings" data-tutorial="settings-point-section">
		<h3 class="text-lg font-bold text-[var(--color-text)] mb-4">
			{SETTINGS_LABELS.pointSectionTitle}
		</h3>

		{#if pointSuccess}
			<SuccessAlert message={SETTINGS_LABELS.pointSaved} />
		{/if}

		{#if form?.pointError}
			<ErrorAlert message={form.pointError} severity="warning" action="fix_input" />
		{/if}

		<form
			method="POST"
			action="?/updatePointSettings"
			use:enhance={({ cancel }) => {
				if (anyFormBusy) {
					cancel();
					return;
				}
				pointSubmitting = true;
				pointSuccess = false;
				return async ({ result, update }) => {
					pointSubmitting = false;
					if (result.type === 'success') {
						pointSuccess = true;
					} else {
						// #3225: ポイント設定の保存失敗を silent にしない
						notifyActionError(result);
					}
					await update();
				};
			}}
			class="flex flex-col gap-4"
		>
			<div>
				<span class="block text-sm font-medium text-[var(--color-text)] mb-2">
					{SETTINGS_LABELS.pointDisplayMode}
				</span>
				<div class="flex gap-3">
					<label class="flex items-center gap-2 cursor-pointer">
						<input
							type="radio"
							name="point_unit_mode"
							value="point"
							bind:group={pointMode}
							class="w-4 h-4 text-[var(--color-brand-500)]"
						/>
						<span class="text-sm">{SETTINGS_LABELS.pointModePoint}</span>
					</label>
					<label class="flex items-center gap-2 cursor-pointer">
						<input
							type="radio"
							name="point_unit_mode"
							value="currency"
							bind:group={pointMode}
							class="w-4 h-4 text-[var(--color-brand-500)]"
						/>
						<span class="text-sm">{SETTINGS_LABELS.pointModeCurrency}</span>
					</label>
				</div>
			</div>

			{#if pointMode === 'currency'}
				<NativeSelect
					id="pointCurrency"
					name="point_currency"
					label={SETTINGS_LABELS.pointCurrencyLabel}
					bind:value={pointCurrency}
					options={CURRENCY_CODES.map((code) => ({
						value: code,
						label: `${CURRENCY_DEFS[code].flag} ${code} (${CURRENCY_DEFS[code].symbol})`,
					}))}
				/>

				<FormField
					label={SETTINGS_LABELS.pointRateLabel(CURRENCY_DEFS[pointCurrency].symbol)}
					type="number"
					id="pointRate"
					name="point_rate"
					bind:value={pointRate}
					min="0.001"
					max="10000"
					step="any"
					required
					hint={SETTINGS_LABELS.pointRateHint}
				/>
			{/if}

			<div class="bg-[var(--color-surface-muted)] rounded-lg p-4">
				<p class="text-sm text-[var(--color-text-muted)] mb-1">
					{SETTINGS_LABELS.pointPreviewLabel(previewPoints)}
				</p>
				<p class="text-2xl font-bold text-[var(--color-point)]">{previewFormatted}</p>
			</div>

			<Button
				type="submit"
				variant="primary"
				size="md"
				class="w-full"
				disabled={pointSubmitting}
			>
				{pointSubmitting
					? SETTINGS_LABELS.decaySaving
					: SETTINGS_LABELS.pointSaveAction}
			</Button>
		</form>
	</Card>

	<!-- 既定の子供 -->
	{#if data.children.length >= 2}
		<!-- #4663: ページガイド ④ の anchor。お子さま 2 人以上のときだけ描画されるので、
		     ガイド側は optional で「出ているときだけ」案内する -->
		<Card padding="lg" data-tutorial="settings-default-child-section">
			<h3 class="text-lg font-bold text-[var(--color-text)] mb-4">
				{SETTINGS_LABELS.defaultChildSectionTitle}
			</h3>
			<p class="text-sm text-[var(--color-text-muted)] mb-4">
				{SETTINGS_LABELS.defaultChildDesc}<br />
				{SETTINGS_LABELS.defaultChildDescNote}<strong
					>{SETTINGS_LABELS.defaultChildDescNoteStrong}</strong
				>{SETTINGS_LABELS.defaultChildDescNoteSuffix}
			</p>

			{#if form?.defaultChildUpdated}
				<div
					class="rounded-lg bg-[var(--color-feedback-success-bg)] p-3 text-sm text-[var(--color-feedback-success-text)] mb-4"
				>
					{SETTINGS_LABELS.defaultChildUpdated}
				</div>
			{/if}
			{#if form?.defaultChildError}
				<div
					class="rounded-lg bg-[var(--color-feedback-error-bg)] p-3 text-sm text-[var(--color-feedback-error-text)] mb-4"
				>
					{form.defaultChildError}
				</div>
			{/if}

			<form method="POST" action="?/updateDefaultChild" use:enhance class="space-y-3">
				<div class="space-y-2">
					<label
						class="flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors {data.defaultChildId === null
							? 'border-[var(--color-brand-400)] bg-[var(--color-feedback-info-bg)]'
							: 'border-[var(--color-border-default)] hover:bg-[var(--color-surface-muted)]'}"
					>
						<input
							type="radio"
							name="defaultChildId"
							value="none"
							checked={data.defaultChildId === null}
						/>
						<span class="text-sm font-medium text-[var(--color-text)]">
							{SETTINGS_LABELS.defaultChildNone}
						</span>
					</label>
					{#each data.children as child (child.id)}
						<label
							class="flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors {data.defaultChildId ===
							child.id
								? 'border-[var(--color-brand-400)] bg-[var(--color-feedback-info-bg)]'
								: 'border-[var(--color-border-default)] hover:bg-[var(--color-surface-muted)]'}"
						>
							<input
								type="radio"
								name="defaultChildId"
								value={child.id}
								checked={data.defaultChildId === child.id}
							/>
							<span class="text-sm font-medium text-[var(--color-text)]">
								{child.nickname}
							</span>
						</label>
					{/each}
				</div>
				<Button type="submit" variant="primary" size="md" class="w-full">
					{SETTINGS_LABELS.defaultChildSaveAction}
				</Button>
			</form>
		</Card>
	{/if}

	<!-- きょうだいチャレンジ設定 -->
	<!-- #4663: ページガイド ⑤ の anchor (カード自体は常設。チェックボックスがプランで disabled) -->
	<Card padding="lg" data-tutorial="settings-sibling-section">
		<h3 class="text-lg font-bold text-[var(--color-text)] mb-4">
			{SETTINGS_LABELS.siblingSectionTitle}
		</h3>

		{#if form?.siblingSuccess}
			<div
				class="rounded-lg bg-[var(--color-feedback-success-bg)] p-3 text-sm text-[var(--color-feedback-success-text)] mb-4"
			>
				{SETTINGS_LABELS.siblingSaved}
			</div>
		{/if}
		{#if siblingErrorMessage}
			<div
				class="rounded-lg bg-[var(--color-feedback-error-bg)] p-3 text-sm text-[var(--color-feedback-error-text)] mb-4"
			>
				{siblingErrorMessage}
			</div>
		{/if}

		<form method="POST" action="?/updateSiblingSettings" use:enhance class="space-y-4">
			{#if data.canSiblingRanking}
				<label class="flex items-center gap-2">
					<input
						type="checkbox"
						name="siblingRankingEnabled"
						checked={data.siblingRankingEnabled === 'true'}
						class="h-4 w-4 rounded border-[var(--color-border-strong)]"
					/>
					<span class="text-sm text-[var(--color-text)]">
						{SETTINGS_LABELS.siblingRankingLabel}
					</span>
				</label>
			{:else}
				<div
					class="rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-muted)] p-3"
				>
					<label
						class="flex items-center gap-2 cursor-not-allowed"
						aria-describedby="sibling-ranking-disabled-reason"
					>
						<input
							type="checkbox"
							disabled
							aria-disabled="true"
							checked={false}
							class="h-4 w-4 rounded border-[var(--color-border-strong)]"
						/>
						<span class="text-sm text-[var(--color-text-muted)]">
							{SETTINGS_LABELS.siblingRankingLabel}
							<span class="text-xs font-bold text-[var(--color-point)]">⭐⭐</span>
						</span>
					</label>
					<p
						id="sibling-ranking-disabled-reason"
						class="mt-2 text-xs text-[var(--color-text-muted)]"
					>
						{SETTINGS_LABELS.siblingRankingUpsell}<a
							href="/pricing"
							class="underline text-[var(--color-text-link)]"
							>{SETTINGS_LABELS.siblingRankingUpsellLink}</a
						>{SETTINGS_LABELS.siblingRankingUpsellSuffix}
					</p>
				</div>
			{/if}
			<Button type="submit" variant="primary" size="md" class="w-full">
				{SETTINGS_LABELS.siblingSaveAction}
			</Button>
		</form>
	</Card>
</div>
