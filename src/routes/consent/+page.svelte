<script lang="ts">
import { APP_LABELS, CONSENT_LABELS } from '#lib/domain/labels.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import Logo from '#lib/ui/components/Logo.svelte';
import Alert from '#lib/ui/primitives/Alert.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import { resolve } from '$app/paths';

let { data, form } = $props();
let agreedTerms = $state(false);
let agreedPrivacy = $state(false);
let agreedCrossBorder = $state(false);
let loading = $state(false);

// 送信可能かの判定（ユーザーに明確なフィードバックを出すため derived で算出）
const needsTerms = $derived(!data.termsAccepted);
const needsPrivacy = $derived(!data.privacyAccepted);
const needsCrossBorder = $derived(!data.crossBorderAccepted);
const canSubmit = $derived(
	!loading &&
		(!needsTerms || agreedTerms) &&
		(!needsPrivacy || agreedPrivacy) &&
		(!needsCrossBorder || agreedCrossBorder),
);
const submitBlockReason = $derived.by(() => {
	if (loading) return '';
	if (needsTerms && !agreedTerms) return CONSENT_LABELS.errors.termsRequired;
	if (needsPrivacy && !agreedPrivacy) return CONSENT_LABELS.errors.privacyRequired;
	if (needsCrossBorder && !agreedCrossBorder) return CONSENT_LABELS.errors.crossBorderRequired;
	return '';
});

// #4497: 「前回同意 → 最新」は文書ごとに出す。旧実装は利用規約の version 固定だったため、
// プライバシーポリシーだけを改定したときに「2026-04-28 → 2026-04-28」と嘘を表示していた。
const previousConsentLines = $derived(
	[
		{
			name: CONSENT_LABELS.termsSectionTitle,
			previous: data.previousTermsVersion,
			latest: data.currentTermsVersion,
		},
		{
			name: CONSENT_LABELS.privacySectionTitle,
			previous: data.previousPrivacyVersion,
			latest: data.currentPrivacyVersion,
		},
		{
			name: CONSENT_LABELS.crossBorderSectionTitle,
			previous: data.previousCrossBorderVersion,
			latest: data.currentCrossBorderVersion,
		},
	] // 前回と最新が同じ文書（今回同意し直す必要がない文書）は行に出さない
		.filter((line) => line.previous !== line.latest)
		.map((line) =>
			CONSENT_LABELS.previousConsentLine(
				line.name,
				line.previous ?? CONSENT_LABELS.previousConsentNone,
				line.latest,
			),
		),
);
</script>

<svelte:head>
	<title>{data.hasExistingConsent ? CONSENT_LABELS.titleUpdated : CONSENT_LABELS.titleNew}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<!--
	#589: レイアウト修正 — ボタンが viewport 外に出る問題を修正。
	- flex flex-col min-h-dvh で縦積みの上下分割
	- ヘッダー/フォームはスクロール可能領域
	- ボタンは sticky で常に画面下端に固定
