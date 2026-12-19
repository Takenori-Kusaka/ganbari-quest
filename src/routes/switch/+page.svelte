<script lang="ts">
import { untrack } from 'svelte';
import { PIN_LENGTH } from '#lib/domain/constants/oyakagi.ts';
import {
	APP_LABELS,
	formatAgeKana,
	ONBOARDING_LABELS,
	OYAKAGI_LABELS,
	PAGE_TITLES,
	SWITCH_PAGE_LABELS,
} from '#lib/domain/labels.ts';
import SetupResumeBanner from '#lib/features/admin/components/SetupResumeBanner.svelte';
import { getScreenshotModeKind } from '#lib/features/demo/screenshot-mode.ts';
import { resolvePinVerifyError } from '#lib/features/parent-gate/pin-verify-error.ts';
import { enhance } from '#lib/ui/actions/enhance.ts';
import { imageError } from '#lib/ui/actions/image-error.ts';
import Logo from '#lib/ui/components/Logo.svelte';
import Alert from '#lib/ui/primitives/Alert.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Dialog from '#lib/ui/primitives/Dialog.svelte';
import PinInput from '#lib/ui/primitives/PinInput.svelte';
import { soundService } from '#lib/ui/sound/sound-service.ts';
import { invalidateAll } from '$app/navigation';
import { NAV_TIMEOUT_MS } from './nav-timeout';

let { data } = $props();

const knownThemes = new Set(['pink', 'blue', 'green', 'orange', 'purple']);

// EPIC #2310 子#2312: PIN gate inline modal (Apple Screen Time 同設計)
// pinRequired=1 query (Sub-1 middleware redirect) で初期表示 true
// 初期値のみ参照 (data 変化への追従は下記 $effect が担うため、untrack で明示的に opt out)
let pinModalOpen = $state<boolean>(untrack(() => data.pinRequired ?? false));
let pinError = $state<string>('');
let lockoutUntil = $state<number | null>(null);
let pinSubmitting = $state<boolean>(false);
// #3089: PIN 認証成功 → 親画面 (ハードナビ) 表示完了までの数秒間、全画面 progress を出すフラグ。
// window.location.href によるハードナビ中も現在ページ上にオーバーレイが残り、子供画面が静止して
// 見える困惑を解消する (NN/g #1 visibility of system status)。正常時はナビ完了でページごと置換される。
let navigatingToAdmin = $state<boolean>(false);
// #3089 fail-safe: ハードナビが unload しないまま timeout / error した場合に立てるフラグ。
// CloudFront 429 / /admin 5xx / 通信断 / cookie 失効 等で spinner が永続 dead-end になるのを防ぎ、
// overlay を error 状態 (role=alert + 再試行ボタン) に切り替えて escape hatch を提供する
// (NN/g #1 visibility + #9 help users recover from errors)。
let navigatingError = $state<boolean>(false);
// timeout の二重起動防止 + 成功 unload 前のクリア用ハンドル。
let navigatingTimeout: ReturnType<typeof setTimeout> | null = null;

// #3101 / #3416: ナビ失敗とみなすまでの待機時間。旧実装は 8s 固定だったが、回線が遅い
// (CloudFront cold-miss 等で実測 4.2s が伸びる) slow-but-successful nav が 8s を超えると
// 成功直前に「読込失敗」が誤表示される問題があった (PO 指摘: 8s 上限に根拠なし)。
// 値は nav-timeout.ts に SSOT 集約し、E2E test (parent-gate.spec.ts) と結合させる。

