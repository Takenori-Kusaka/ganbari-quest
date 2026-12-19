<script lang="ts">
import { onMount } from 'svelte';
import { goto, invalidateAll } from '$app/navigation';
import { page } from '$app/state';
import { navigating } from '$app/state';
import {
	AUTO_SLEEP_ACTIVE_MS,
	AUTO_SLEEP_BATTLE_GRACE_MS,
	AUTO_SLEEP_INACTIVE_RESET_MS,
} from '#lib/domain/constants/auto-sleep.ts';
import { ICON_CHECKLIST, ICON_HOME, ICON_STATUS, ICON_SWITCH } from '#lib/domain/icons.ts';
import {
	CHILD_SHOP_LABELS,
	getChildNavModeLabels,
	PIN_GATE_ONBOARDING_LABELS,
	UI_COMPONENTS_LABELS,
} from '#lib/domain/labels.ts';
import { UI_MODES, type UiMode } from '#lib/domain/validation/age-tier.ts';
import { startAutoSleep } from '#lib/features/auto-sleep.ts';
import { getScreenshotMode } from '#lib/features/demo/screenshot-mode.ts';
// #4448: 動いたポイントをヘッダー残高までつなぐ演出。ghost layer は child 配下で 1 つだけ置く。
import PointFlightGhost from '#lib/features/point-flight/PointFlightGhost.svelte';
// #2168: 旧 MilestoneBanner 横長 alert は撤去。Header の bell slot に MilestoneBellButton を注入する。
import MilestoneBellButton from '#lib/features/value-preview/MilestoneBellButton.svelte';
// Issue #2069 POC: ProductionDashboardService を Context に配備する。
// 本 PR では既存 +page.svelte の挙動を変更せず Context インフラのみ noisy なく追加。
// follow-up Issue で各子供ページが getDashboardService() 経由でデータ参照する。
import { setDashboardService } from '#lib/services/context.ts';
import { createProductionDashboardService } from '#lib/services/production/DashboardService.ts';
import BottomNav from '#lib/ui/components/BottomNav.svelte';
import Header from '#lib/ui/components/Header.svelte';
import StampCard from '#lib/ui/components/StampCard.svelte';
import TutorialOverlay from '#lib/ui/components/TutorialOverlay.svelte';
import Button from '#lib/ui/primitives/Button.svelte';
import Dialog from '#lib/ui/primitives/Dialog.svelte';
import { loadSoundSettings, SOUND_TIER_CONFIG, soundService } from '#lib/ui/sound/index.ts';
import {
	getChildTutorialProgressScope,
	getLegacyChildTutorialProgressScope,
	makeChildChapterBuilder,
	resolveChildGuidePage,
} from '#lib/ui/tutorial/tutorial-chapters-child.ts';
import {
	migrateLegacyProgress,
	setChapters,
	setChildChapterBuilder,
	setChildGuidePage,
	startTutorial,
} from '#lib/ui/tutorial/tutorial-store.svelte.ts';

let { data, children } = $props();

// Issue #2069 POC: 本番側 ProductionDashboardService を Context に注入。
// 既存 +page.svelte は本 service を未使用 (UI 等価性保護のため)。
// follow-up で page 内 logic を順次 service 経由に置き換える。
// getter 関数を渡すことで data 変化 (navigation 等) に追従できる
// (Svelte 5 state_referenced_locally 警告を回避)。
setDashboardService(
	createProductionDashboardService(() => ({
		child: data.child ?? null,
		todayRecorded: [],
		pointSettings: data.pointSettings,
	})),
);