-->
<div class="consent-page min-h-dvh flex flex-col" data-testid="consent-page">
	<div class="flex-1 flex items-start justify-center px-4 py-6 overflow-y-auto">
		<Card padding="none" class="w-full max-w-[480px] px-6 py-8 shadow-[0_20px_60px_rgba(0,0,0,0.15)]">
			{#snippet children()}
				<div class="text-center mb-6">
					<Logo variant="symbol" size={48} />
					{#if data.hasExistingConsent}
					<h1 class="text-lg font-bold text-[var(--color-text)] mt-2 mb-1" data-testid="consent-heading">{CONSENT_LABELS.headingUpdated}</h1>
					<p class="text-sm text-[var(--color-text-muted)]">
						{CONSENT_LABELS.descUpdated}
					</p>
						{#if previousConsentLines.length > 0}
						<div class="text-xs text-[var(--color-text-tertiary)] mt-2" data-testid="consent-previous-versions">
								<p>{CONSENT_LABELS.previousConsentHeading}</p>
								{#each previousConsentLines as line (line)}
									<p>{line}</p>
								{/each}
							</div>
						{/if}
					{:else}
					<h1 class="text-lg font-bold text-[var(--color-text)] mt-2 mb-1" data-testid="consent-heading">{CONSENT_LABELS.headingNew}</h1>
					<p class="text-sm text-[var(--color-text-muted)]">
						{CONSENT_LABELS.descNew}
					</p>
					{/if}
				</div>

				{#if form?.error}
					<Alert variant="danger" message={form.error} class="mb-4" />
				{/if}

				<form
					id="consent-form"
					method="POST"
					use:enhance={() => {
						loading = true;
						return async ({ update }) => {
							loading = false;
							await update();
						};
					}}
					class="flex flex-col gap-5"
				>
					{#if !data.termsAccepted}
					<div class="p-4 border border-[var(--color-border-default)] rounded-[var(--radius-sm)]">
						<h2 class="text-base font-semibold text-[var(--color-text)] mb-1">{CONSENT_LABELS.termsSectionTitle}</h2>
						<p class="text-xs text-[var(--color-text-tertiary)] mb-2">{CONSENT_LABELS.termsVersionPrefix}{data.currentTermsVersion}</p>
							<a
								href="https://www.ganbari-quest.com/terms.html"
								target="_blank"
								rel="noopener"
								class="text-sm text-[var(--color-text-link)] inline-block mb-3"
							>{CONSENT_LABELS.termsReadLink}</a>
							<FormField label="">
								{#snippet children()}
								<label class="flex items-start gap-2 cursor-pointer text-sm text-[var(--color-text-primary)]">
										<input
											type="checkbox"
											name="agreedTerms"
											bind:checked={agreedTerms}
											data-testid="consent-terms-checkbox"
											class="mt-0.5 w-[18px] h-[18px] shrink-0 accent-[var(--color-action-primary)]"
										/>
									<span>
										{CONSENT_LABELS.termsCheckLabel}
									</span>
									</label>
								{/snippet}
							</FormField>
						</div>
					{:else}
						<input type="hidden" name="agreedTerms" value="on" />
					{/if}

					{#if !data.privacyAccepted}
					<div class="p-4 border border-[var(--color-border-default)] rounded-[var(--radius-sm)]">
						<h2 class="text-base font-semibold text-[var(--color-text)] mb-1">{CONSENT_LABELS.privacySectionTitle}</h2>
						<p class="text-xs text-[var(--color-text-tertiary)] mb-2">{CONSENT_LABELS.privacyVersionPrefix}{data.currentPrivacyVersion}</p>
							<a
								href="https://www.ganbari-quest.com/privacy.html"
								target="_blank"
								rel="noopener"
								class="text-sm text-[var(--color-text-link)] inline-block mb-3"
							>{CONSENT_LABELS.privacyReadLink}</a>
							<FormField label="">
								{#snippet children()}
								<label class="flex items-start gap-2 cursor-pointer text-sm text-[var(--color-text-primary)]">
										<input
											type="checkbox"
											name="agreedPrivacy"
											bind:checked={agreedPrivacy}
											data-testid="consent-privacy-checkbox"
											class="mt-0.5 w-[18px] h-[18px] shrink-0 accent-[var(--color-action-primary)]"
										/>
									<span>
										{CONSENT_LABELS.privacyCheckLabel}
									</span>
									</label>
								{/snippet}
							</FormField>
						</div>
					{:else}
						<input type="hidden" name="agreedPrivacy" value="on" />
					{/if}

					<!--
					#4497: 越境移転同意 (個人情報保護法 §28)。
					Google OAuth 経由の登録は signup フォームを通らないため、この画面が唯一の取得点。
					提供情報 (移転先国 / 当該国の個人情報保護制度 / 移転先が講ずる措置) の実体は
					privacy.html 第10条にあり、リンク先で参照できる。
				-->
				{#if !data.crossBorderAccepted}
					<div class="p-4 border border-[var(--color-border-default)] rounded-[var(--radius-sm)]">
						<h2 class="text-base font-semibold text-[var(--color-text)] mb-1">{CONSENT_LABELS.crossBorderSectionTitle}</h2>
						<p class="text-xs text-[var(--color-text-tertiary)] mb-2">{CONSENT_LABELS.crossBorderVersionPrefix}{data.currentCrossBorderVersion}</p>
						<!--
							#4944: 第一層は「何が起きる / 起きない」だけを出す。事業者名・国名・条番号は
							リンク先 (privacy.html 第10条) に降ろした。否定形を先頭に置かない
							(否定形が先頭だと、打ち消す対象のリスクが先に想起される)。

							常時表示は 2 行だけにして、残りは折りたたむ (PO 判断 2026-09-12)。
							この画面は 3 ブロックが縦に並ぶため、本項だけ本文が長いと
							ブロックの大きさの差が重要度の差に見えてしまう。
							noNoUse は privacy.html 第10条が「この説明とともに表示する」と
							書いている実体なので、折りたたみの中に入れない。
						-->
						<p class="text-sm text-[var(--color-text)] leading-relaxed mb-2">{CONSENT_LABELS.crossBorderSummaryPositive}</p>
						<p class="text-sm text-[var(--color-text)] leading-relaxed mb-2">{CONSENT_LABELS.crossBorderNoNoUse}</p>
							<details class="mb-2">
							<summary class="text-sm text-[var(--color-text-link)] cursor-pointer">{CONSENT_LABELS.crossBorderDetailsSummary}</summary>
							<p class="text-sm text-[var(--color-text-muted)] leading-relaxed mt-2">{CONSENT_LABELS.crossBorderWhatHappens}</p>
							<p class="text-sm text-[var(--color-text-muted)] leading-relaxed mt-2">{CONSENT_LABELS.crossBorderPaymentScope}</p>
							<p class="text-sm text-[var(--color-text-muted)] leading-relaxed mt-2">{CONSENT_LABELS.crossBorderDeletion}</p>
							</details>
							<a
								href="https://www.ganbari-quest.com/privacy.html#cross-border-transfer"
								target="_blank"
								rel="noopener"
								class="text-sm text-[var(--color-text-link)] inline-block mb-3"
							>{CONSENT_LABELS.crossBorderReadLink}</a>
							<FormField label="">
							<label class="flex items-start gap-2 cursor-pointer text-sm text-[var(--color-text-primary)]">
									<input
										type="checkbox"
										name="agreedCrossBorder"
										bind:checked={agreedCrossBorder}
										data-testid="consent-cross-border-checkbox"
										class="mt-0.5 w-[18px] h-[18px] shrink-0 accent-[var(--color-action-primary)]"
									/>
								<span>
									{CONSENT_LABELS.crossBorderCheckLabel}
								</span>
								</label>
							</FormField>
						</div>
					{:else}
						<input type="hidden" name="agreedCrossBorder" value="on" />
					{/if}
				</form>

				<!--
				#4497: 同意しない場合の出口。/auth/logout は実在するが画面から到達できず、
				「同意する以外の選択肢が無い」状態だった。
				form の外に置き、同意 submit と取り違えられないようにする。
			-->
			<div class="mt-6 pt-4 border-t border-[var(--color-border-light)]">
				<h2 class="text-sm font-semibold text-[var(--color-text)] mb-1">{CONSENT_LABELS.declineHeading}</h2>
				<p class="text-xs text-[var(--color-text-muted)] leading-relaxed mb-2">{CONSENT_LABELS.declineDescription}</p>
					<a
						href={resolve('auth/logout')}
						class="text-sm text-[var(--color-text-link)] underline"
						data-testid="consent-decline-logout"
					>{CONSENT_LABELS.declineLogoutLink}</a>
				</div>
			{/snippet}
		</Card>
	</div>

	<!-- Sticky bottom bar — ボタンが viewport 外に出ない (#589 + #708) -->
	<div class="consent-sticky-bar sticky bottom-0 w-full px-4 py-4 border-t border-[var(--color-border-default)]">
		<div class="max-w-[480px] mx-auto">
			{#if !canSubmit && !loading}
				<p class="text-center text-xs text-[var(--color-text-muted)] mb-2" data-testid="consent-submit-hint">
					{submitBlockReason}
				</p>
			{/if}
			<Button
				type="submit"
				form="consent-form"
				disabled={!canSubmit}
				class="w-full consent-submit-btn"
				aria-busy={loading}
				data-testid="consent-submit"
			>
				{#if loading}
					{CONSENT_LABELS.submitLoading}
				{:else}
					{CONSENT_LABELS.submitButton}
				{/if}
			</Button>
		</div>
	</div>
</div>

<style>
	.consent-page {
		background: var(--gradient-brand);
	}
	/* #708: sticky bar - opaque + shadow to distinguish from page bg */
	.consent-sticky-bar {
		background: var(--color-surface-card);
		box-shadow: 0 -4px 16px color-mix(in srgb, var(--color-surface-overlay) 24%, transparent);
	}
	/* #708: disabled state - visually clear with opacity + not-allowed */
	.consent-sticky-bar :global(.consent-submit-btn:disabled) {
		opacity: 0.45;
		cursor: not-allowed;
	}
</style>