// #3089: /admin へのハードナビを fail-safe で起動する。NAV_TIMEOUT_MS 経っても unload しなければ
// (ナビ失敗とみなして) overlay を error 状態に切り替え、window.location.assign が同期 throw
// した場合も同様に error にフォールバックする。これにより spinner の永続 dead-end を構造的に解消する。
function triggerAdminNavigation() {
	const target = data.nextPath ?? '/admin';
	navigatingToAdmin = true;
	navigatingError = false;
	if (navigatingTimeout !== null) clearTimeout(navigatingTimeout);
	navigatingTimeout = setTimeout(() => {
		// ここに到達 = NAV_TIMEOUT_MS 経ってもページが unload していない = ナビ失敗 (真のハング)。
		navigatingToAdmin = false;
		navigatingError = true;
		navigatingTimeout = null;
	}, NAV_TIMEOUT_MS);
	try {
		// next path が /admin 配下に限定されていることは server 側で保証済
		window.location.assign(target);
	} catch {
		// 同期 throw (稀: 不正 URL / SecurityError 等) も dead-end にせず error 状態へ
		if (navigatingTimeout !== null) clearTimeout(navigatingTimeout);
		navigatingTimeout = null;
		navigatingToAdmin = false;
		navigatingError = true;
	}
}

// error 状態からの再試行: overlay を spinner 状態に戻して再度ハードナビを起動する。
function retryAdminNavigation() {
	soundService.ensureContext();
	soundService.play('tap');
	triggerAdminNavigation();
}
// #3089: `?screenshot=all` モード時は transient な navigating overlay を強制描画し、SS 撮影可能にする
// (MilestoneBanner の bypassSeenCheck と同型の既存パターン、src/routes/CLAUDE.md §?screenshot)。
// 本番ユーザは screenshot mode に入らないため通常表示には影響しない。
const isScreenshotAll = $derived(getScreenshotModeKind() === 'all');
// #4417 AC5: overlay 表示中は背後のページをスクロールさせない。
// この overlay はアプリ内で唯一 primitive を使わない全画面 modal のため、Ark UI Dialog が
// 内包するスクロールロックが抜けており、「読み込み中です」と出しながら背後が動いていた
// (`body.overflow = visible` / overlay 越しに scrollY=266 まで動くことを実測、#4417)。
// #4417 AC3' (CSS 側の意図。lint がスタイルブロック内の日本語コメントを許さないためここに置く):
// `.login-overlay` の下端は `inset: 0` で決めず `height: 100lvh` (`100vh` は fallback) で決める。
// iOS はソフトウェアキーボード表示中に layout viewport を縮めるため、PIN 入力直後に出るこの
// overlay は `inset: 0` だと「viewport − キーボード」の高さ (実測 495 / 792 CSS px) で確定し、
// キーボードが閉じても再レイアウトされない。lvh はキーボード / 動的 UI で縮まない基準。
// スクロールロックは :global(body.parent-gate-scroll-lock) の overflow:hidden で行う。
const overlayVisible = $derived(navigatingToAdmin || navigatingError || isScreenshotAll);
$effect(() => {
	if (!overlayVisible) return;
	document.body.classList.add('parent-gate-scroll-lock');
	return () => document.body.classList.remove('parent-gate-scroll-lock');
});
// PinInput remount 用 key (失敗時に入力欄を確実にリセット)
let pinInputKey = $state<number>(0);

// 画像取得に失敗した子供の id (#4429、`AvatarDisplay.svelte` と同じ理由)。
// 本画面は {#each} で複数の子供を並べるため、1 枚の失敗が他の子供のアバターを消さないよう
// 子供ごとに記録する。
let avatarFailedIds = $state<Record<string, true>>({});

// Issue #2353 Fix 1 (Phase A): pinRequired query 再到達時 modal 自動 open 保証
// 子供画面から戻って `/switch?pinRequired=1` 再アクセス時、banner だけ残って modal が出ない bug の構造的修正。
// $state は初期化のみで data.pinRequired の変化に追従しないため、$effect で同期する。
// Research 結論 (Wave 28-A): 業界 8 サービス調査で「banner だけ + modal 出さない」設計は prior art ゼロ = 構造的 bug 確定。
//
// #2992: 前回値比較ガードを追加。data.pinRequired が true のまま $effect が再発火しても
// 2 度目以降は no-op にし、`pinModalOpen` / `pinInputKey` への再書き込み連鎖
// (effect_update_depth_exceeded、EPIC #2990 finding) を構造的に遮断する。
// prevPinRequired は plain 変数 (非 reactive) のため $effect の依存にならない。
let prevPinRequired = false;
$effect(() => {
	const required = data.pinRequired ?? false;
	if (required && !prevPinRequired) {
		pinModalOpen = true;
		// 過去の error / lockout / 入力残骸をクリアして再入力できる状態に揃える
		pinError = '';
		pinInputKey += 1;
	}
	prevPinRequired = required;
});

