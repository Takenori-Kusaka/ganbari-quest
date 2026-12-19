<script lang="ts">
import { onDestroy } from 'svelte';
import { APP_LABELS, PAGE_TITLES, SIGNUP_LABELS } from '#lib/domain/labels.ts';
import { SIGNUP_CODE_EXPIRY_MINUTES } from '#lib/domain/validation/auth.ts';
import { parseSignupPlanParam } from '#lib/domain/validation/signup-plan.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import GoogleSignInButton from '#lib/ui/components/GoogleSignInButton.svelte';
import Logo from '#lib/ui/components/Logo.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import Divider from '#lib/ui/primitives/Divider.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
import { page } from '$app/state';

let { form } = $props();

let email = $state('');
let password = $state('');
let passwordConfirm = $state('');
let codeRaw = $state('');
const code = $derived(codeRaw.replace(/\s/g, ''));
let loading = $state(false);
let resending = $state(false);
let agreedTerms = $state(false);
let agreedPrivacy = $state(false);
let agreedCrossBorder = $state(false);

// #588: フォーム送信試行追跡（未入力フィールドのエラー表示用）
let submitAttempted = $state(false);

// #588: 送信可能かの判定
// #1638: 個人情報保護法 §28 — 米国（AWS バージニア北部リージョン）への域外移転同意も必須
const canSubmit = $derived(
	!loading &&
		!!email &&
		!!password &&
		!!passwordConfirm &&
		password === passwordConfirm &&
		agreedTerms &&
		agreedPrivacy &&
		agreedCrossBorder,
);

// #588: 送信不可理由
const submitBlockReason = $derived(() => {
	if (!email) return SIGNUP_LABELS.blockEmailRequired;
	if (!password) return SIGNUP_LABELS.blockPasswordRequired;
	if (!passwordConfirm) return SIGNUP_LABELS.blockPasswordConfirmRequired;
	if (password !== passwordConfirm) return SIGNUP_LABELS.blockPasswordMismatch;
	if (!agreedTerms) return SIGNUP_LABELS.blockTermsRequired;
	if (!agreedPrivacy) return SIGNUP_LABELS.blockPrivacyRequired;
	if (!agreedCrossBorder) return SIGNUP_LABELS.blockCrossBorderRequired;
	return '';
});

// 再送クールダウン（60秒）
let resendCooldown = $state(0);
let cooldownTimer: ReturnType<typeof setInterval> | null = null;
let messageTimeout: ReturnType<typeof setTimeout> | null = null;
let resendSuccess = $state(false);

// コンポーネント破棄時にタイマーをクリーンアップ
onDestroy(() => {
	if (cooldownTimer) clearInterval(cooldownTimer);
	if (messageTimeout) clearTimeout(messageTimeout);
});

function startCooldown() {
	resendCooldown = 60;
	if (cooldownTimer) clearInterval(cooldownTimer);
	cooldownTimer = setInterval(() => {
		resendCooldown -= 1;
		if (resendCooldown <= 0) {
			resendCooldown = 0;
			if (cooldownTimer) {
				clearInterval(cooldownTimer);
				cooldownTimer = null;
			}
		}
	}, 1000);
}

// URL の plan パラメータ（pricing ページからの遷移用）
// #4501: 値域は server と共有の validator に閉じる。旧実装は「truthy なら
// トライアル訴求を出す」だったため、server が受理しない値 (?plan=premium 以外の未知値) でも
// 「トライアルが開始されます」と表示していた (表示と挙動の不一致 / GAMMA-SC-04)。
const planParam = $derived(parseSignupPlanParam(page.url.searchParams.get('plan')));
// #4702: plan が有効値のときだけ Google 登録 URL に引き継ぐ (無効値は既定の登録フローのまま)
const googleSignupHref = $derived(
	planParam ? `/auth/oauth/google?plan=${planParam}` : '/auth/oauth/google',
);

let confirmStep = $derived(form?.confirmStep ?? false);

// #4497: 確認ステップへ持ち回る同意の根拠。
// signup アクションが 3 種の同意を server 検証して通した場合のみ consentGiven が返る。
// 同一ページ内で checkbox 状態が保持されている場合はそれも根拠になる（enhance 経由の遷移）。
const consentCarried = $derived(
	(form && 'consentGiven' in form && form.consentGiven === true) ||
		(agreedTerms && agreedPrivacy && agreedCrossBorder),
);

// サーバーレスポンス（form）からフォーム値を復元
$effect(() => {
	if (typeof form?.email === 'string') email = form.email;
});