const theme = $derived(data.child?.theme ?? 'pink');
const uiMode = $derived(data.uiMode ?? 'preschool');
const isBaby = $derived(uiMode === 'baby');
// #4448: ポイント増減演出の唯一の gate。
// - baby は親向け準備モードでゲーミフィケーション非適用 (ADR-0011)
// - `?screenshot=*` は演出を止めて最終値を即出す (visual regression baseline を揺らさない)
// ここで false になると Header が残高 anchor を登録しないため、呼び出し側は演出の有無を
// 知らないまま animateBalanceChange() を呼べる (データ更新だけが走る)。
const isScreenshotMode = getScreenshotMode();
const pointFlightEnabled = $derived(!isBaby && !isScreenshotMode);
// #0289: モード別ラベルを一元定数から取得
const modeLabels = $derived(getChildNavModeLabels(uiMode));
const navItems = $derived([
	// #4509 ⑥: 直書きを labels SSOT へ (BottomNav の既定項目と同じ出所を使う)
	{ href: `/${uiMode}/home`, icon: ICON_HOME, label: UI_COMPONENTS_LABELS.bottomNavHome },
	{ href: '/checklist', icon: ICON_CHECKLIST, label: modeLabels.checklist },
	{ href: `/${uiMode}/shop`, icon: CHILD_SHOP_LABELS.navIcon, label: CHILD_SHOP_LABELS.navLabel },
	{ href: `/${uiMode}/status`, icon: ICON_STATUS, label: modeLabels.status },
	{ href: '/switch', icon: ICON_SWITCH, label: modeLabels.switch },
]);

// #4864 (PO 決裁 2026-09-23 案 1): ❓ は **押した画面** の章を開く (親の ❓ ページガイドと同じ意味)。
// 旧実装はどの画面でも固定 5 step のホームのツアーを開き、/checklist で押した子に別の画面の説明を
// 5 枚めくらせていた。説明を持たない画面 (history / challenges / battle 等) では null になり ❓ を出さない。
// 画面は route id で引く (URL ではなく route の形なので年齢モードに依らない)。
const guidePage = $derived(resolveChildGuidePage(page.route.id));
$effect(() => {
	if (isBaby) return;
	// 画面が変わったら store が開いているガイドを閉じ、次の ❓ はその画面の章を開く
	setChildGuidePage(guidePage);
});

// #1292 自動スリープ設定 / #4713 値の SSOT は domain/constants/auto-sleep.ts
// 15 分連続アクティブで /switch にリダイレクト
// 非アクティブ 1 分でタイマーリセット
// バトル中は +2 分の grace period