const lockedNow = $derived(lockoutUntil !== null && Date.now() < (lockoutUntil ?? 0));

// #2992 (EPIC #2990): 「初回は作る・既存は入る」。PIN 未設定 tenant は login modal でなく
// 新規作成 (入力→確認の 2 段) フローを表示する (Apple Screen Time / Google Family Link 同型)。
// 既定 PIN を知らない保護者の初回 dead-end を構造的に解消し、PIN 入力画面に初期値ヒントを
// 出せない制約 (#2353 Fix 5) とも両立する (未設定者はヒント不要 = 自分で作るため)。
const pinCreateMode = $derived(!data.pinConfigured);
let createStep = $state<'enter' | 'confirm'>('enter');
let createFirstPin = $state<string>('');

function resetCreateFlow() {
	createStep = 'enter';
	createFirstPin = '';
	pinInputKey += 1;
}

async function handleCreateComplete(details: { valueAsString: string }) {
	if (pinSubmitting) return;
	pinError = '';

	// 1 段目: 入力を保持して確認入力へ
	if (createStep === 'enter') {
		createFirstPin = details.valueAsString;
		createStep = 'confirm';
		pinInputKey += 1;
		return;
	}

	// 2 段目: 確認一致で作成 API へ
	if (details.valueAsString !== createFirstPin) {
		pinError = OYAKAGI_LABELS.gateCreateMismatch;
		resetCreateFlow();
		return;
	}

	pinSubmitting = true;
	try {
		const res = await fetch('/api/v1/parent-gate/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pin: details.valueAsString }),
		});
		const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
		if (res.ok && body.ok) {
			pinModalOpen = false;
			// #3089: ハードナビ前に全画面 progress を出し、/admin 表示まで「読み込み中」を見せ続ける。
			// timeout / error 時は overlay を error 状態に切り替えて dead-end を回避する (fail-safe)。
			triggerAdminNavigation();
			return;
		}
		if (body.error === 'ALREADY_CONFIGURED') {
			// 別タブ等で先に作成済みのケース。data を再取得して入力 modal に切り替える
			pinError = OYAKAGI_LABELS.gateCreateAlreadyConfigured;
			resetCreateFlow();
			await invalidateAll();
		} else if (body.error === 'PIN_FORMAT') {
			pinError = OYAKAGI_LABELS.gateFormatNotice;
			resetCreateFlow();
		} else {
			pinError = OYAKAGI_LABELS.gateCreateGenericError;
			resetCreateFlow();
		}
	} catch {
		pinError = OYAKAGI_LABELS.gateCreateGenericError;
		resetCreateFlow();
	} finally {
		pinSubmitting = false;
	}
}

function handleAdminLinkClick(e: MouseEvent) {
	// #4050: 「サーバが親ゲートを client 側で処理できると判断したか」で分岐する。
	// 旧実装は `data.adminLink !== '/admin'` で早期 return していたため、cognito 本番モード
	// (adminLink='/auth/login') では常に modal を開かず同一 URL 往復に落ち、一度 modal を
	// 閉じた保護者が二度と開けない dead-end になっていた。未ログイン時のみ素の <a> 遷移
	// (/auth/login) に委ねる。
	if (!data.parentGateInteractive) return;
	e.preventDefault();
	soundService.ensureContext();
	soundService.play('tap');
	// lockout 中は解除時刻の案内を残す (消すと「押しても無反応」に見えるため)
	if (!lockedNow) pinError = '';
	// 閉じた時の入力残骸をクリアして常に同じ初期状態から再開できるようにする
	if (pinCreateMode) {
		resetCreateFlow();
	} else {
		pinInputKey += 1;
	}
	pinModalOpen = true;
}

