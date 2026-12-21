<script lang="ts">
import { PIN_LENGTH } from '#lib/domain/constants/oyakagi.ts';
import { PARENT_LOGIN_LABELS } from '#lib/domain/labels.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import Logo from '#lib/ui/components/Logo.svelte';
import NumPad from '#lib/ui/components/NumPad.svelte';

let { form } = $props();

let pin = $state('');
let loading = $state(false);
let formEl: HTMLFormElement | undefined = $state();

function handleInput(digit: string) {
	if (pin.length < PIN_LENGTH) {
		pin += digit;
	}
}

function handleDelete() {
	pin = pin.slice(0, -1);
}

function handleSubmit() {
	if (pin.length === PIN_LENGTH && formEl) {
		formEl.requestSubmit();
	}
}
</script>

<div data-theme="admin" class="min-h-dvh flex flex-col items-center justify-center bg-gradient-to-b from-[var(--color-brand-100)] to-[var(--color-brand-200)] p-4 relative">
	<!-- もどるボタン -->
	<a href="/switch" class="absolute top-4 left-4 text-[var(--color-text-muted)] text-sm no-underline px-3 py-2 rounded-[var(--radius-sm)] transition-colors hover:bg-black/5">
		← {PARENT_LOGIN_LABELS.backLink}
	</a>

	<div class="text-center mb-8">
		<Logo variant="symbol" size={56} />
		<h1 class="text-[1.375rem] font-bold text-[var(--color-text)] leading-relaxed m-0">
			{PARENT_LOGIN_LABELS.pageTitle}<br />{PARENT_LOGIN_LABELS.pageTitleLine2}
		</h1>
		<p class="text-sm text-[var(--color-text-muted)] mt-3 leading-relaxed">
			{PARENT_LOGIN_LABELS.pageDescLine1}<br />
			{PARENT_LOGIN_LABELS.pageDescLine2}
		</p>
	</div>

	{#if form?.error}
		<div class="mb-4 px-4 py-3 bg-[var(--color-feedback-error-bg-strong)] text-[var(--color-feedback-error-text)] rounded-[var(--radius-md)] text-sm font-medium">
			{form.error}
		</div>
	{/if}

	<form
		method="POST"
		bind:this={formEl}
		use:enhance={() => {
			loading = true;
			return async ({ update }) => {
				loading = false;
				pin = '';
				await update();
			};
		}}
		class="w-full max-w-[320px] mx-auto"
	>
		<input type="hidden" name="pin" value={pin} />

		<!-- ドット表示 -->
		<div class="flex justify-center gap-3 mb-8" aria-label={PARENT_LOGIN_LABELS.pinInputAriaLabel}>
			{#each Array(PIN_LENGTH) as _, i}
				<div
					class="w-4 h-4 rounded-full transition-all duration-200
						{i < pin.length ? 'bg-[var(--color-brand-600)] scale-110' : 'bg-[var(--color-neutral-300)]'}"
				></div>
			{/each}
		</div>

		<NumPad
			onInput={handleInput}
			onDelete={handleDelete}
			onSubmit={handleSubmit}
			disabled={loading}
		/>
	</form>
</div>
