<!--
	#3499: 活動編集フォーム (seed-once $state を安全に保つための component 分割)。

	編集欄の $state は props.activity から「component 初期化時に一度だけ」seed する。
	page component が remount されず data prop だけ更新される経路 (SvelteKit の component
	再利用 / invalidateAll / shallow routing — remount 有無は version 依存の実装詳細) では、
	seed-once $state を +page.svelte に直接置くと古い activity のフォーム値が残る stale
	form になる (#3498 QM adversarial 検出)。本 component は親 (+page.svelte) が
	`{#key data.activity.id}` で必ず remount するため、seed-once が activity 単位で常に
	正しく再実行される。

	lint 方針 (#3499 AC3): `svelte-ignore state_referenced_locally` の行単位恒久化は
	「親が {#key} で remount を保証している seed-once form」に限り許容する。guard なしの
	+page.svelte 直置き seed-once に対する ignore 追加は不可 (将来 reactivity 要件を
	silent 化するため)。
-->
<script lang="ts">
import { joinIcon, splitIcon } from '#lib/domain/icon-utils.ts';
import type { CategoryId } from '#lib/domain/ids.ts';
import {
	ACTIVITY_FORM_LABELS as L,
	ACTIVITY_PRIORITY_FORM_LABELS as P,
} from '#lib/domain/labels.ts';
import type { ActivityItem } from '#lib/features/admin/components/activity-types.ts';
import {
	DAILY_LIMIT_OPTIONS,
	SUB_ICON_PRESETS,
} from '#lib/features/admin/components/activity-types.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import CompoundIcon from '#lib/ui/components/CompoundIcon.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import NativeSelect from '#lib/ui/primitives/NativeSelect.svelte';

let {
	activity,
	categoryDefs,
}: {
	activity: ActivityItem;
	categoryDefs: ReadonlyArray<{ id: CategoryId; name: string }>;
} = $props();

// svelte-ignore state_referenced_locally
const parsed = splitIcon(activity.icon);

// svelte-ignore state_referenced_locally
let editName = $state(activity.name);
// svelte-ignore state_referenced_locally
let editCategoryId = $state(activity.categoryId);
let editMainIcon = $state(parsed.main);
let editSubIcon = $state(parsed.sub ?? '');
const editIcon = $derived(joinIcon(editMainIcon, editSubIcon || null));
// svelte-ignore state_referenced_locally
let editPoints = $state(activity.basePoints);
// #2362 PR-3 Phase 7b-2c: ChildActivity は ageMin/ageMax を持たないため空初期化。
// per-child instance 移行後は年齢 filter 概念が消えるため、edit UI 上は空入力 = 制限なし扱い。
// Phase 7b-2d 以降で UI から age 入力欄を撤去予定。
let editAgeMin = $state('');
let editAgeMax = $state('');
// svelte-ignore state_referenced_locally
let editDailyLimit = $state<string>(activity.dailyLimit != null ? String(activity.dailyLimit) : '');
// svelte-ignore state_referenced_locally
let editNameKana = $state(activity.nameKana ?? '');
// svelte-ignore state_referenced_locally
let editNameKanji = $state(activity.nameKanji ?? '');
// svelte-ignore state_referenced_locally
let editTriggerHint = $state(activity.triggerHint ?? '');
// #1756 (#1709-B): must トグル
// svelte-ignore state_referenced_locally
let editIsMust = $state(activity.priority === 'must');
let saving = $state(false);
</script>

<Card padding="md">
	{#snippet children()}
	<form
		method="POST"
		action="?/save"
		use:enhance={() => {
			saving = true;
			return async ({ update }) => {
				await update();
				saving = false;
			};
		}}
		class="space-y-4"
	>
		<!-- #1756 (#1709-B): 「今日のおやくそく」トグル — must / optional 切替 -->
		<div
			class="rounded-md border border-[var(--color-border-warning)] bg-[var(--color-feedback-warning-bg)] p-3 space-y-1"
			data-testid="must-toggle-section"
		>
			<label class="flex items-start gap-2 cursor-pointer">
				<input
					type="checkbox"
					name="priority"
					value="must"
					bind:checked={editIsMust}
					class="mt-1 size-4 cursor-pointer accent-[var(--color-warning)]"
					data-testid="must-toggle-checkbox"
				/>
				<div class="flex-1">
					<span class="font-bold text-sm text-[var(--color-feedback-warning-text)]">
						{P.toggleLabel}
					</span>
					<p class="text-xs text-[var(--color-text-warm-muted)] mt-1 leading-relaxed">
						{P.toggleHint}
					</p>
				</div>
			</label>
		</div>

		<!-- 名前 -->
		<FormField label={L.editNameLabel} type="text" name="name" bind:value={editName} required />

		<!-- アイコン -->
		<div>
			<span class="block text-xs font-bold text-[var(--color-text-muted)] mb-1">{L.editIconLabel}</span>
			<div class="flex gap-1 items-center">
				<input type="text" class="w-10 px-1 py-1.5 border rounded text-sm text-center"
					value={editMainIcon}
					oninput={(e) => { const v = (e.target as HTMLInputElement).value; if (v) editMainIcon = v; }}
				/>
				<span class="text-xs text-[var(--color-text-disabled)]">{L.editIconJoiner}</span>
				<input type="text" class="w-10 px-1 py-1.5 border rounded text-sm text-center" placeholder={L.editIconSubPlaceholder}
					value={editSubIcon}
					oninput={(e) => { editSubIcon = (e.target as HTMLInputElement).value; }}
				/>
				<CompoundIcon icon={editIcon} size="md" />
			</div>
			<div class="flex flex-wrap gap-0.5 mt-1">
				<button type="button" class="w-7 h-7 rounded text-xs flex items-center justify-center {editSubIcon === '' ? 'bg-[var(--color-brand-100)]' : 'bg-[var(--color-surface-muted)] hover:bg-[var(--color-neutral-100)]'}" onclick={() => editSubIcon = ''}>{L.subIconNoneOption}</button>
				{#each SUB_ICON_PRESETS.slice(0, 8) as ic}
					<button type="button" class="w-7 h-7 rounded text-sm flex items-center justify-center {editSubIcon === ic ? 'bg-[var(--color-brand-100)]' : 'bg-[var(--color-surface-muted)] hover:bg-[var(--color-neutral-100)]'}" onclick={() => editSubIcon = ic}>{ic}</button>
				{/each}
			</div>
			<input type="hidden" name="icon" value={editIcon} />
		</div>

		<!-- カテゴリ + ポイント -->
		<div class="grid grid-cols-2 gap-2">
			<NativeSelect
				name="categoryId"
				label={L.categoryLabel}
				bind:value={editCategoryId}
				options={categoryDefs.map((catDef) => ({ value: catDef.id, label: catDef.name }))}
			/>
			<FormField label={L.editPointsLabel} type="number" name="basePoints" bind:value={editPoints} min="1" max="100" />
		</div>

		<!-- 年齢 -->
		<div class="grid grid-cols-2 gap-2">
			<FormField label={L.editAgeMinLabel} type="number" name="ageMin" bind:value={editAgeMin} min="0" max="18" placeholder={L.editAgePlaceholderNone} />
			<FormField label={L.editAgeMaxLabel} type="number" name="ageMax" bind:value={editAgeMax} min="0" max="18" placeholder={L.editAgePlaceholderNone} />
		</div>

		<!-- 1日の制限 -->
		<div>
			<span class="block text-xs font-bold text-[var(--color-text-muted)] mb-1">{L.dailyLimitLabel}</span>
			<div class="flex gap-1">
				{#each DAILY_LIMIT_OPTIONS as opt}
					<Button
						type="button"
						variant={editDailyLimit === opt.val ? 'primary' : 'ghost'}
						size="sm"
						class={editDailyLimit === opt.val
							? 'flex-1'
							: 'flex-1 bg-[var(--color-neutral-100)] text-[var(--color-text-muted)] hover:bg-[var(--color-neutral-200)]'}
						onclick={() => editDailyLimit = opt.val}
					>
						{opt.label}
					</Button>
				{/each}
			</div>
			<input type="hidden" name="dailyLimit" value={editDailyLimit} />
		</div>

		<!-- かな・漢字 -->
		<div class="grid grid-cols-2 gap-2">
			<FormField label={L.editNameKanaLabel} type="text" name="nameKana" bind:value={editNameKana} maxlength={50} placeholder={L.editKanaPlaceholderOptional} />
			<FormField label={L.editNameKanjiLabel} type="text" name="nameKanji" bind:value={editNameKanji} maxlength={50} placeholder={L.editKanaPlaceholderOptional} />
		</div>

		<!-- トリガーヒント -->
		<FormField label={L.editTriggerHintLabel} type="text" name="triggerHint" bind:value={editTriggerHint} maxlength={30} placeholder={L.editTriggerHintPlaceholder} hint={L.editTriggerHintNote} />

		<div class="flex gap-2 pt-2">
			<Button type="submit" variant="primary" size="md" class="flex-1" disabled={saving} data-testid="activity-edit-save">
				{P.editSaveButton}
			</Button>
			<a
				href="/admin/activities"
				class="px-4 py-2 rounded-lg font-bold text-sm bg-[var(--color-neutral-100)] text-[var(--color-text-muted)] hover:bg-[var(--color-neutral-200)] transition-colors flex items-center"
			>
				{P.editBackButton}
			</a>
		</div>
	</form>
	{/snippet}
</Card>
