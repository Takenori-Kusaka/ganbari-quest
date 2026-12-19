<script lang="ts">
import { calculateAgeFromBirthDate } from '#lib/domain/date-utils.ts';
import {
	APP_LABELS,
	formatAge,
	getAgeTierLabel,
	PAGE_TITLES,
	SETUP_CHILDREN_LABELS,
} from '#lib/domain/labels.ts';
import { AGE_TIER_CONFIG, getDefaultUiMode } from '#lib/domain/validation/age-tier.ts';
import TrialStartedNotice from '#lib/features/admin/components/TrialStartedNotice.svelte';
import { enhance } from '#lib/ui/actions/enhance.ts';
import { ErrorAlert, SuccessAlert } from '#lib/ui/components/index.ts';
import BirthdayInput from '#lib/ui/primitives/BirthdayInput.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import { resolve } from '$app/paths';

let { data, form } = $props();
let submitting = $state(false);
let addSuccess = $state(false);

let ageInput = $state<number | undefined>(undefined);
// #4718: 誕生日は任意。入れたら年齢は誕生日から自動計算 (admin/children と同じ挙動)。
let birthDateInput = $state<string | undefined>(undefined);
const calculatedAge = $derived(
	birthDateInput ? calculateAgeFromBirthDate(birthDateInput) : undefined,
);
$effect(() => {
	if (calculatedAge !== undefined) ageInput = calculatedAge;
});
const autoUiMode = $derived(ageInput !== undefined ? getDefaultUiMode(ageInput) : null);
const autoUiLabel = $derived(autoUiMode ? AGE_TIER_CONFIG[autoUiMode].label : '');
</script>

<svelte:head>
	<title>{PAGE_TITLES.setupChildren}{APP_LABELS.setupPageTitleSuffix}</title>
</svelte:head>

<!-- PO 決裁 2026-09-10 決定 3(a): 申込経路で自動開始した体験の告知。#4885 以降、新規テナントの -->
<!-- 実際の着地画面はここ (admin layout の同 component には setup gate に倒されて到達しない)。 -->
<TrialStartedNotice endDate={data.trialStartedNoticeEndDate ?? null} />

<h2
	class="text-lg font-bold text-[var(--color-text)] mb-2"
>{SETUP_CHILDREN_LABELS.pageTitle}</h2>

<p
	class="text-sm text-[var(--color-text-muted)] mb-4"
>{SETUP_CHILDREN_LABELS.pageDesc}</p>

