<script lang="ts">
import { resolve } from '$app/paths';
import { APP_LABELS, AUTH_INVITE_LABELS, PAGE_TITLES } from '#lib/domain/labels.ts';
import InviteRelocationConfirmCard from '#lib/features/auth/InviteRelocationConfirmCard.svelte';
import Card from '#lib/ui/primitives/Card.svelte';

let { data, form } = $props();
</script>

<svelte:head>
	<title>{PAGE_TITLES.invite}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="invite-bg min-h-dvh flex items-center justify-center p-4">
	<Card variant="elevated" padding="none" class="w-full max-w-[420px] py-10 px-8">
		{#snippet children()}
			<div class="text-center mb-8">
				<div class="text-5xl mb-2">🏰</div>
			<h1 class="text-2xl font-bold text-[var(--color-neutral-900)] m-0">{AUTH_INVITE_LABELS.appTitle}</h1>
			</div>

			{#if !data.valid && data.relocation}
				<!-- #4642: 自分ひとりの家族グループの owner が、招待先へ引っ越すかを選ぶ (不可逆) -->
				<InviteRelocationConfirmCard
					errorMessage={form?.relocateError ?? null}
					cancelHref={resolve('admin')}
				/>
			{:else if !data.valid}
				<div class="text-center">
					<div class="text-[2.5rem] mb-3">⚠️</div>
				<p class="text-base font-semibold text-[var(--color-danger)] mb-2">{data.error}</p>
					<!-- #3555 ①: email mismatch 等、エラー種別ごとの次アクション案内 (未指定時は再発行案内) -->
				<p class="text-sm text-[var(--color-neutral-500)] mb-6">{data.errorDesc ?? AUTH_INVITE_LABELS.invalidLinkDesc}</p>
					<!-- #4049 AC3: ログイン中のユーザーに必要な行動はログアウト。
				     「ログインページへ」だけを出口にすると案内と導線が正反対になる。 -->
					{#if data.sessionActive}
						<a
							href={resolve('auth/logout')}
							data-testid="invite-error-logout"
							class="invite-button invite-button--error"
						>{AUTH_INVITE_LABELS.logoutButton}</a>
					{:else}
						<a
							href={resolve('auth/login')}
							class="invite-button invite-button--error"
						>{AUTH_INVITE_LABELS.loginPageLink}</a>
					{/if}
				</div>
			{:else}
				<div class="mb-7">
				<p class="text-base text-[var(--color-neutral-700)] text-center mb-4 leading-relaxed">
					{AUTH_INVITE_LABELS.inviteMessage}
				</p>
				<div class="flex justify-center gap-2 py-3 px-4 bg-[var(--color-brand-50)] rounded-[var(--radius-sm)]">
						<span class="text-sm text-[var(--color-neutral-500)]">{AUTH_INVITE_LABELS.roleLabel}</span>
					<span class="text-sm font-semibold text-[var(--color-brand-700)]">
						{data.invite.role === 'parent' ? AUTH_INVITE_LABELS.roleParent : AUTH_INVITE_LABELS.roleChild}
						</span>
					</div>
				</div>

				<div class="flex flex-col gap-3">
					<a
						href={resolve('auth/signup')}
						class="invite-button invite-button--primary"
					>{AUTH_INVITE_LABELS.signupButton}</a>

					<a
						href={resolve('auth/login')}
						class="invite-button invite-button--secondary"
					>{AUTH_INVITE_LABELS.loginButton}</a>
				</div>
			{/if}
		{/snippet}
	</Card>
</div>

<style>
	.invite-bg { background: var(--gradient-brand); }
	.invite-button {
		display: block;
		padding: 14px;
		text-align: center;
		font-size: 1rem;
		font-weight: 600;
		border-radius: var(--radius-sm);
		text-decoration: none;
		transition: opacity 0.15s;
	}
	.invite-button:hover { opacity: 0.9; }
	.invite-button--primary {
		background: var(--gradient-brand);
		color: var(--color-text-inverse);
	}
	.invite-button--secondary {
		background: var(--color-surface-card);
		color: var(--color-brand-600);
		border: 2px solid var(--color-brand-600);
	}
	.invite-button--error {
		display: inline-block;
		background: var(--color-brand-600);
		color: var(--color-text-inverse);
		padding: 12px 24px;
	}
</style>
