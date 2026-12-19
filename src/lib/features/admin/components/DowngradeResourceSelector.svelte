<script lang="ts">
import type { DowngradePreview } from '#lib/domain/downgrade-types.ts';
import type { ActivityId, ChildId } from '#lib/domain/ids.ts';
import {
	getAgeTierLabel,
	getPlanLabel,
	DOWNGRADE_RESOURCE_SELECTOR_LABELS as L,
} from '#lib/domain/labels.ts';
import Alert from '#lib/ui/primitives/Alert.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import Dialog from '#lib/ui/primitives/Dialog.svelte';

let {
	open = $bindable(false),
	preview,
	loading = false,
	error = null,
	onConfirm,
	onCancel,
}: {
	open: boolean;
	preview: DowngradePreview | null;
	loading?: boolean;
	error?: string | null;
	onConfirm: (selection: {
		childIds: ChildId[];
		activityIds: ActivityId[];
		checklistTemplateIds: string[];
	}) => void;
	onCancel: () => void;
} = $props();

// 選択状態: アーカイブ「する」リソースの ID セット
let archiveChildIds = $state(new Set<ChildId>());
let archiveActivityIds = $state(new Set<ActivityId>());
let archiveChecklistIds = $state(new Set<string>());

// プレビューが変わったら選択をリセット
$effect(() => {
	if (preview) {
		archiveChildIds = new Set<ChildId>();
		archiveActivityIds = new Set<ActivityId>();
		archiveChecklistIds = new Set<string>();
	}
});

// 選択数のバリデーション
const childSelectionValid = $derived(() => {
	if (!preview || preview.children.excess === 0) return true;
	return archiveChildIds.size >= preview.children.excess;
});

const activitySelectionValid = $derived(() => {
	if (!preview || preview.activities.excess === 0) return true;
	return archiveActivityIds.size >= preview.activities.excess;
});

const checklistSelectionValid = $derived(() => {
	if (!preview || preview.checklistTemplates.excessByChild.length === 0) return true;
	for (const item of preview.checklistTemplates.excessByChild) {
		const archivedForChild = [...archiveChecklistIds].filter((id) =>
			preview.checklistTemplates.current.some((t) => t.id === id && t.childId === item.childId),
		).length;
		if (archivedForChild < item.excess) return false;
	}
	return true;
});

const allValid = $derived(
	childSelectionValid() && activitySelectionValid() && checklistSelectionValid(),
);

function toggleChild(id: ChildId) {
	const next = new Set(archiveChildIds);
	if (next.has(id)) {
		next.delete(id);
	} else {
		next.add(id);
	}
	archiveChildIds = next;
}

function toggleActivity(id: ActivityId) {
	const next = new Set(archiveActivityIds);
	if (next.has(id)) {
		next.delete(id);
	} else {
		next.add(id);
	}
	archiveActivityIds = next;
}

function toggleChecklist(id: string) {
	const next = new Set(archiveChecklistIds);
	if (next.has(id)) {
		next.delete(id);
	} else {
		next.add(id);
	}
	archiveChecklistIds = next;
}

function handleConfirm() {
	onConfirm({
		childIds: [...archiveChildIds],
		activityIds: [...archiveActivityIds],
		checklistTemplateIds: [...archiveChecklistIds],
	});
}
</script>

<Dialog
	bind:open
	title={L.dialogTitle}
	testid="downgrade-resource-selector"
	onOpenChange={(details) => {
		// × / Esc / 外側クリックで閉じた場合も「選ばずに閉じた」を caller に伝える。
		// 伝えないと解約フロー側の selectionResolved が立たず、送信のたびに同じダイアログが
		// 開き直して解約を完了できない (cancel/+page.svelte:383-388 が避けようとした状態)。
		if (!details.open) onCancel();
	}}