// サウンドシステム初期化 + オートリロード + チュートリアル設定
// baby モードは親向け準備ツールのため効果音・チュートリアルを抑制 (#1300)
onMount(() => {
	if (!isBaby) {
		loadSoundSettings();
		soundService.configure(uiMode as UiMode);
		const config = SOUND_TIER_CONFIG[uiMode as UiMode];
		if (config) {
			soundService.preload(config.enabledSounds);
		}
		// #4652: 年齢帯 variant (preschool / elementary = ひらがな、junior / senior = 漢字) の章を渡す
		// #4651 (a): 進捗 key を子供ガイドの namespace に分ける
		// #4765 PO 回答 (2026-09-03): さらに**子供ごと**に分ける (兄の進捗で弟のガイドが飛ばない)。
		//   それ以前の家族共有 key は、持ち主が一意に決まるとき (子供 1 人) だけ引き継ぎ、
		//   決まらないとき (2 人以上) は捨てる。端末ごとに 1 回だけ走る (per-mount で走らせない)
		if (data.child) {
			const childId = data.child.id;
			// layout は活動件数を持たない (件数のためだけに DB を引くのは ADR-0065 に反する)。
			// **件数を推測で置かない** (#4860): 旧実装は `hasActivities: true` を仮置きして
			// ホームの訂正を待ったが、Svelte 5 は子の `$effect` が親の `onMount` より先に走るため
			// 訂正が先・仮置きが後になり、活動 0 件の初回訪問で「カードをタップ」が出続けた。
			// builder だけ渡し、件数はホームが `setChildActivityPresence` で書く (順序非依存)。
			setChildChapterBuilder(
				makeChildChapterBuilder(uiMode),
				getChildTutorialProgressScope(childId, uiMode),
			);
			// 旧 key は年齢モードごとに分かれているため、今のモードだけでなく**全モード分**を畳む
			migrateLegacyProgress(
				UI_MODES.map((mode) => ({
					legacyScope: getLegacyChildTutorialProgressScope(mode),
					targetScope: getChildTutorialProgressScope(childId, mode),
				})),
				data.allChildren?.length ?? 0,
			);
		}
	}

	// 1分間隔で自動リロード（親の変更を反映）
	const autoReloadTimer = setInterval(() => {
		// バックグラウンドタブやダイアログ表示中はスキップ
		if (document.hidden) return;
		if (document.querySelector('[data-scope="dialog"][data-state="open"]')) return;
		invalidateAll();
	}, 60_000);

	// #1292 自動スリープ + 使用時間記録（baby モード除外）
	let cleanupSleep: (() => void) | undefined;
	if (!isBaby && data.child) {
		const childId = data.child.id;
		let usageSessionId: string | null = null;

		// セッション開始を記録（fire-and-forget）
		fetch('/api/v1/usage', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ childId }),
		})
			.then((res) => res.json())
			.then((json: unknown) => {
				// #4719: id は **文字列** (sqlite=数値 id の文字列 / pg=uuid)。旧実装は
				// `typeof id === 'number'` を条件にしていたため usageSessionId が常に null のままで
				// PATCH (セッション終了) が一度も飛ばず、全 backend で「本日の使用時間 0分」になっていた。
				if (json && typeof json === 'object' && 'id' in json) {
					const id: unknown = (json as { id: unknown }).id;
					if (typeof id === 'string' || typeof id === 'number') usageSessionId = String(id);
				}
			})
			.catch(() => {
				// セッション記録失敗は無視（非クリティカル）
			});

		const stopTimer = startAutoSleep({
			activeMs: AUTO_SLEEP_ACTIVE_MS,
			inactiveResetMs: AUTO_SLEEP_INACTIVE_RESET_MS,
			battleGraceMs: AUTO_SLEEP_BATTLE_GRACE_MS,
			onSleep: () => {
				// セッション終了を記録してからリダイレクト
				if (usageSessionId !== null) {
					const sid = usageSessionId;
					fetch('/api/v1/usage', {
						method: 'PATCH',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ id: sid }),
					}).catch(() => {});
				}
				goto('/switch');
			},
			getPathname: () => page.url.pathname,
		});

		cleanupSleep = () => {
			stopTimer();

			// セッション終了を記録（コンポーネント破棄時）
			if (usageSessionId !== null) {
				const sid = usageSessionId;
				fetch('/api/v1/usage', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: sid }),
				}).catch(() => {});
			}
		};
	}

	return () => {
		clearInterval(autoReloadTimer);
		// #4654: 親の章立て撤去で store の既定は空配列。子供画面を離れるときは章を空に戻す
		if (!isBaby) setChapters([]);
		cleanupSleep?.();
	};
});

let stampDialogOpen = $state(false);

// PO 決裁 2026-09-10 決定 6: 既読 API (`/api/v1/settings/pin-gate-onboarding`) は親限定。
// role は上位 layout が既に配っているので、ここでは読むだけにする。
const viewerIsParent = $derived(data.role === 'owner' || data.role === 'parent');

// #2353 設計欠陥 6: PIN gate 初心者導線 dialog
// data.pinGateOnboardingSeen が false (settings 未保存) のとき初回 mount 時に開く。
// 「今後表示しない」checkbox で確認のうえ閉じる → POST /api/v1/settings/pin-gate-onboarding。
//
// PO 決裁 2026-09-10 決定 6: 既読 API は**親限定**になった。文言も宛先も保護者向け
// (「初めて見守り画面に入るときに、親がおやカギを作成します」) だから。
// **閉じられないセッションには出さない** — 子供に出すと 403 で既読にできず、
// 画面遷移のたびに開き続ける閉じられない dialog になる。
// svelte-ignore state_referenced_locally
let pinGateOnboardingOpen = $state(!data.pinGateOnboardingSeen && !isBaby && viewerIsParent);
let dontShowAgainChecked = $state(true);

async function closePinGateOnboarding() {
	pinGateOnboardingOpen = false;
	if (dontShowAgainChecked) {
		try {
			await fetch('/api/v1/settings/pin-gate-onboarding', { method: 'POST' });
		} catch {
			// persist 失敗は無視 (次回 child 画面遷移時に再表示されるだけ)
		}
	}
}

function handleStartChildTutorial() {
	startTutorial();
}
</script>