async function handlePinComplete(details: { valueAsString: string }) {
	if (pinSubmitting || lockedNow) return;
	pinSubmitting = true;
	pinError = '';
	try {
		const res = await fetch('/api/v1/parent-gate/verify', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pin: details.valueAsString }),
		});
		const body = (await res.json().catch(() => ({}))) as {
			ok?: boolean;
			error?: string;
			lockedUntil?: string;
		};
		if (res.ok && body.ok) {
			pinModalOpen = false;
			// #3089: ハードナビ前に全画面 progress を出し、/admin 表示まで「読み込み中」を見せ続ける。
			// timeout / error 時は overlay を error 状態に切り替えて dead-end を回避する (fail-safe)。
			triggerAdminNavigation();
			return;
		}
		// 失敗: input 欄をリセット
		pinInputKey += 1;
		// #4866 系: 失敗 body → 文言 の対応表は admin の再入力ダイアログと共有する
		// (面ごとに文言がずれると「いつ再試行できるか」の案内が割れる)。
		const failure = resolvePinVerifyError(body);
		pinError = failure.message;
		if (failure.lockedUntilMs !== null) lockoutUntil = failure.lockedUntilMs;
	} catch {
		pinInputKey += 1;
		pinError = OYAKAGI_LABELS.gateGenericError;
	} finally {
		pinSubmitting = false;
	}
}
</script>