// 再送成功時にクールダウン開始
$effect(() => {
	if (form && 'resent' in form && form.resent) {
		resendSuccess = true;
		startCooldown();
		// 3秒後に成功メッセージを消す
		if (messageTimeout) clearTimeout(messageTimeout);
		messageTimeout = setTimeout(() => {
			resendSuccess = false;
		}, 3000);
	}
});
</script>

<svelte:head>
	<title>{PAGE_TITLES.signup}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="min-h-dvh flex items-center justify-center bg-[var(--gradient-brand)] p-4">
	<Card padding="none" class="w-full max-w-[400px] px-8 py-10 shadow-[0_20px_60px_rgba(0,0,0,0.15)]">
		{#snippet children()}
		<div class="text-center mb-8">
			<Logo variant="full" size={320} />
		</div>

		{#if form?.error}
			<div class="mb-4 p-3 bg-[var(--color-danger-50)] text-[var(--color-danger-600)] border border-[var(--color-danger-200)] rounded-[var(--radius-sm)] text-sm" role="alert">
				{form.error}
			</div>
		{/if}

		{#if confirmStep}
			<!-- メール認証コード入力 -->
			<form
				method="POST"
				action="?/confirm"
				use:enhance={() => {
					loading = true;
					return async ({ update }) => {
						loading = false;
						await update();
					};
				}}
				class="flex flex-col gap-5"
			>
				<input type="hidden" name="email" value={email} />
				<input type="hidden" name="password" value={password} />
				<input type="hidden" name="plan" value={planParam ?? ''} />
				<!--
					#4497: 同意 3 種を確認ステップへ持ち回る。同意の記録は tenant が確定する
					confirm アクションで行われるため、その時点でも同意の主張が server に届いている
					必要がある（confirm 側でも必須検証する）。
					値は「signup アクションが同意を検証して通した」ことを示す consentGiven を
					第一の根拠にし、同一ページ内のチェック状態はその補助とする。
				-->

					<input
						type="hidden"
						name="agreedTerms"
						value={consentCarried ? 'on' : ''}
					/>

					<input
						type="hidden"
						name="agreedPrivacy"
						value={consentCarried ? 'on' : ''}
					/>

					<input
						type="hidden"
						name="agreedCrossBorder"
						value={consentCarried ? 'on' : ''}
					/>

					<p
						class="text-sm text-[var(--color-text-muted)] text-center leading-relaxed"
					>
						{SIGNUP_LABELS.confirmEmailSent(email)}<br />
						{SIGNUP_LABELS.confirmEmailNote}
					</p>

				<p class="text-xs text-[var(--color-text-muted)] text-center">
						{SIGNUP_LABELS.confirmCodeExpiry(SIGNUP_CODE_EXPIRY_MINUTES)}
					</p>

					<FormField label={SIGNUP_LABELS.confirmCodeLabel} id="code">
						{#snippet children()}
							<input
								id="code"
								name="code"
								type="text"
								bind:value={codeRaw}
								placeholder="123456"
								required
								inputmode="numeric"
								autocomplete="one-time-code"
								class="px-4 py-3 border border-[var(--input-border)] rounded-[var(--input-radius)] text-2xl text-center tracking-[0.5em] font-mono
								focus:border-[var(--input-border-focus)] focus:ring-2 focus:ring-[var(--color-brand-300)] focus:ring-opacity-50 outline-none transition-colors"
						/>
					{/snippet}
				</FormField>

				<Button type="submit" disabled={loading || code.length < 1} size="md" class="w-full">
						{#if loading}
						<span class="inline-block w-4 h-4 border-2 border-current border-r-transparent rounded-full animate-spin" aria-hidden="true"></span>
							{SIGNUP_LABELS.confirmSubmitLoading}
						{:else}
							{SIGNUP_LABELS.confirmSubmitButton}
						{/if}
					</Button>
				</form>

				{#if resendSuccess}
				<div class="mt-3 p-3 bg-[var(--color-feedback-success-bg)] text-[var(--color-feedback-success-text)] border border-[var(--color-feedback-success-border)] rounded-[var(--radius-sm)] text-sm text-center" role="status">
					{SIGNUP_LABELS.resendSuccess}
				</div>
				{/if}

				<form
					method="POST"
					action="?/resend"
					use:enhance={() => {
						resending = true;
						return async ({ update }) => {
							resending = false;
							await update({ reset: false });
						};
					}}
					class="mt-4 text-center"
				>
					<input type="hidden" name="email" value={email} />
					<input type="hidden" name="plan" value={planParam ?? ''} />
					<Button
						type="submit"
						variant="ghost"
						size="sm"
						disabled={resending || resendCooldown > 0}
					>
						{#if resending}
							{SIGNUP_LABELS.resendLoading}
						{:else if resendCooldown > 0}
							{SIGNUP_LABELS.resendCooldown(resendCooldown)}
						{:else}
							{SIGNUP_LABELS.resendButton}
						{/if}
					</Button>
				</form>
			{:else}
				<!-- Google OAuth サインアップ -->
				<!-- #4702: 料金ページからの `?plan=` を Google 登録経路にも引き継ぎ、メール登録と同じく
			     トライアルを自動開始する (引き継がないと登録手段によって体験の有無が変わる) -->
			<GoogleSignInButton label={SIGNUP_LABELS.googleSignupLabel} href={googleSignupHref} />
			<Divider label={SIGNUP_LABELS.dividerOr} spacing="sm" />

				<!-- 登録フォーム -->
				<form
					method="POST"
					action="?/signup"
					use:enhance={() => {
						loading = true;
						return async ({ update }) => {
							loading = false;
							passwordConfirm = '';
							await update({ reset: false });
						};
					}}
					class="flex flex-col gap-5"
				>
					<!-- #766: /pricing からの遷移で plan パラメータを確認アクションまで引き継ぐ -->
					<input type="hidden" name="plan" value={planParam ?? ''} />

					<FormField
						label={SIGNUP_LABELS.emailLabel}
						type="email"
						id="email"
						name="email"
						bind:value={email}
						placeholder={SIGNUP_LABELS.emailPlaceholder}
						required
						autocomplete="email"
					/>

					<FormField
						label={SIGNUP_LABELS.passwordLabel}
						type="password"
						id="password"
						name="password"
						bind:value={password}
						placeholder={SIGNUP_LABELS.passwordPlaceholder}
						required
						minlength={8}
						autocomplete="new-password"
						showToggle
						hint={SIGNUP_LABELS.passwordHint}
					/>

					<FormField
						label={SIGNUP_LABELS.passwordConfirmLabel}
						type="password"
						id="passwordConfirm"
						name="passwordConfirm"
						bind:value={passwordConfirm}
						placeholder={SIGNUP_LABELS.passwordConfirmPlaceholder}
						required
						minlength={8}
						autocomplete="new-password"
						showToggle
						error={passwordConfirm && password !== passwordConfirm ? SIGNUP_LABELS.passwordMismatchError : undefined}
						hint={passwordConfirm && password === passwordConfirm ? SIGNUP_LABELS.passwordMatchHint : undefined}
					/>

					<div class="-mt-1">
					<FormField label="" error={submitAttempted && !agreedTerms ? SIGNUP_LABELS.termsAgreeError : undefined}>
							{#snippet children()}
								<label class="flex items-start gap-2 cursor-pointer">
									<input
										type="checkbox"
										name="agreedTerms"
										bind:checked={agreedTerms}
										class="mt-0.5 w-4 h-4 shrink-0 accent-[var(--theme-primary)]"
									/>
								<span class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed">
									<a href="https://www.ganbari-quest.com/terms.html" target="_blank" rel="noopener noreferrer" class="text-[var(--color-text-link)] underline">{SIGNUP_LABELS.termsAgreeLink}</a>{SIGNUP_LABELS.termsAgreeSuffix}
									</span>
								</label>
							{/snippet}
						</FormField>
					<FormField label="" error={submitAttempted && !agreedPrivacy ? SIGNUP_LABELS.privacyAgreeError : undefined}>
							{#snippet children()}
								<label class="flex items-start gap-2 cursor-pointer">
									<input
										type="checkbox"
										name="agreedPrivacy"
										bind:checked={agreedPrivacy}
										class="mt-0.5 w-4 h-4 shrink-0 accent-[var(--theme-primary)]"
									/>
								<span class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed">
									<a href="https://www.ganbari-quest.com/privacy.html" target="_blank" rel="noopener noreferrer" class="text-[var(--color-text-link)] underline">{SIGNUP_LABELS.privacyAgreeLink}</a>{SIGNUP_LABELS.privacyAgreeSuffix}
									</span>
								</label>
							{/snippet}
						</FormField>
						<!-- #1638 / #4944: 個人情報保護法 §28 — 外国にある第三者への提供に対する本人同意 -->
						<!--
						#4944: 第一層は「何が起きる / 起きない」だけ。事業者名・国名・条番号は第二層
						(privacy.html 第10条) に降ろし、リンクから到達させる。否定形を先頭に置かない。
						常時表示は 2 行だけにして残りは折りたたむ (PO 判断 2026-09-12)。
						/consent 側と同じ構成・同じ atom (CROSS_BORDER_TERMS) を使う。
					-->
					<p class="text-[0.8rem] font-semibold text-[var(--color-text)] leading-relaxed mt-2">
						{SIGNUP_LABELS.crossBorderSectionTitle}
					</p>
					<p class="text-[0.8rem] text-[var(--color-text)] leading-relaxed">
						{SIGNUP_LABELS.crossBorderSummaryPositive}
					</p>
					<p class="text-[0.8rem] text-[var(--color-text)] leading-relaxed">
						{SIGNUP_LABELS.crossBorderNoNoUse}
					</p>
						<details>
						<summary class="text-[0.8rem] text-[var(--color-text-link)] cursor-pointer leading-relaxed">{SIGNUP_LABELS.crossBorderDetailsSummary}</summary>
						<p class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed mt-1">
							{SIGNUP_LABELS.crossBorderWhatHappens}
						</p>
						<p class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed mt-1">
							{SIGNUP_LABELS.crossBorderPaymentScope}
						</p>
						<p class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed mt-1">
							{SIGNUP_LABELS.crossBorderDeletion}
						</p>
						</details>
						<p class="text-[0.8rem] leading-relaxed">
						<a href="https://www.ganbari-quest.com/privacy.html#cross-border-transfer" target="_blank" rel="noopener noreferrer" class="text-[var(--color-text-link)] underline">{SIGNUP_LABELS.crossBorderDetailLink} ↗</a>
						</p>
					<FormField label="" error={submitAttempted && !agreedCrossBorder ? SIGNUP_LABELS.crossBorderAgreeError : undefined}>
							{#snippet children()}
								<label class="flex items-start gap-2 cursor-pointer">
									<input
										type="checkbox"
										name="agreedCrossBorder"
										bind:checked={agreedCrossBorder}
										class="mt-0.5 w-4 h-4 shrink-0 accent-[var(--theme-primary)]"
										data-testid="signup-cross-border-checkbox"
									/>
								<span class="text-[0.8rem] text-[var(--color-text-muted)] leading-relaxed">
									{SIGNUP_LABELS.crossBorderAgreeLabel}
								</span>
								</label>
							{/snippet}
						</FormField>
					<p class="text-xs text-[var(--color-neutral-400)] mt-1 ml-6 leading-snug">
						{SIGNUP_LABELS.parentalConsentNote}
					</p>
					</div>

					{#if submitAttempted && !canSubmit}
					<p class="text-xs text-[var(--color-danger)] text-center" role="alert">
						{submitBlockReason()}
					</p>
					{/if}

					<Button
						type="submit"
						disabled={!canSubmit}
						size="md"
						class="w-full disabled:opacity-40 disabled:cursor-not-allowed"
						data-testid="signup-submit-button"
						onclick={(e) => {
							if (!canSubmit) {
								e.preventDefault();
								submitAttempted = true;
							}
						}}
					>
						{#if loading}
						<span class="inline-block w-4 h-4 border-2 border-current border-r-transparent rounded-full animate-spin" aria-hidden="true"></span>
							{SIGNUP_LABELS.submitLoading}
						{:else if planParam}
							{SIGNUP_LABELS.submitWithTrial}
						{:else}
							{SIGNUP_LABELS.submitFree}
						{/if}
					</Button>

					{#if planParam}
					<p class="text-xs text-center text-[var(--color-neutral-400)] -mt-2">
						{SIGNUP_LABELS.trialPlanNote}
					</p>
					{/if}
				</form>
			{/if}

			<div class="mt-5 text-center">
			<a href="/auth/login" class="text-sm text-[var(--color-text-link)] hover:underline">
				{SIGNUP_LABELS.loginLink}
			</a>
			</div>

			<!-- #709: 有料プラン契約に関する法的開示（特商法第11条準拠） -->
		<div class="mt-4 pt-3 border-t border-[var(--color-border-light)] text-center">
			<p class="text-xs text-[var(--color-text-tertiary)] leading-relaxed">
					{SIGNUP_LABELS.legalNote}
				<a href="https://www.ganbari-quest.com/tokushoho.html" target="_blank" rel="noopener noreferrer" class="text-[var(--color-text-link)] underline mx-1">{SIGNUP_LABELS.legalTokushoho}</a>
					{SIGNUP_LABELS.legalSlaAnd}
				<a href="https://www.ganbari-quest.com/sla.html" target="_blank" rel="noopener noreferrer" class="text-[var(--color-text-link)] underline mx-1">{SIGNUP_LABELS.legalSla}</a>
					{SIGNUP_LABELS.legalNoteEnd}
				</p>
			</div>
		{/snippet}
	</Card>
</div>
