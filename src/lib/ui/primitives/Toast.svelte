<script lang="ts" module>
import { reconcileToastStack, type ToastItem } from '#lib/ui/toast-stack.ts';

let toasts = $state<ToastItem[]>([]);
let nextId = 0;

export function showToast(
	title: string,
	description?: string,
	type: 'success' | 'error' | 'info' = 'success',
) {
	const id = nextId++;
	// #3225: dedup (同一 Toast を多重表示しない) + stack-cap (非自動消滅 error が UI を覆うのを防ぐ)。
	const before = toasts;
	toasts = reconcileToastStack(toasts, { id, title, description, type });
	// dedup された場合は参照が変わらない → タイマーも張らない (既存 Toast が表示中)。
	if (toasts === before) return;
	// #3218 (EPIC #3217): error は自動消滅させず手動閉じ (× ボタン) のみ。
	//   WCAG 2.2.1 Timing Adjustable — 修正を要するエラーをタイマーで消すと情報が失われる。
	//   success / info は role="status"(polite) + 3 秒自動消滅 (操作不要・軽微通知)。
	if (type !== 'error') {
		setTimeout(() => {
			toasts = toasts.filter((t) => t.id !== id);
		}, 3000);
	}
}
</script>

<script lang="ts">
	import { UI_PRIMITIVES_LABELS } from '#lib/domain/labels.ts';

	function dismiss(id: number) {
		toasts = toasts.filter((t) => t.id !== id);
	}
</script>

{#if toasts.length > 0}
	<div class="fixed top-4 left-1/2 -translate-x-1/2 z-[60] flex flex-col gap-2 w-80">
		{#each toasts as toast (toast.id)}
			<div
				class="bg-white shadow-lg rounded-[var(--radius-md)] px-[var(--sp-md)] py-[var(--sp-sm)] flex items-center gap-[var(--sp-sm)] border-l-4 animate-bounce-in
					{toast.type === 'success' ? 'border-l-[var(--color-success)]' : ''}
					{toast.type === 'error' ? 'border-l-[var(--color-danger)]' : ''}
					{toast.type === 'info' ? 'border-l-[var(--theme-primary)]' : ''}"
				role={toast.type === 'error' ? 'alert' : 'status'}
				aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
			>
				<div class="flex-1">
					<p class="font-bold text-sm">{toast.title}</p>
					{#if toast.description}
						<p class="text-xs text-[var(--color-text-muted)]">{toast.description}</p>
					{/if}
				</div>
				<button
					class="tap-target w-8 h-8 flex items-center justify-center rounded-[var(--radius-full)] text-[var(--color-text-muted)] hover:bg-black/5"
					aria-label={UI_PRIMITIVES_LABELS.closeAriaLabel}
					onclick={() => dismiss(toast.id)}
				>
					✕
				</button>
			</div>
		{/each}
	</div>
{/if}