>
	{#snippet children()}
	{#if preview}
		<div class="space-y-4 text-sm" data-testid="downgrade-preview-content">
			<!-- ターゲットプラン表示 -->
			<div class="rounded-lg bg-[var(--color-surface-muted)] p-3">
				<p class="text-[var(--color-text-secondary)] font-medium">
					{getPlanLabel(preview.targetTier)}{L.targetTierSuffix}
				</p>
			</div>

			<!--
			  履歴保持期間の短縮警告 (#4530: caller は超過が無くてもこの状態でダイアログを開く)。

			  #4545: 本ダイアログで唯一**不可逆**な告知 (保持期間を超えた記録は物理削除され、
			  再契約でも戻らない) なので、
			    - 超過リソースの選択 UI と確定ボタンより**前** = ダイアログ上部に置き、
			      スクロールせずに読める位置を保つ (旧実装は超過ありの分岐でチェックボックス
			      一覧をすべて挟んだ後に置いており、素の viewport では見えなかった)
			    - `hasExcess` の有無で位置が変わらないよう 1 箇所に統合する (旧実装は 2 箇所重複)
			    - `variant="danger"` (role="alert") で出す。アーカイブ (復元可能) 側の警告は
			      warning のままにして、可逆 / 不可逆を視覚的にも支援技術的にも区別する
			  縦順は stories の play 関数が assert する (警告を下へ戻すと落ちる)。
			-->
			{#if preview.retentionChange.willLoseHistory}
				<Alert variant="danger" data-testid="downgrade-retention-warning">
					{#snippet children()}
					<p>
						{L.retentionWarning(
							preview.retentionChange.currentDays,
							preview.retentionChange.targetDays,
						)}
					</p>
					{/snippet}
				</Alert>
			{/if}

			{#if preview.hasExcess}
				<!-- 超過警告 -->
				<Alert variant="warning">
					{#snippet children()}
					<p class="font-semibold">
						{L.excessTitlePrefix}{getPlanLabel(preview.targetTier)}{L.excessTitleSuffix}
					</p>
					<p class="mt-1">
						{L.excessGuide}
					</p>
					{/snippet}
				</Alert>

				<!-- 子供の選択 -->
				{#if preview.children.excess > 0}
					<Card variant="default" padding="md">
						{#snippet children()}
						<h4 class="font-semibold text-[var(--color-text-primary)] mb-2">
							{L.childrenSectionTitle(preview.children.current.length, preview.children.max)}
						</h4>
						<p class="text-xs text-[var(--color-text-muted)] mb-3">
							{L.childrenSectionGuide(preview.children.excess, archiveChildIds.size)}
						</p>
						<div class="space-y-2" data-testid="downgrade-child-list">
							{#each preview.children.current as child (child.id)}
								<label
									class="flex items-center gap-3 p-2 rounded-lg border cursor-pointer transition-colors {archiveChildIds.has(child.id) ? 'border-[var(--color-action-danger)] bg-[var(--color-feedback-error-bg)]' : 'border-[var(--color-border-default)] hover:border-[var(--color-border-strong)]'}"
									data-testid="downgrade-child-item-{child.id}"
								>
									<input
										type="checkbox"
										checked={archiveChildIds.has(child.id)}
										onchange={() => toggleChild(child.id)}
										class="w-4 h-4 shrink-0 accent-[var(--color-action-danger)]"
									/>
									<div>
										<span class="font-medium text-[var(--color-text-primary)]">{child.name}</span>
										<span class="text-xs text-[var(--color-text-muted)] ml-1">({getAgeTierLabel(child.uiMode)})</span>
									</div>
									{#if archiveChildIds.has(child.id)}
										<span class="ml-auto text-xs text-[var(--color-feedback-error-text)]">{L.archiveLabel}</span>
									{:else}
										<span class="ml-auto text-xs text-[var(--color-text-tertiary)]">{L.keepLabel}</span>
									{/if}
								</label>
							{/each}
						</div>
						{#if !childSelectionValid()}
							<p class="text-xs text-[var(--color-feedback-error-text)] mt-2">
								{L.childRemainingHint(preview.children.excess - archiveChildIds.size)}
							</p>
						{/if}
						{/snippet}
					</Card>
				{/if}

				<!-- 活動の選択 -->
				{#if preview.activities.excess > 0}
					<Card variant="default" padding="md">
						{#snippet children()}
						<h4 class="font-semibold text-[var(--color-text-primary)] mb-2">
							{L.activitiesSectionTitle(preview.activities.current.length, preview.activities.max)}
						</h4>
						<p class="text-xs text-[var(--color-text-muted)] mb-3">
							{L.activitiesSectionGuide(preview.activities.excess, archiveActivityIds.size)}
						</p>
						<div class="space-y-2" data-testid="downgrade-activity-list">
							{#each preview.activities.current as activity (activity.id)}
								<label
									class="flex items-center gap-3 p-2 rounded-lg border cursor-pointer transition-colors {archiveActivityIds.has(activity.id) ? 'border-[var(--color-action-danger)] bg-[var(--color-feedback-error-bg)]' : 'border-[var(--color-border-default)] hover:border-[var(--color-border-strong)]'}"
									data-testid="downgrade-activity-item-{activity.id}"
								>
									<input
										type="checkbox"
										checked={archiveActivityIds.has(activity.id)}
										onchange={() => toggleActivity(activity.id)}
										class="w-4 h-4 shrink-0 accent-[var(--color-action-danger)]"
									/>
									<span class="text-base">{activity.icon}</span>
									<span class="font-medium text-[var(--color-text-primary)]">{activity.name}</span>
									{#if archiveActivityIds.has(activity.id)}
										<span class="ml-auto text-xs text-[var(--color-feedback-error-text)]">{L.archiveLabel}</span>
									{:else}
										<span class="ml-auto text-xs text-[var(--color-text-tertiary)]">{L.keepLabel}</span>
									{/if}
								</label>
							{/each}
						</div>
						{#if !activitySelectionValid()}
							<p class="text-xs text-[var(--color-feedback-error-text)] mt-2">
								{L.activityRemainingHint(preview.activities.excess - archiveActivityIds.size)}
							</p>
						{/if}
						{/snippet}
					</Card>
				{/if}

				<!-- チェックリストテンプレートの選択 -->
				{#if preview.checklistTemplates.excessByChild.length > 0}
					<Card variant="default" padding="md">
						{#snippet children()}
						<h4 class="font-semibold text-[var(--color-text-primary)] mb-2">
							{L.checklistsSectionTitle(preview.checklistTemplates.maxPerChild)}
						</h4>
						{#each preview.checklistTemplates.excessByChild as childExcess (childExcess.childId)}
							{@const childTemplates = preview.checklistTemplates.current.filter(t => t.childId === childExcess.childId)}
							{@const archivedCount = [...archiveChecklistIds].filter(id => childTemplates.some(t => t.id === id)).length}
							<div class="mb-3">
								<p class="text-xs text-[var(--color-text-muted)] mb-2">
									{L.checklistsChildGuide(childExcess.childName, childExcess.excess, archivedCount)}
								</p>
								<div class="space-y-2" data-testid="downgrade-checklist-list-{childExcess.childId}">
									{#each childTemplates as template (template.id)}
										<label
											class="flex items-center gap-3 p-2 rounded-lg border cursor-pointer transition-colors {archiveChecklistIds.has(template.id) ? 'border-[var(--color-action-danger)] bg-[var(--color-feedback-error-bg)]' : 'border-[var(--color-border-default)] hover:border-[var(--color-border-strong)]'}"
										>
											<input
												type="checkbox"
												checked={archiveChecklistIds.has(template.id)}
												onchange={() => toggleChecklist(template.id)}
												class="w-4 h-4 shrink-0 accent-[var(--color-action-danger)]"
											/>
											<span class="font-medium text-[var(--color-text-primary)]">{template.name}</span>
											{#if archiveChecklistIds.has(template.id)}
												<span class="ml-auto text-xs text-[var(--color-feedback-error-text)]">{L.archiveLabel}</span>
											{:else}
												<span class="ml-auto text-xs text-[var(--color-text-tertiary)]">{L.keepLabel}</span>
											{/if}
										</label>
									{/each}
								</div>
							</div>
						{/each}
						{/snippet}
					</Card>
				{/if}

				<!-- アップグレードで復元可能の説明 -->
				<Alert variant="info">
					{#snippet children()}
					<p>
						{L.restoreNote}
					</p>
					{/snippet}
				</Alert>
			{/if}

			{#if error}
				<Alert variant="danger">
					{#snippet children()}
					{error}
					{/snippet}
				</Alert>
			{/if}
		</div>

		<!-- アクションボタン -->
		<div class="mt-4 flex justify-end gap-2">
			<Button
				type="button"
				variant="secondary"
				size="md"
				disabled={loading}
				onclick={onCancel}
			>
				{L.cancelButton}
			</Button>
			{#if preview.hasExcess}
				<Button
					type="button"
					variant="primary"
					size="md"
					disabled={loading || !allValid}
					data-testid="downgrade-confirm-button"
					onclick={handleConfirm}
				>
					{loading ? L.archivingLabel : L.archiveAndProceedButton}
				</Button>
			{:else}
				<Button
					type="button"
					variant="primary"
					size="md"
					disabled={loading}
					data-testid="downgrade-confirm-button"
					onclick={handleConfirm}
				>
					{loading ? L.processingLabel : L.proceedButton}
				</Button>
			{/if}
		</div>
	{:else}
		<div class="flex items-center justify-center py-8">
			<p class="text-sm text-[var(--color-text-muted)]">{L.loadingLabel}</p>
		</div>
	{/if}
	{/snippet}
</Dialog>