<svelte:head>
	<title>{PAGE_TITLES.switchUser}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="portal-page min-h-dvh flex flex-col">
	{#if data.reason === 'admin_forbidden'}
		<div class="bg-[var(--color-gold-100)] text-[var(--color-gold-700)] py-3 px-4 text-center text-sm font-semibold border-b border-[var(--color-gold-500)]" role="alert">{SWITCH_PAGE_LABELS.adminForbiddenNotice}</div>
	{/if}

	{#if data.timedOut}
		<div class="bg-[var(--color-feedback-info-bg)] text-[var(--color-feedback-info-text)] py-3 px-4 text-center text-sm font-semibold border-b border-[var(--color-feedback-info-border)]" role="status" data-testid="parent-gate-timed-out-banner">{OYAKAGI_LABELS.gateTimedOutNotice}</div>
	{/if}

	{#if data.pinRequired}
		<div class="bg-[var(--color-feedback-info-bg)] text-[var(--color-feedback-info-text)] py-3 px-4 text-center text-sm font-semibold border-b border-[var(--color-feedback-info-border)]" role="status" data-testid="parent-gate-required-banner">{OYAKAGI_LABELS.gatePinRequiredBanner}</div>
	{/if}

	<header class="pt-10 px-6 pb-6 flex justify-center">
		<Logo variant="full" size={280} />
	</header>

	<main class="flex-1 px-4 pb-6 max-w-[480px] mx-auto w-full">
		<!-- #2821: セットアップ離脱後の再開導線 (進行中のみ表示) -->
		{#if data.onboarding}
			<div class="mb-4">
				<SetupResumeBanner onboarding={data.onboarding} variant="resume" />
			</div>
		{/if}

		<!-- #4866 系 / PO 差し戻し 2026-09-09: checklist の「お子さまの画面を確認する」は
		     この画面に来ただけでは完了しない (完了は子供を選んで子供画面に入った時点)。
		     あと 1 タップ要ることを出さないと「押したのに終わらない」に見える。 -->
		{#if data.childScreenPending && data.children.length > 0}
			<p
				class="mb-4 text-center text-sm text-[var(--color-text-muted)]"
				role="status"
				data-testid="switch-child-screen-hint"
			>
				{ONBOARDING_LABELS.itemChildScreenHint}
			</p>
		{/if}

		<h1 class="text-2xl font-bold text-center text-[var(--color-neutral-900)] mb-6">{SWITCH_PAGE_LABELS.heading}</h1>

		{#if data.children.length === 0}
			<div class="flex flex-col items-center py-12 text-[var(--color-neutral-400)]">
				<span class="text-[2.5rem] mb-2">👤</span>
				<p class="font-bold m-0">{SWITCH_PAGE_LABELS.emptyTitle}</p>
				<p class="text-sm mt-1">{SWITCH_PAGE_LABELS.emptyDesc}</p>
			</div>
		{:else}
			<div class="flex flex-col gap-3">
				{#each data.children as child (child.id)}
					{@const themeName = knownThemes.has(child.theme) ? child.theme : 'pink'}
					<form method="POST" action="?/select" use:enhance>
						<input type="hidden" name="childId" value={child.id} />
						<Button
							type="submit"
							onclick={() => { soundService.ensureContext(); soundService.play('tap'); }}
							variant="ghost"
							size="lg"
							class="w-full flex items-center gap-3 p-4 bg-white border-2 border-[var(--theme-primary)] rounded-2xl shadow-sm cursor-pointer transition-all text-left hover:bg-[var(--theme-bg)] hover:shadow-md hover:-translate-y-0.5 active:translate-y-0"
							data-testid="child-select-{child.id}"
							data-theme={themeName}
						>
							{#if child.avatarUrl && !avatarFailedIds[String(child.id)]}
								<img
									src={child.avatarUrl}
									alt={child.nickname}
									class="w-12 h-12 rounded-full object-cover border-2 border-[var(--theme-primary)] shrink-0"
									loading="lazy"
									{@attach imageError(() => {
										avatarFailedIds = { ...avatarFailedIds, [String(child.id)]: true };
									})}
								/>
							{:else}
								<span class="text-[2.5rem] shrink-0">👤</span>
							{/if}
							<div class="flex-1 min-w-0">
								<p class="text-lg font-bold text-[var(--color-neutral-900)] m-0">{child.nickname}</p>
								<p class="text-sm text-[var(--color-neutral-400)] mt-0.5">{formatAgeKana(child.age)}</p>
							</div>
							<span class="text-2xl text-[var(--color-neutral-300)] shrink-0" aria-hidden="true">▶</span>
						</Button>
					</form>
				{/each}
			</div>
		{/if}
	</main>

	{#if data.showAdminLink}
		<footer class="p-4 text-center">
			<a
				href={data.adminLink}
				onclick={handleAdminLinkClick}
				data-testid="switch-admin-link"
				class="text-[var(--color-text-muted)] text-sm no-underline hover:text-[var(--color-brand-700)]"
			>{SWITCH_PAGE_LABELS.adminLink}</a>
		</footer>
	{/if}
</div>

<Dialog
	bind:open={pinModalOpen}
	title={pinCreateMode
		? createStep === 'enter'
			? OYAKAGI_LABELS.gateCreateTitle
			: OYAKAGI_LABELS.gateCreateConfirmTitle
		: OYAKAGI_LABELS.gateModalTitle}
	testid="parent-gate-modal"
	size="sm"
	closable={!pinCreateMode}
	closeOnEscape={!pinCreateMode}
>
	{#if pinCreateMode}
		<!-- #2992: 初回作成フロー (入力→確認の 2 段)。未設定 tenant に既定 PIN を要求しない -->
		<div data-testid="parent-gate-create" data-step={createStep}>
			<p class="text-sm text-[var(--color-text-muted)] mb-4">
				{createStep === 'enter'
					? OYAKAGI_LABELS.gateCreateDescription
					: OYAKAGI_LABELS.gateCreateConfirmDescription}
			</p>
			{#key pinInputKey}
				<!-- #4661: 桁数は PIN_LENGTH (設定 > アカウントの変更フォーム / API と同一 SSOT) -->
				<PinInput length={PIN_LENGTH} mask autoFocus onComplete={handleCreateComplete} />
			{/key}
		</div>
	{:else}
		<p class="text-sm text-[var(--color-text-muted)] mb-4">{OYAKAGI_LABELS.gateModalDescription}</p>
		{#key pinInputKey}
			<PinInput length={PIN_LENGTH} mask autoFocus onComplete={handlePinComplete} />
		{/key}
	{/if}
	<!-- Issue #2353 Fix 5 (Phase A): 初期 PIN 5086 ヒントを modal から削除 (子供脆弱性) -->
	<!-- 業界 PIN 採用 4 サービス全てで初期値ヒントは setup 時のみ、modal では非表示 (Apple / Nintendo / Roblox / BusyKid) -->
	<!-- #2992 以降は「初回は作成フロー」のため既定 PIN ヒント自体が不要 (未設定者は自分で作る) -->

	{#if pinError}
		<div class="mt-3" data-testid="parent-gate-error">
			<Alert variant="danger">{pinError}</Alert>
		</div>
	{/if}
	{#if pinSubmitting}
		<p class="text-xs text-[var(--color-text-muted)] text-center mt-3" data-testid="parent-gate-submitting">{pinCreateMode ? OYAKAGI_LABELS.gateCreateSubmitting : OYAKAGI_LABELS.gateModalSubmitting}</p>
	{/if}
	{#if !pinCreateMode}
		<!-- #2993/#2994: PIN 忘れ救済導線 (作成モードでは PIN 未存在のため非表示)。
		     cognito = パスワード再入力ページへ / local = 運用者向け reset 手順 (runbook) の案内 -->
		<div class="mt-4 text-center">
			{#if data.pinResetAvailable}
				<a href="/auth/reset-pin" class="text-sm text-[var(--color-text-link)] no-underline hover:underline" data-testid="parent-gate-forgot-pin-link">{OYAKAGI_LABELS.gateForgotPinLink}</a>
			{:else}
				<p class="text-xs text-[var(--color-text-muted)] m-0" data-testid="parent-gate-operator-reset-notice">{OYAKAGI_LABELS.gateOperatorResetNotice}</p>
			{/if}
		</div>
	{/if}
</Dialog>

<!-- #3089: PIN 認証成功 → 親画面表示完了までの全画面 progress。
     ハードナビ (window.location.assign) 中も現在ページ上に残り、子供画面が静止して見える困惑を解消する。
     NN/g #1 visibility of system status。z-index は §10 トークン (var(--z-modal)) を使用。
     timeout / error 時 (navigatingError) は spinner を error 表示 (role=alert + 再試行) に切り替え、
     spinner の永続 dead-end を回避する (NN/g #9 help users recover from errors)。 -->
{#if navigatingToAdmin || isScreenshotAll}
	<div class="login-overlay" role="status" aria-live="polite" data-testid="parent-gate-navigating">
		<span class="login-overlay__spinner" aria-hidden="true"></span>
		<p class="login-overlay__text">{OYAKAGI_LABELS.gateNavigating}</p>
	</div>
{:else if navigatingError}
	<div class="login-overlay" role="alert" aria-live="assertive" data-testid="parent-gate-navigating-error">
		<p class="login-overlay__text">{OYAKAGI_LABELS.gateNavigatingError}</p>
		<Button variant="primary" onclick={retryAdminNavigation}>{OYAKAGI_LABELS.gateNavigatingRetry}</Button>
	</div>
{/if}

<style>
	.portal-page {
		background: linear-gradient(135deg, var(--color-brand-100) 0%, var(--color-brand-50) 50%, var(--color-gold-100) 100%);
	}
	.login-overlay {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		height: 100vh;
		height: 100lvh;
		overscroll-behavior: contain;
		z-index: var(--z-modal);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		background: var(--color-surface-overlay);
		backdrop-filter: blur(2px);
	}
	:global(body.parent-gate-scroll-lock) {
		overflow: hidden;
	}
	.login-overlay__spinner {
		width: 2.5rem;
		height: 2.5rem;
		border: 4px solid var(--color-text-inverse);
		border-right-color: transparent;
		border-radius: 50%;
	}
	@media (prefers-reduced-motion: no-preference) {
		.login-overlay__spinner {
			animation: login-overlay-spin 0.7s linear infinite;
		}
	}
	.login-overlay__text {
		margin: 0;
		color: var(--color-text-inverse);
		font-weight: 700;
		font-size: 1rem;
	}
	@keyframes login-overlay-spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