<div data-theme={theme} data-age-tier={uiMode} class="min-h-dvh bg-[var(--theme-bg)]">
	{#if data.child}
		{@const hasMilestones = !isBaby && data.milestones && data.milestones.length > 0}
		<Header
			nickname={data.child.nickname}
			totalPoints={data.balance}
			avatarUrl={data.child.avatarUrl}
			pointSettings={data.pointSettings}
			stampProgress={data.stampProgress}
			onStampClick={() => {
				stampDialogOpen = true;
			}}
			onHelpClick={isBaby || guidePage === null ? undefined : handleStartChildTutorial}
			isPremium={data.isPremium}
			animateBalance={pointFlightEnabled}
		>
			{#snippet notificationSlot()}
				<!-- #2168: MilestoneBanner 横長 alert を撤去し、Header に bell + dot badge を統合。
				     baby モードは祝福 UI 非対象 (ADR-0011 + ADR-0012)。 -->
				{#if hasMilestones && data.child}
					<MilestoneBellButton
						milestones={data.milestones}
						childId={data.child.id}
						uiMode={uiMode}
					/>
				{/if}
			{/snippet}
		</Header>
	{/if}

	<main class="relative z-0 pb-20 pt-[var(--sp-sm)]">
		{#if navigating.to}
			<div
				class="px-[var(--sp-md)] py-[var(--sp-sm)] flex flex-col gap-[var(--sp-md)]"
			>
				<div
					class="skeleton-block h-32 rounded-[var(--radius-md)]"
				></div>

				<div
					class="skeleton-block h-20 rounded-[var(--radius-md)]"
				></div>

				<div
					class="skeleton-block h-20 rounded-[var(--radius-md)]"
				></div>
			</div>
		{:else}
			{@render children()}
		{/if}
	</main>

	{#if !isBaby}
		<BottomNav items={navItems} />
		<TutorialOverlay childUiMode={uiMode} />
	{/if}
</div>

<!-- #4448: 動いたポイントがヘッダー残高へ飛ぶ ghost (pointer-events:none、演出中も操作できる) -->
{#if pointFlightEnabled}
	<PointFlightGhost />
{/if}

<!-- Stamp card dialog (opened from header) -->
{#if data.stampCard}
	<Dialog bind:open={stampDialogOpen} size="lg" ariaLabel="スタンプカード">
		<StampCard
			weekStart={data.stampCard.weekStart}
			weekEnd={data.stampCard.weekEnd}
			entries={data.stampCard.entries}
			canStampToday={data.stampCard.canStampToday}
			totalSlots={data.stampCard.totalSlots}
			filledSlots={data.stampCard.filledSlots}
			status={data.stampCard.status}
			redeemedPoints={data.stampCard.redeemedPoints}
			uiMode={uiMode}
		/>
	</Dialog>
{/if}

<!-- #2353 設計欠陥 6: PIN gate 初心者導線 onboarding dialog -->
{#if !isBaby && viewerIsParent}
	<Dialog bind:open={pinGateOnboardingOpen} title={PIN_GATE_ONBOARDING_LABELS.dialogTitle} size="sm" testid="pin-gate-onboarding-dialog">
		<div class="flex flex-col gap-3">
			<p class="text-sm text-[var(--color-text-primary)] leading-relaxed m-0">{PIN_GATE_ONBOARDING_LABELS.dialogIntro}</p>
			<p class="text-sm text-[var(--color-text-primary)] leading-relaxed m-0">{PIN_GATE_ONBOARDING_LABELS.dialogPinHint}</p>
			<p class="text-xs text-[var(--color-text-muted)] leading-relaxed m-0">{PIN_GATE_ONBOARDING_LABELS.dialogChangePinHint}</p>
			<label class="flex items-center gap-2 mt-2 text-sm cursor-pointer">
				<input type="checkbox" bind:checked={dontShowAgainChecked} data-testid="pin-gate-onboarding-dont-show-again" />
				<span>{PIN_GATE_ONBOARDING_LABELS.dontShowAgain}</span>
			</label>
			<div class="mt-3">
				<Button variant="primary" size="md" class="w-full" onclick={closePinGateOnboarding} data-testid="pin-gate-onboarding-close">{PIN_GATE_ONBOARDING_LABELS.close}</Button>
			</div>
		</div>
	</Dialog>
{/if}