{#if form?.error}
	<ErrorAlert message={form.error} severity="warning" action="fix_input" />
{/if}

{#if addSuccess}
	<SuccessAlert message={SETUP_CHILDREN_LABELS.addSuccessMessage} />
{/if}

<!-- Registered children list -->
{#if data.children.length > 0}
	<div class="mb-4">
		<h3 class="text-sm font-bold text-[var(--color-text-secondary)] mb-2">{SETUP_CHILDREN_LABELS.registeredTitle(data.children.length)}</h3>
		<div class="flex flex-col gap-2">
			{#each data.children as child (child.id)}
				<div class="flex items-center gap-3 p-3 bg-[var(--color-surface-success)] border border-[var(--color-border-success)] rounded-lg">
					<span class="text-xl">
						{#if child.theme === 'pink'}
							👧
						{:else}
							👦
						{/if}
					</span>
					<div>
						<p class="font-bold text-sm text-[var(--color-text)]">{child.nickname}</p>
						<p class="text-xs text-[var(--color-text-muted)]">
							{formatAge(child.age)} / {getAgeTierLabel(child.uiMode)}{SETUP_CHILDREN_LABELS.ageModeSuffix}
						</p>
					</div>
				</div>
			{/each}
		</div>
	</div>
{/if}

<!-- Add child form -->
<form
	method="POST"
	action="?/addChild"
	use:enhance={() => {
		submitting = true;
		addSuccess = false;
		return async ({ result, update }) => {
			submitting = false;
			if (result.type === 'success') {
				addSuccess = true;
				ageInput = undefined;
				birthDateInput = undefined;
			}
			await update({ reset: true });
		};
	}}
	class="flex flex-col gap-3 mb-4 p-4 bg-[var(--color-surface-muted)] rounded-lg border border-[var(--color-border-default)]"
>
	<h3 class="text-sm font-bold text-[var(--color-text-secondary)]">{SETUP_CHILDREN_LABELS.addFormTitle}</h3>

	<FormField
		label={SETUP_CHILDREN_LABELS.nicknameLabel}
		name="nickname"
		required
		placeholder={SETUP_CHILDREN_LABELS.nicknamePlaceholder}
	/>

	<FormField
		label={birthDateInput ? SETUP_CHILDREN_LABELS.ageLabelAutoCalc : SETUP_CHILDREN_LABELS.ageLabel}
		type="number"
		name="age"
		min={0}
		max={18}
		required={!birthDateInput}
		disabled={!!birthDateInput}
		bind:value={ageInput}
		hint={autoUiMode ? SETUP_CHILDREN_LABELS.autoUiModeHint(autoUiLabel) : undefined}
	/>

	<BirthdayInput
		label={SETUP_CHILDREN_LABELS.birthdayLabel}
		name="birthDate"
		id="setup-birthDate"
		bind:value={birthDateInput}
		hint={SETUP_CHILDREN_LABELS.birthdayHint}
	/>

	<div>
		<label for="theme" class="block text-sm font-medium text-[var(--color-text-secondary)] mb-1">{SETUP_CHILDREN_LABELS.themeColorLabel}</label>
		<div class="grid grid-cols-2 gap-2">
			<label class="theme-option">
				<input type="radio" name="theme" value="pink" checked class="sr-only peer" />
				<div class="theme-card theme-card--pink">
					<span class="text-2xl">👧</span>
					<span class="text-sm font-medium text-[var(--color-text)]">{SETUP_CHILDREN_LABELS.themePink}</span>
				</div>
			</label>
			<label class="theme-option">
				<input type="radio" name="theme" value="blue" class="sr-only peer" />
				<div class="theme-card theme-card--blue">
					<span class="text-2xl">👦</span>
					<span class="text-sm font-medium text-[var(--color-text)]">{SETUP_CHILDREN_LABELS.themeBlue}</span>
				</div>
			</label>
		</div>
	</div>

	<Button type="submit" variant="success" size="md" disabled={submitting} class="w-full">
		{submitting ? SETUP_CHILDREN_LABELS.submittingLabel : SETUP_CHILDREN_LABELS.addButton}
	</Button>
</form>

<!-- Next step button -->
{#if data.children.length > 0}
	<form method="POST" action="?/next">
		<Button type="submit" variant="primary" size="md" class="w-full">{SETUP_CHILDREN_LABELS.nextButton}</Button>
	</form>
{/if}

<!-- Escape hatch: セットアップに誤リダイレクトされた場合の脱出用 -->
<!-- #2821: 離脱先を / でなく /switch に固定。/ は子供 1 人だと child home に自動 redirect され -->
<!-- 親向けの SetupResumeBanner が見えず AC1 の first-view 視認が壊れる。/switch は親向けの子供選択 -->
<!-- 画面で、残りの初期設定 step を案内する resume バナーを先頭に出す。詳細は SetupResumeBanner.svelte。 -->
<div class="mt-4 text-center space-y-2">
	<!-- #4696: 全削除の直後もここに来る (子供 0 人 = セットアップ必須)。バックアップを持っている人が -->
	<!-- ダミーの子供を作らずに戻せるよう、復元画面への導線を出す。 -->
	<p>
		<a
			href={resolve('admin/settings/data')}
			class="text-sm text-[var(--color-text-link)] underline"
			data-testid="setup-restore-link"
		>{SETUP_CHILDREN_LABELS.restoreFromBackup}</a>
	</p>
	{#if data.canReturnHome}
		<p>
			<a
				href={resolve('switch')}
				class="text-sm text-[var(--color-text-muted)] underline hover:text-[var(--color-text-link)]"
				data-testid="setup-skip-link"
			>{SETUP_CHILDREN_LABELS.backToHome}</a>
		</p>
	{/if}
</div>

<style>
	.theme-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		padding: 12px 8px;
		border: 2px solid var(--color-neutral-200);
		border-radius: 12px;
		cursor: pointer;
		transition: all 0.15s;
	}

	.theme-card:hover {
		border-color: var(--color-neutral-300);
	}

	:global(.peer:checked) ~ .theme-card--pink {
		border-color: var(--color-pink-400);
		background-color: var(--color-pink-50);
	}

	:global(.peer:checked) ~ .theme-card--blue {
		border-color: var(--color-blue-400);
		background-color: var(--color-blue-50);
	}
</style>
