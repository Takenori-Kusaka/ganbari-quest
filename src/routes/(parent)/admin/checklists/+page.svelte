<script lang="ts">
import { isAiSuggestUnlocked } from '#lib/domain/ai-suggest-gate.ts';
import { getActionErrorDisplay } from '#lib/domain/errors.ts';
import { asChildId, type ChildId } from '#lib/domain/ids.ts';
import {
	ADMIN_CHECKLISTS_PAGE_LABELS,
	APP_LABELS,
	BACKUP_RESTORE_LABELS,
	CHILD_COPY_RESULT_LABELS,
	OVERFLOW_MENU_LABELS,
	PAGE_TITLES,
	PLAN_GATE_LABELS,
	UI_LABELS,
	UNRESOLVED_ENTITY_LABELS,
} from '#lib/domain/labels.ts';
import { CONCEPT_ICONS } from '#lib/domain/terms.ts';
import AdminResourceHeader from '#lib/features/admin/components/AdminResourceHeader.svelte';
import type { ChecklistPreviewData } from '#lib/features/admin/components/AiSuggestChecklistPanel.svelte';
import AiSuggestChecklistPanel from '#lib/features/admin/components/AiSuggestChecklistPanel.svelte';
import ImportNeedsChildNotice from '#lib/features/admin/components/ImportNeedsChildNotice.svelte';
// #2558 段階2 横展開: admin 内 marketplace 風 browse UI (UnifiedImportHub) を撤去し
// `/marketplace?type=checklist` への画面遷移に統一 (DESIGN.md §10)。
// CX-DoR #9・#11 横展開 (Round 18): empty state を共通 SSOT に統一 (NN/G #4 consistency)
import { resolveImportFeedback } from '#lib/marketplace/ui/import-feedback.ts';
import UnifiedEmptyState from '#lib/marketplace/ui/UnifiedEmptyState.svelte';
import { enhance } from '#lib/ui/actions/enhance.ts';
import Button from '#lib/ui/primitives/Button.svelte';
import Card from '#lib/ui/primitives/Card.svelte';
import ChildSelectionDialog, {
	type ChildOption,
} from '#lib/ui/primitives/ChildSelectionDialog.svelte';
import Dialog from '#lib/ui/primitives/Dialog.svelte';
import FormField from '#lib/ui/primitives/FormField.svelte';
// #2778 (Cluster D): 「+ 追加」dropdown menu 用 (User 指摘 #1 ボタン重複解消、Hick's Law / DESIGN.md §10 add 経路 ≤ 4 統合)
// #2998: Menu component 自体は AdminResourceHeader 内で描画するため、本 page では MenuItem 型のみ参照。
import type { MenuItem } from '#lib/ui/primitives/Menu.svelte';
import NativeSelect from '#lib/ui/primitives/NativeSelect.svelte';
import OverflowMenu, { type OverflowMenuItem } from '#lib/ui/primitives/OverflowMenu.svelte';
// CX-DoR #9 NN/G #4 consistency (Round 18): 取込/配信結果を Toast primitive で一次通知。
// admin/activities (#2745/#2748 fix) と同型の 2 層防御 — Toast (`role="alert"`) を primary、
// in-page banner (`role="status"`) を Toast micro-task race の保険として同期 set する。
import { showToast } from '#lib/ui/primitives/Toast.svelte';
import VisibilityChipGroup, {
	type VisibilityChild,
} from '#lib/ui/primitives/VisibilityChipGroup.svelte';
import { deserialize } from '$app/forms';
import { goto, invalidateAll } from '$app/navigation';

let { data, form } = $props();

// #4023 横展開 (#4512): テンプレート削除の確認を native confirm() から Dialog primitive に
// 置換する (DESIGN.md §5「プリミティブ再実装禁止」/ admin/challenges・admin/settings/rules と同一方式)。
//
// 停止は use:enhance の cancel() で行う。旧実装は submit ボタンの onclick で
// e.preventDefault() しており「click の default が止まれば submit event も発火しない」ため
// 動いてはいたが (#4023 の掃き出しでも実害なしと判定)、確認 UI が OS ネイティブのままで
// challenges / rules と見た目・文言・機構が揃っていなかった。
type PendingConfirm = { formEl: HTMLFormElement; title: string; body: string };
let pendingConfirm = $state<PendingConfirm | null>(null);
let confirmOpen = $state(false);
// 確認済みの form は 1 回だけ素通しする (requestSubmit で再入する submit を通すため)。
let confirmedForm: HTMLFormElement | null = null;

/** 確認済みなら true (flag を消費)。未確認なら確認ダイアログを開いて false を返す。 */
function passConfirm(formEl: HTMLFormElement, title: string, body: string): boolean {
	if (confirmedForm === formEl) {
		confirmedForm = null;
		return true;
	}
	pendingConfirm = { formEl, title, body };
	confirmOpen = true;
	return false;
}

function acceptConfirm() {
	const p = pendingConfirm;
	confirmOpen = false;
	pendingConfirm = null;
	if (!p) return;
	confirmedForm = p.formEl;
	p.formEl.requestSubmit();
}

function dismissConfirm() {
	confirmOpen = false;
	pendingConfirm = null;
}

// #3097 (EPIC #3096): selectedChildId を SSR-safe な override + derived パターンに統一
//   (activities / rewards と同型)。旧 `$state(0)` + `$effect` 初期化は SSR 時点で 0 のため、
//   子供コンテキストバナー / 一覧 (slot 3 / 7) が hydration 前に描画されず正準スロット契約に
//   反していた。derived の fallback を `children[0].id` にすることで SSR から確定する。
let childIdOverride = $state<ChildId | undefined>(undefined);
// #4692 F4: `?childId=` を fallback chain に追加し activities / rewards と同型にする。
// load 再実行で `?childId` が変わったら tab click 由来の override を破棄して URL を優先する
// (activities の #3499 と同じ stale seed 対策)。
let lastInitialChildId: ChildId | null | undefined;
$effect(() => {
	if (lastInitialChildId !== undefined && data.initialChildId !== lastInitialChildId) {
		childIdOverride = undefined;
	}
	lastInitialChildId = data.initialChildId;
});
const selectedChildId = $derived(
	childIdOverride !== undefined && data.children.some((c) => c.id === childIdOverride)
		? childIdOverride
		: data.initialChildId != null && data.children.some((c) => c.id === data.initialChildId)
			? data.initialChildId
			: (data.children[0]?.id ?? asChildId('')),
);

// #4692 F4: 子供タブクリック時に URL を `?childId=<n>` に同期 (share link / refresh 対応)。
function selectChild(childId: ChildId) {
	childIdOverride = childId;
	if (typeof window !== 'undefined') {
		const url = new URL(window.location.href);
		url.searchParams.set('childId', String(childId));
		// import param は dialog auto-open でしか使わないので消す (戻ったとき再 open しない)
		url.searchParams.delete('import');
		window.history.replaceState({}, '', url.toString());
	}
}

const selectedChild = $derived(data.children.find((c) => c.id === selectedChildId));

// #3097 (EPIC #3096): 正準スロット契約に conform — 検索 (slot 5、一覧の直上) を activities / rewards と
//   同型に追加する。template 名で絞り込む (NN/G #4 consistency)。
let searchQuery = $state('');

// #3098 (EPIC #3096 Sub-2): UI 表示軸を child 主軸に統一 (activity / reward と同型)。
//   一覧は「選択中 child に配信済み (assignedChildIds に selectedChildId を含む) の template だけ」を
//   per-child view として表示する。family master template + assignments のデータモデルは不変で
//   (template は tenant 1 レコードのまま)、assignments で表示を絞るだけ (ADR-0055 §3.1 維持)。
//   旧「family 全 template 一覧」表示は廃止し、子供タブで「この子のチェックリスト」を見せる。
const childTemplates = $derived(
	data.familyTemplates.filter((t) => t.assignedChildIds.includes(selectedChildId)),
);
// #3097: searchQuery で template 名を絞り込む (一覧 slot の表示軸)。
const filteredTemplates = $derived(
	searchQuery.trim()
		? childTemplates.filter((t) => t.name.toLowerCase().includes(searchQuery.trim().toLowerCase()))
		: childTemplates,
);
const hasSearchActive = $derived(searchQuery.trim().length > 0);

// #3098: 兄弟共通化の「別の子から copy」(= その子の配信 template を選択中 child にも配信)。
//   activity の copyFromChild と同型 (assignments 追加なので template 重複作成は発生しない)。
let showCopyFromChildDialog = $state(false);
let copySourceChildId = $state<ChildId | null>(null);
const canCopyFromChild = $derived(data.children.length >= 2);

// #723: Free プランのテンプレート上限（UI ゲート用、per-child quota: 選択中 child の配信済み件数）。
//   checkChecklistTemplateLimit (server) も per-child quota で判定するため UI も per-child 件数で揃える。
// null = 無制限（Standard/Family）
const checklistMax = $derived(data.checklistTemplateMax);
const currentCount = $derived(childTemplates.length);
const atLimit = $derived(checklistMax !== null && currentCount >= checklistMax);

// Add item dialog
let addItemOpen = $state(false);
let addItemTemplateId = $state<string | null>(null);
let itemName = $state('');
let itemIcon = $state('🏫');
let itemFrequency = $state('daily');
let itemDirection = $state('bring');

// Add template dialog
let addTemplateOpen = $state(false);
let templateName = $state('');
let templateIcon = $state('📋');
let templateTimeSlotValue = $state('anytime');
// #1755 (#1709-A): kind 削除 — 持ち物純化

// Override dialog
let overrideOpen = $state(false);
let overrideDate = $state('');
let overrideAction = $state('add');
let overrideName = $state('');
let overrideIcon = $state('📦');

// #2903 (EPIC #2897): AI 提案ダイアログ。
//   従来は AI 提案パネルをページ本文に直置きしていたが、activities (ActivitiesHeader) と同型に
//   「+ 追加」dropdown 内の選択肢 → Dialog で開く方式に統一する (DESIGN.md §10 add 経路 ≤ 4)。
let aiDialogOpen = $state(false);

const FREQUENCY_OPTIONS = [
	// #4716 item 15: 顧客可視文言は labels.ts (ADMIN_CHECKLISTS_PAGE_LABELS) が SSOT
	{ value: 'daily', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyDaily },
	{ value: 'weekday:月', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('月') },
	{ value: 'weekday:火', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('火') },
	{ value: 'weekday:水', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('水') },
	{ value: 'weekday:木', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('木') },
	{ value: 'weekday:金', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('金') },
	{ value: 'weekday:土', label: ADMIN_CHECKLISTS_PAGE_LABELS.frequencyWeekday('土') },
];

const DIRECTION_OPTIONS = [
	{ value: 'bring', label: ADMIN_CHECKLISTS_PAGE_LABELS.directionBring },
	{ value: 'return', label: ADMIN_CHECKLISTS_PAGE_LABELS.directionReturn },
	{ value: 'both', label: ADMIN_CHECKLISTS_PAGE_LABELS.directionBoth },
];

const TIME_SLOT_OPTIONS = [
	{ value: 'anytime', label: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotAnytime, icon: '🕐' },
	{ value: 'morning', label: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotMorning, icon: '☀️' },
	{ value: 'afternoon', label: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotAfternoon, icon: '🌤️' },
	{ value: 'evening', label: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotEvening, icon: '🌙' },
];

const TIME_SLOT_SELECT_OPTIONS = TIME_SLOT_OPTIONS.map((o) => ({
	value: o.value,
	label: `${o.icon} ${o.label}`,
}));

function getTimeSlot(template: { id: string; timeSlot?: string }): string {
	return template.timeSlot ?? 'anytime';
}

function timeSlotLabel(slot: string): string {
	const opt = TIME_SLOT_OPTIONS.find((o) => o.value === slot);
	return opt ? `${opt.icon} ${opt.label}` : slot;
}

const COMMON_ICONS = ['🏫', '👕', '👟', '🎨', '🎵', '📚', '🧹', '🍱', '💧', '📦', '🎒', '✏️'];

// Dialog exclusion: only one dialog open at a time
const anyDialogOpen = $derived(
	addItemOpen || addTemplateOpen || overrideOpen || aiDialogOpen || showCopyFromChildDialog,
);

// #2903 (EPIC #2897): 「+ 追加」dropdown を activities (ActivitiesHeader.addMenuItems) と同型に統一する。
//   旧: AI 提案パネル本文直置き + dropdown は (テンプレート作成 / ワンオフ追加) の 2 項目 (#2778)。
//   新: dropdown 内に (手動 / AI / みんなのテンプレートから探す / ワンオフ) を格納し、活動管理と
//       「操作の入口が同じ」状態にする (PO 指摘 #6b「UI を統一」)。
//   並び順は activities と同一 (manual → ai → browse → page 固有) にし、両ページの add 経路構成
//   (種類・順序) が一致することを E2E (admin-add-path-isomorphism.spec.ts) が assert する (AC3)。
const addMenuItems = $derived<MenuItem[]>([
	{
		// EPIC #3533 §10.2.3: 上限到達時は disabled にせず locked-but-active にする
		//   (完全 disabled は NN/G アンチパターン = dead-end 化)。lock マーカー付きで活性のまま残し、
		//   選択でプラン画面へ遷移させる (制約詳細はプラン画面に一元化 / dropdown item は popover 不適)。
		//   業界収束パターン (Figma/Zapier/汎用 Paywall): active item + lock マーカー + 選択で upgrade 導線。
		id: 'manual',
		label: ADMIN_CHECKLISTS_PAGE_LABELS.addManualLabel,
		icon: atLimit ? PLAN_GATE_LABELS.lockedItemIcon : ADMIN_CHECKLISTS_PAGE_LABELS.addManualIcon,
		onSelect: atLimit ? goToPlanForLimit : openAddTemplate,
	},
	{
		id: 'ai',
		label: ADMIN_CHECKLISTS_PAGE_LABELS.addAiLabel,
		icon: ADMIN_CHECKLISTS_PAGE_LABELS.addAiIcon,
		onSelect: openAiDialog,
	},
	{
		id: 'browse',
		label: ADMIN_CHECKLISTS_PAGE_LABELS.addBrowseTemplatesLabel,
		icon: ADMIN_CHECKLISTS_PAGE_LABELS.addBrowseTemplatesIcon,
		onSelect: handleAddBrowse,
	},
	{
		id: 'override',
		label: ADMIN_CHECKLISTS_PAGE_LABELS.addOverrideMenuLabel,
		icon: ADMIN_CHECKLISTS_PAGE_LABELS.addOverrideMenuIcon,
		onSelect: openOverride,
	},
	// #3098: 兄弟共通化の copy 導線 (activity の copyFromChild と同型)。child が 2 人以上のときのみ。
	//   add 経路の先頭 3 (manual / ai / browse) は activities と同型のため、本 page 固有 item は末尾に置く
	//   (admin-add-path-isomorphism.spec.ts は先頭 3 item の同型性のみ assert)。
	...(canCopyFromChild
		? [
				{
					id: 'copy',
					label: ADMIN_CHECKLISTS_PAGE_LABELS.copyFromChildMenuLabel,
					icon: ADMIN_CHECKLISTS_PAGE_LABELS.copyFromChildMenuIcon,
					onSelect: openCopyFromChild,
				},
			]
		: []),
]);

function openAddItem(templateId: string) {
	if (anyDialogOpen) return;
	addItemTemplateId = templateId;
	itemName = '';
	itemIcon = '🏫';
	itemFrequency = 'daily';
	itemDirection = 'bring';
	addItemOpen = true;
}

// EPIC #3533 §10.2.3: 上限到達時の manual 追加は locked-but-active。選択でプラン画面へ誘導する
//   (画面内に quota カウンタ / 個別 CTA を持たず、制約詳細はプラン画面に一元化 P1)。
function goToPlanForLimit() {
	void goto('/admin/subscription');
}

function openAddTemplate() {
	if (anyDialogOpen) return;
	// #723: Free プランで上限到達時はダイアログを開かない（サーバー側でも 403 で拒否）。
	//   EPIC #3533 で manual の onSelect は上限時 goToPlanForLimit に切替わるため通常ここには来ないが、
	//   直接呼び出し経路の防御として guard を残す。
	if (atLimit) return;
	templateName = '';
	// #1755 (#1709-A): kind 削除 — 持ち物純化、初期アイコンは持ち物デフォルト 🎒
	templateIcon = '🎒';
	addTemplateOpen = true;
}

function openOverride() {
	if (anyDialogOpen) return;
	overrideDate = data?.today ?? '';
	overrideAction = 'add';
	overrideName = '';
	overrideIcon = '📦';
	overrideOpen = true;
}

// #2903 (EPIC #2897): AI 提案を dropdown 内の選択肢 → Dialog で開く (activities の addMode='ai' と同型)。
function openAiDialog() {
	if (anyDialogOpen) return;
	aiDialogOpen = true;
}

// #2903 (EPIC #2897): 「みんなのテンプレートから探す」は admin 内 browse UI を出さず /marketplace へ遷移
//   (activities handleAddSelect('browse') と同型、DESIGN.md §10 マーケットプレイス一本化)。
//   取込実行は marketplace 詳細 → `?import=<presetId>` → ChildSelectionDialog の正規経路に合流する。
function handleAddBrowse() {
	void goto('/marketplace?type=checklist');
}

// #3098: 「別の子から copy」= source child の配信 template を選択中 child にも配信する (assignments 追加)。
//   template 自体は family master のまま複製せず、assignments を増やすだけ (activity copy と同型)。
function openCopyFromChild() {
	if (anyDialogOpen) return;
	copySourceChildId = null;
	showCopyFromChildDialog = true;
}

async function handleCopyFromChild() {
	if (!copySourceChildId || !selectedChildId || copySourceChildId === selectedChildId) {
		actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.copyDifferentChildError;
		showToast(actionMessage, undefined, 'error');
		return;
	}
	const formData = new FormData();
	formData.append('sourceChildId', String(copySourceChildId));
	formData.append('targetChildId', String(selectedChildId));
	try {
		const resp = await fetch('?/copyDistributionFromChild', {
			method: 'POST',
			headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
			body: formData,
		});
		const actionResult = deserialize(await resp.text()) as
			| {
					type: 'success';
					data?: {
						added?: number;
						alreadyDistributed?: number;
						limitReached?: boolean;
						message?: string;
					};
			  }
			| { type: 'failure'; data?: { error?: string } }
			| { type: 'redirect'; location: string }
			| { type: 'error'; error: unknown };
		if (actionResult.type === 'success') {
			// デモ環境 no-op (data.demo===true) は件数 0 を実結果として出さない
			// (取込 / 復元の demo 分岐と同型、#2558 bug-1)。
			if ((actionResult.data as Record<string, unknown> | undefined)?.demo === true) {
				actionMessage = CHILD_COPY_RESULT_LABELS.demo(
					ADMIN_CHECKLISTS_PAGE_LABELS.copyResourceNoun,
				);
				showToast(actionMessage, undefined, 'info');
				showCopyFromChildDialog = false;
				copySourceChildId = null;
				return;
			}
			const added = Number(actionResult.data?.added ?? 0);
			// #3098 QM BLOCK 対応: free プラン上限で source の一部を取り込めなかった場合
			// (limitReached) は server の partial-success message を出し、silent な over-grant /
			// silent な drop を避ける (warning トーンで「上限に達した」を可視化)。
			if (actionResult.data?.limitReached && actionResult.data?.message) {
				actionMessage = actionResult.data.message;
				showToast(actionMessage, undefined, 'info');
			} else {
				// #4694: 3 画面共通 SSOT で「N 件取り込み / M 件はすでに配信済み」を出す。
				//   server は既配信 skip を alreadyDistributed で返しているのに、UI は件数を
				//   捨てて「取り込めるチェックリストがありませんでした」しか出していなかった。
				const alreadyDistributed = Number(actionResult.data?.alreadyDistributed ?? 0);
				actionMessage = CHILD_COPY_RESULT_LABELS.format(
					ADMIN_CHECKLISTS_PAGE_LABELS.copyResourceNoun,
					added,
					alreadyDistributed,
				);
				showToast(actionMessage, undefined, CHILD_COPY_RESULT_LABELS.tone(added));
			}
			showCopyFromChildDialog = false;
			copySourceChildId = null;
			await invalidateAll();
		} else if (actionResult.type === 'failure') {
			actionMessage = actionResult.data?.error ?? ADMIN_CHECKLISTS_PAGE_LABELS.copyFailed;
			showToast(actionMessage, undefined, 'error');
		} else {
			actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.copyFailed;
			showToast(actionMessage, undefined, 'error');
		}
	} catch {
		actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.copyFailed;
		showToast(actionMessage, undefined, 'error');
	}
}

// #3098: 各 child に配信済みの template 件数 (copy dialog の選択肢補助表示用)。
function assignedCountForChild(childId: ChildId): number {
	return data.familyTemplates.filter((t) => t.assignedChildIds.includes(childId)).length;
}

function frequencyLabel(freq: string): string {
	const opt = FREQUENCY_OPTIONS.find((o) => o.value === freq);
	return opt?.label ?? freq;
}

function directionLabel(dir: string): string {
	const opt = DIRECTION_OPTIONS.find((o) => o.value === dir);
	return opt?.label ?? dir;
}

// #720: AI提案からテンプレート+アイテムを一括作成
let aiFormEl = $state<HTMLFormElement | null>(null);
let aiTemplateName = $state('');
let aiTemplateIcon = $state('');
let aiItemsJson = $state('');

function acceptAiChecklist(preview: ChecklistPreviewData) {
	aiTemplateName = preview.templateName;
	aiTemplateIcon = preview.templateIcon;
	aiItemsJson = JSON.stringify(preview.items);
	// #2903: 採用したら AI ダイアログを閉じる (activities の acceptAiPreview → dialog 閉じと同型)。
	aiDialogOpen = false;
	// tick 後にフォーム送信
	requestAnimationFrame(() => {
		aiFormEl?.requestSubmit();
	});
}

// #2391 (Phase 2): marketplace import 完了メッセージ
let marketplaceImportMessage = $state('');

// #2391 (Phase 2): 取込済 presetId 集合 (sourcePresetId から、family scope で確認)
const importedPresetIds = $derived(
	new Set(
		data.familyTemplates.map((t) => t.sourcePresetId).filter((id): id is string => Boolean(id)),
	),
);

// ============================================================
// #2362 PR-5 Phase 2 (ADR-0055): family checklist + 配信先選択 UX
// ============================================================

// ChildSelectionDialog (auto-open `?import=<presetId>` 経由)
let showChildSelectionDialog = $state(false);
let pendingImportPresetId = $state<string | null>(null);
let actionMessage = $state('');
// #2894 AC3: PlanLimitError 受領時のアップグレード導線 URL (null=非表示)。
let actionUpgradeUrl = $state<string | null>(null);
// #2632 CX-DoR #9 NN/G #1: 取込実行中フラグ (confirm ボタン loading 表示)
let isImporting = $state(false);

// ChecklistDistributionDialog (template 別の配信先 children 設定)
let showDistributionDialog = $state(false);
let distributionTemplateId = $state<string | null>(null);
let distributionVisibility = $state<Record<string, boolean>>({});

// 「ヘルプ」dialog
let helpDialogOpen = $state(false);
// #3079: 個別 backup/restore dialog
let restoreDialogOpen = $state(false);
let exportDialogOpen = $state(false);
let restoreLoading = $state(false);
let restoreFile = $state<File | null>(null);
let restorePreview = $state<{ total: number; newItems: number; duplicates: number } | null>(null);

// childOptions for ChildSelectionDialog (PR-2 primitive)
const childSelectionOptions = $derived<ChildOption[]>(
	data.children.map((c) => ({
		id: c.id,
		nickname: c.nickname,
		age: c.age,
		icon: undefined,
	})),
);

// visibility chip 用 children
const visibilityChildren = $derived<VisibilityChild[]>(
	data.children.map((c) => ({
		id: c.id,
		nickname: c.nickname,
		age: c.age,
		icon: undefined,
	})),
);

// `?import=<presetId>` で ChildSelectionDialog auto-open
//
// #2773 後 dead-end 再発防止 (bug1-import-dead-end.spec.ts で検出): confirm / cancel 後に
// `await invalidateAll()` で load が再走すると、URL から `?import=` を除去する前に
// `data.importPresetId` が依然 truthy のまま本 effect が再発火し dialog が再 open する
// (取込済なのに dialog が出続ける dead-end ループ)。`consumedImportPresetId` で
// 「処理済みの presetId」をラッチし、同一 presetId に対しては 1 回だけ auto-open する。
let consumedImportPresetId = $state<string | null>(null);
// #4692 F6: お子さま 0 人では空 dialog を開かない。旧実装は確定すると配信先 0 件の
// テンプレートが作られ「0名のお子さまに配信しました」と表示されていた。
const hasNoChildren = $derived(data.children.length === 0);
const showImportNeedsChildNotice = $derived(Boolean(data.importPresetId) && hasNoChildren);
$effect(() => {
	if (
		data.importPresetId &&
		data.importPresetId !== consumedImportPresetId &&
		!showChildSelectionDialog &&
		pendingImportPresetId === null &&
		!hasNoChildren
	) {
		pendingImportPresetId = data.importPresetId;
		showChildSelectionDialog = true;
	}
});

// invalid preset の guidance
$effect(() => {
	if (data.importPresetInvalid) {
		actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.importInvalidPreset;
		showToast(ADMIN_CHECKLISTS_PAGE_LABELS.importInvalidPreset, undefined, 'info');
	}
});

// #4716 (#4023 と同 class): 削除確認の本文は「何が・誰の画面から消えるか」を明示する。
//   確認ダイアログ自体は上の passConfirm / Dialog (#4512) を共用する。

/** 配信先の子供名を読める形にする (未配信なら null)。 */
function assignedChildNames(assignedChildIds: readonly ChildId[]): string | null {
	const names = data.children.filter((c) => assignedChildIds.includes(c.id)).map((c) => c.nickname);
	return names.length > 0 ? names.join('・') : null;
}

/** 削除確認の本文 (配信先が居れば その子の画面から消えることも述べる)。 */
function deleteConfirmBodyFor(templateName: string, assignedChildIds: readonly ChildId[]): string {
	const names = assignedChildNames(assignedChildIds);
	return names
		? ADMIN_CHECKLISTS_PAGE_LABELS.deleteConfirmBody(templateName, names)
		: ADMIN_CHECKLISTS_PAGE_LABELS.deleteConfirmBodyNoChild(templateName);
}

// OverflowMenu items
const overflowItems = $derived<OverflowMenuItem[]>([
	// #4716: 「みんなのテンプレから取込」は + 追加 dropdown の「みんなのテンプレートから探す」と
	//   同じ遷移先の重複導線だったため撤去 (活動 / ごほうびの ︙ にも無い)。
	{
		type: 'action',
		id: OVERFLOW_MENU_LABELS.items.restore.id,
		label: OVERFLOW_MENU_LABELS.items.restore.label,
		icon: OVERFLOW_MENU_LABELS.items.restore.icon,
		onSelect: () => {
			restoreFile = null;
			restorePreview = null;
			restoreDialogOpen = true;
		},
	},
	{
		type: 'action',
		id: OVERFLOW_MENU_LABELS.items.export.id,
		label: OVERFLOW_MENU_LABELS.items.export.label,
		icon: OVERFLOW_MENU_LABELS.items.export.icon,
		onSelect: () => {
			exportDialogOpen = true;
		},
	},
	{ type: 'divider', id: 'divider-2' },
	{
		type: 'action',
		id: OVERFLOW_MENU_LABELS.items.help.id,
		label: OVERFLOW_MENU_LABELS.items.help.label,
		icon: OVERFLOW_MENU_LABELS.items.help.icon,
		onSelect: () => {
			helpDialogOpen = true;
		},
	},
]);

// #3079: チェックリスト個別 backup/restore handlers
const RESTORE_NOUN = ADMIN_CHECKLISTS_PAGE_LABELS.restoreResourceNoun;

function onRestoreFileChange(event: Event) {
	const input = event.currentTarget as HTMLInputElement;
	restoreFile = input.files?.[0] ?? null;
	restorePreview = null;
}

// 復元 step 1: preview (DB write なし) — 件数 / 重複を取得
async function handleRestorePreview() {
	if (!restoreFile) {
		actionMessage = BACKUP_RESTORE_LABELS.fileRequired;
		return;
	}
	restoreLoading = true;
	try {
		const formData = new FormData();
		formData.append('file', restoreFile);
		const resp = await fetch('?/restorePreview', {
			method: 'POST',
			headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
			body: formData,
		});
		const r = deserialize(await resp.text()) as
			| { type: 'success'; data?: { total?: number; newItems?: number; duplicates?: number } }
			| { type: 'failure'; data?: { error?: string } }
			| { type: 'redirect'; location: string }
			| { type: 'error'; error: unknown };
		if (r.type === 'success' && r.data) {
			restorePreview = {
				total: r.data.total ?? 0,
				newItems: r.data.newItems ?? 0,
				duplicates: r.data.duplicates ?? 0,
			};
		} else if (r.type === 'failure') {
			actionMessage = r.data?.error ?? BACKUP_RESTORE_LABELS.restoreFailed;
			showToast(actionMessage, undefined, 'error');
		} else {
			actionMessage = BACKUP_RESTORE_LABELS.restoreFailed;
		}
	} catch {
		actionMessage = BACKUP_RESTORE_LABELS.restoreFailed;
	} finally {
		restoreLoading = false;
	}
}

// 復元 step 2: 実行 — 実 DB write
async function handleRestoreConfirm() {
	if (!restoreFile) return;
	restoreLoading = true;
	try {
		const formData = new FormData();
		formData.append('file', restoreFile);
		const resp = await fetch('?/restoreFile', {
			method: 'POST',
			headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
			body: formData,
		});
		const r = deserialize(await resp.text()) as
			| {
					type: 'success';
					data?: { fileName?: string; imported?: number; skipped?: number; importedItems?: number };
			  }
			| { type: 'failure'; data?: { error?: string } }
			| { type: 'redirect'; location: string }
			| { type: 'error'; error: unknown };
		if (r.type === 'success' && r.data) {
			const name = r.data.fileName ?? BACKUP_RESTORE_LABELS.fileFallbackName;
			const imported = r.data.importedItems ?? 0;
			const skipped = (r.data.skipped ?? 0) > 0 ? (restorePreview?.total ?? 0) : 0;
			actionMessage =
				(r.data.imported ?? 0) === 0 && (r.data.skipped ?? 0) > 0
					? BACKUP_RESTORE_LABELS.restoreAllDuplicatesResult(name, RESTORE_NOUN)
					: BACKUP_RESTORE_LABELS.restoreSuccess(name, imported, skipped);
			showToast(actionMessage, undefined, 'success');
			restoreDialogOpen = false;
			await invalidateAll();
		} else if (r.type === 'failure') {
			actionMessage = r.data?.error ?? BACKUP_RESTORE_LABELS.restoreFailed;
			showToast(actionMessage, undefined, 'error');
		} else {
			actionMessage = BACKUP_RESTORE_LABELS.restoreFailed;
		}
	} catch {
		actionMessage = BACKUP_RESTORE_LABELS.restoreFailed;
	} finally {
		restoreLoading = false;
	}
}

// エクスポート — テンプレートを選択して v2 envelope JSON でダウンロード
function exportTemplate(templateId: string) {
	const a = document.createElement('a');
	a.href = `/api/v1/checklists/export?templateId=${templateId}`;
	a.download = 'checklist-export.json';
	document.body.appendChild(a);
	a.click();
	a.remove();
	exportDialogOpen = false;
}

// ChildSelectionDialog confirm: family preset 取込 + 配信先 children 設定
//
// PR-4 reward (#2474 must-2): SvelteKit form action を fetch で直接呼ぶ場合、
// `x-sveltekit-action: true` + `accept: application/json` header が無いと 303 redirect
// が返り JSON parse 失敗する。公式 enhance と同じ header を付与 + `deserialize()` で
// 正しい ActionResult を取得する。
async function handleChildSelectionConfirm(result: 'all' | ChildId[]) {
	if (!pendingImportPresetId) {
		showChildSelectionDialog = false;
		return;
	}
	// 取込確定した presetId をラッチし、invalidateAll 後の effect 再発火による
	// dialog 再 open (dead-end ループ) を防ぐ (#2773 後 bug1 spec で検出)。
	consumedImportPresetId = pendingImportPresetId;
	const childIdsValue = result === 'all' ? 'all' : result.join(',');
	const formData = new FormData();
	formData.append('presetId', pendingImportPresetId);
	formData.append('childIds', childIdsValue);

	// #2632 CX-DoR #9 NN/G #1: 取込実行中は confirm ボタンを loading 表示する。
	isImporting = true;
	// #2894 AC3: 新しい取込試行ごとに前回のアップグレード導線をクリアする。
	actionUpgradeUrl = null;

	try {
		const resp = await fetch('?/importPresetToChildren', {
			method: 'POST',
			headers: {
				accept: 'application/json',
				'x-sveltekit-action': 'true',
			},
			body: formData,
		});
		const actionResult = deserialize(await resp.text()) as
			| {
					type: 'success';
					data?: {
						imported?: number;
						skipped?: number;
						total?: number;
						failed?: number;
						distributedCount?: number;
						packName?: string;
					};
			  }
			| { type: 'failure'; data?: { error?: string } }
			| { type: 'redirect'; location: string }
			| { type: 'error'; error: unknown };

		if (actionResult.type === 'success') {
			// #2558 bug-1: デモ環境 no-op (data.demo === true) は成功偽装せず明示。
			if ((actionResult.data as Record<string, unknown> | undefined)?.demo === true) {
				actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.importToastDemo;
				showToast(ADMIN_CHECKLISTS_PAGE_LABELS.importToastDemo, undefined, 'info');
			} else {
				const packName = actionResult.data?.packName ?? '';
				const distributedCount = Number(actionResult.data?.distributedCount ?? 0);
				// #2955 (#2830 横展開): server 算出 `failed` > 0 のときは partial-failure を
				// 2 層 feedback (Toast + banner) で正直に出す (admin/activities と同型、共通 helper)。
				// success 文言は checklist 固有 (packName + 配信人数) のため closure で包む。
				const feedback = resolveImportFeedback(
					actionResult.data as Record<string, unknown> | undefined,
					{
						success: () =>
							ADMIN_CHECKLISTS_PAGE_LABELS.importToastSuccess(packName, distributedCount),
						allDuplicates: ADMIN_CHECKLISTS_PAGE_LABELS.importToastDuplicate(packName),
					},
				);
				actionMessage = feedback.message;
				// #4693: 上限でスキップした子がいる場合は理由 + アップグレード導線を出す。
				actionUpgradeUrl = feedback.upgradeUrl;
				showToast(actionMessage, undefined, feedback.tone);
			}
		} else if (actionResult.type === 'failure') {
			// #2894 AC3: PlanLimitError オブジェクトの `[object Object]` 化壊れ表示を根治。
			// free tier の per-child テンプレ上限超過時は構造化メッセージ + upgrade 導線を出す。
			const display = getActionErrorDisplay(
				actionResult.data?.error,
				ADMIN_CHECKLISTS_PAGE_LABELS.importToastError(pendingImportPresetId),
			);
			actionMessage = display.message;
			actionUpgradeUrl = display.upgradeUrl;
			showToast(actionMessage, undefined, 'error');
		} else {
			actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.importToastError(pendingImportPresetId);
			showToast(actionMessage, undefined, 'error');
		}
	} catch {
		actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.importToastError(pendingImportPresetId);
		showToast(actionMessage, undefined, 'error');
	}

	pendingImportPresetId = null;
	showChildSelectionDialog = false;
	await invalidateAll();
	isImporting = false;

	// URL から ?import=<presetId> を取り除く
	if (typeof window !== 'undefined') {
		const url = new URL(window.location.href);
		url.searchParams.delete('import');
		window.history.replaceState({}, '', url.toString());
	}
}

function handleChildSelectionCancel() {
	// cancel した presetId もラッチし、effect 再発火による dialog 再 open を防ぐ
	// (#2773 後 bug1 spec で検出。cancel しても `data.importPresetId` は truthy のまま)。
	if (pendingImportPresetId) {
		consumedImportPresetId = pendingImportPresetId;
	}
	pendingImportPresetId = null;
	showChildSelectionDialog = false;
	if (typeof window !== 'undefined') {
		const url = new URL(window.location.href);
		url.searchParams.delete('import');
		window.history.replaceState({}, '', url.toString());
	}
}

// ChecklistDistributionDialog open: 既存配信先で visibility を初期化
function openDistributionDialog(template: { id: string; assignedChildIds: readonly ChildId[] }) {
	distributionTemplateId = template.id;
	const assignedSet = new Set(template.assignedChildIds);
	const initial: Record<string, boolean> = {};
	for (const c of data.children) {
		initial[c.id] = assignedSet.has(c.id);
	}
	distributionVisibility = initial;
	showDistributionDialog = true;
}

function closeDistributionDialog() {
	showDistributionDialog = false;
	distributionTemplateId = null;
}

function toggleVisibility(childId: ChildId, visible: boolean) {
	distributionVisibility = { ...distributionVisibility, [childId]: visible };
}

async function saveDistribution() {
	if (distributionTemplateId === null) return;
	const desiredChildIds = data.children
		.filter((c) => distributionVisibility[c.id] === true)
		.map((c) => c.id);
	const formData = new FormData();
	formData.append('templateId', String(distributionTemplateId));
	formData.append('childIds', desiredChildIds.length === 0 ? '' : desiredChildIds.join(','));

	try {
		const resp = await fetch('?/syncDistribution', {
			method: 'POST',
			headers: {
				accept: 'application/json',
				'x-sveltekit-action': 'true',
			},
			body: formData,
		});
		const actionResult = deserialize(await resp.text()) as
			| { type: 'success'; data?: { added?: number; removed?: number } }
			| { type: 'failure'; data?: { error?: string } }
			| { type: 'redirect'; location: string }
			| { type: 'error'; error: unknown };

		if (actionResult.type === 'success') {
			const added = Number(actionResult.data?.added ?? 0);
			const removed = Number(actionResult.data?.removed ?? 0);
			actionMessage =
				added === 0 && removed === 0
					? ADMIN_CHECKLISTS_PAGE_LABELS.distributionNoChange
					: ADMIN_CHECKLISTS_PAGE_LABELS.distributionUpdated(added, removed);
			showToast(actionMessage, undefined, added === 0 && removed === 0 ? 'info' : 'success');
		} else if (actionResult.type === 'failure') {
			actionMessage =
				actionResult.data?.error ?? ADMIN_CHECKLISTS_PAGE_LABELS.distributionSaveError;
			showToast(actionMessage, undefined, 'error');
		}
	} catch {
		actionMessage = ADMIN_CHECKLISTS_PAGE_LABELS.distributionSaveError;
		showToast(actionMessage, undefined, 'error');
	}

	closeDistributionDialog();
	await invalidateAll();
}

function getChildName(childId: ChildId): string {
	return data.children.find((c) => c.id === childId)?.nickname ?? UNRESOLVED_ENTITY_LABELS.child;
}
</script>

<svelte:head>
	<title>{PAGE_TITLES.checklists}{APP_LABELS.pageTitleSuffix}</title>
</svelte:head>

<div class="space-y-4" data-testid="admin-checklists-page">
	<!-- #2998 (EPIC #2897): 3 画面共通 AdminResourceHeader に統一 (title + 説明 + + 追加 dropdown + ︙)。
	     旧 inline header + 本文下部の独立 + 追加 Menu を本 header 1 箇所に集約した (NN/G #4 consistency)。
	     ︙ overflow は既存 testid (checklists-overflow-menu / overflow-menu-item-*) を保つため
	     OverflowMenu primitive を overflowSnippet で渡す。 -->
	<!-- #2905 / #4654: ❓ ページガイド (CHECKLISTS_GUIDE) の step 1 は selector 省略 (画面中央 modal)。
	     巨大 wrapper を spotlight target にしないため data-tutorial は持たせない。 -->
	<div data-tutorial="checklists-header">
		<AdminResourceHeader
			title={ADMIN_CHECKLISTS_PAGE_LABELS.pageTitle}
			description={ADMIN_CHECKLISTS_PAGE_LABELS.familyChecklistsSectionDesc}
			addMenuItems={addMenuItems}
			addButtonLabel={ADMIN_CHECKLISTS_PAGE_LABELS.addMenuButton}
			addMenuAriaLabel={ADMIN_CHECKLISTS_PAGE_LABELS.addMenuAriaLabel}
			addMenuTestid="checklists-add-menu"
			addMenuDataTutorial="checklists-add-menu"
		>
			{#snippet overflowSnippet()}
				<OverflowMenu
					items={overflowItems}
					ariaLabel={ADMIN_CHECKLISTS_PAGE_LABELS.overflowMenuAriaLabel}
					testid="checklists-overflow-menu"
					dataTutorial="checklists-overflow-menu"
				/>
			{/snippet}
		</AdminResourceHeader>
	</div>

	<!-- #4692 F6: お子さま 0 人での空 ChildSelectionDialog を出さず登録導線を案内する -->
	{#if showImportNeedsChildNotice}
		<ImportNeedsChildNotice testid="checklists-import-needs-child" />
	{/if}

	<!-- #3097 (EPIC #3096): 子供タブ (slot 2) — 正準スロット契約に conform。
	     旧: 「2 人以上」表示条件 + Tailwind 直書き styling だったが、activities / rewards と同型に
	     「1 人以上」常時表示 + `.child-tab-row` styling + role="tablist" に統一する (NN/G #4 consistency)。
	     checklist は family master 配信モデルのため、本タブは override / 進捗確認の child 選択に使う。 -->
	{#if data.children.length > 0}
		<div
			class="child-tab-row"
			data-testid="admin-checklists-child-tabs"
			data-tutorial="checklists-child-tabs"
			role="tablist"
			aria-label={ADMIN_CHECKLISTS_PAGE_LABELS.childTabsAriaLabel}
		>
			{#each data.children as child (child.id)}
				<Button
					variant={selectedChildId === child.id ? 'primary' : 'ghost'}
					size="sm"
					class="child-tab {selectedChildId === child.id ? '' : 'child-tab--inactive'}"
					data-testid="checklists-child-tab-{child.id}"
					role="tab"
					aria-selected={selectedChildId === child.id}
					onclick={() => selectChild(child.id)}
				>
					{child.nickname}
				</Button>
			{/each}
		</div>

		<!-- #3097 (EPIC #3096): 子供コンテキストバナー (slot 3) — activities / rewards と同型に追加。 -->
		{#if selectedChild}
			<div class="child-context-banner" data-testid="admin-checklists-child-context-banner">
				<span class="child-context-banner__label">
					{selectedChild.nickname}{ADMIN_CHECKLISTS_PAGE_LABELS.childContextSuffix}
				</span>
				<span class="child-context-banner__hint">
					{ADMIN_CHECKLISTS_PAGE_LABELS.childContextHint}
				</span>
			</div>
		{/if}
	{/if}

	<!-- EPIC #3533 (§10.2 P1/P3): 旧「プラン系バナー (slot 4、quota カウンタ + アップグレード CTA)」を撤去。
	     同一の Free 上限制限が 1 画面に 4 表現 (badge / quota バナー / atLimit 文言 / action-message) で散在
	     していた根本原因への対処。制約詳細・アップグレード導線はプラン画面 (/admin/subscription) に一元化し、
	     機能画面側は「+ 追加」dropdown の manual 項目を locked-but-active (lock マーカー + 選択でプラン画面遷移)
	     に留める。上限到達時の弾き返し文言は slot 6 の action-message (サーバー 403 の保険) が担う。 -->

	<!-- #3097 (EPIC #3096): 検索 (slot 5、一覧の直上) — activities / rewards と同型に追加。 -->
	<section data-testid="admin-checklists-search">
		<FormField
			label={ADMIN_CHECKLISTS_PAGE_LABELS.searchLabel}
			type="search"
			bind:value={searchQuery}
			placeholder={ADMIN_CHECKLISTS_PAGE_LABELS.searchPlaceholder}
		/>
	</section>

	<!-- #3097 (EPIC #3096): action message (slot 6、role="status") — 正準スロットに固定配置。
	     旧: ヘッダー直下 (slot 2 相当) にあったため activities / rewards (slot 6) と配置がズレていた。 -->
	{#if actionMessage}
		<div
			class="bg-[var(--color-feedback-info-bg)] border border-[var(--color-feedback-info-border)] text-[var(--color-feedback-info-text)] rounded-xl p-3 text-sm flex flex-wrap items-center gap-2"
			role="status"
			data-testid="checklists-action-message"
		>
			<span>{actionMessage}</span>
			<!-- #2894 AC3: PlanLimitError 受領時はアップグレード導線を併記 (NN/G #9) -->
			{#if actionUpgradeUrl}
				<a
					href={actionUpgradeUrl}
					class="font-semibold underline text-[var(--color-text-link)]"
					data-testid="checklists-upgrade-link"
				>
					{PLAN_GATE_LABELS.upgradeLinkLabel}
				</a>
			{/if}
		</div>
	{/if}

	{#if selectedChild}
		<!-- #1755 (#1709-A): kind タブ削除 — 持ち物純化（旧 'routine' は activities.priority='must' に役割移管） -->

		<!-- #2903 (EPIC #2897): AI 提案パネルの本文直置きを撤去。activities (ActivitiesHeader) と同型に
		     「+ 追加」dropdown → AI ダイアログ (下部 aiDialogOpen) で開く方式に統一した (PO 指摘 #6b)。 -->

		<!-- #720: AI提案の隠しフォーム -->
		<form
			bind:this={aiFormEl}
			method="POST"
			action="?/createFromAi"
			use:enhance={() => {
				return async () => invalidateAll();
			}}
			class="hidden"
		>
			<input type="hidden" name="childId" value={selectedChildId} />
			<input type="hidden" name="templateName" value={aiTemplateName} />
			<input type="hidden" name="templateIcon" value={aiTemplateIcon} />
			<input type="hidden" name="items" value={aiItemsJson} />
		</form>

		<!--
			#2558 段階2 横展開: in-page UnifiedImportHub (admin 内 marketplace 風 browse UI、
			二重管理) を撤去し marketplace への画面遷移に統一 (DESIGN.md §10 構造的ルール)。
			取込実行は marketplace 詳細 → `?import=<presetId>` → ChildSelectionDialog auto-open
			の正規経路 (marketplace-import-flow.md §3.1) に合流させる。

			marketplace 取込メッセージ + secondary link「みんなのテンプレートを見る」
			(empty state / 運用期到達性、DESIGN.md §10「bulk import bridge ルール」整合) は保持。
		-->
		<!-- testid `marketplace-import-section` は ChildSelectionDialog auto-open + 取込結果メッセージ
		     表示 section として E2E (marketplace-checklist-import / bug1-import-dead-end /
		     goal-flows-exemplar) が依存しているため testid を維持する。in-page UnifiedImportHub
		     browse UI は本 PR で撤去し、marketplace への遷移 link に置換 (DESIGN.md §10)。 -->
		<section data-testid="marketplace-import-section" data-tutorial="checklists-marketplace">
			{#if marketplaceImportMessage}
				<div
					class="mb-2 px-3 py-2 rounded-md text-sm bg-[var(--color-feedback-success-bg)] text-[var(--color-feedback-success-text)]"
					data-testid="marketplace-admin-result-success"
				>
					{marketplaceImportMessage}
				</div>
			{/if}
			<a
				href="/marketplace?type=checklist"
				class="inline-flex items-center gap-1 text-xs text-[var(--color-action-primary)] hover:underline"
				data-testid="checklists-marketplace-browse-link"
			>
				{CONCEPT_ICONS.template} {ADMIN_CHECKLISTS_PAGE_LABELS.marketplaceSeeMore}
			</a>
		</section>

		<!-- #3097 (EPIC #3096): 一覧 (slot 7、検索の直下)。空時は UnifiedEmptyState (SSOT)。 -->
		<!-- #1755 (#1709-A): kind 削除 — 全テンプレート一覧表示 -->
		<!-- CX-DoR #9・#11 横展開 (Round 18): 独自 empty markup を UnifiedEmptyState SSOT に統一。
		     文言 (🎒 + emptyChecklistMessage) を override props で渡し視覚回帰ゼロ。add は header `+`
		     menu / marketplace browse link が別途あるため shell 内 CTA は出さない (showPrimary/canImport=false)。 -->
		<div data-testid="admin-checklists-list">
		{#if filteredTemplates.length === 0}
			<Card variant="elevated" padding="lg">
				{#snippet children()}
				<!-- #2998 (EPIC #2897): empty state の CTA 出し分けを 3 画面で統一 (AC4)。
				     activities (ActivityEmptyState) と同型に、初期 setup 期の発見性として
				     「みんなのテンプレートから探す」secondary link (DESIGN.md §10 bulk import bridge) を出す。
				     primary 追加は header `+ 追加` dropdown に集約済のため showPrimary=false で重複を避ける。
				     #3097: 検索結果空 (hasSearchActive) のときは filter-empty 表示に切替え、import link は出さない。 -->
				<UnifiedEmptyState
					testid="admin-checklists-empty-state"
					icon="🎒"
					hasFilter={hasSearchActive}
					noItemsText={ADMIN_CHECKLISTS_PAGE_LABELS.emptyChecklistMessage}
					showPrimary={false}
					canImport={!hasSearchActive}
					importLinkLabel={ADMIN_CHECKLISTS_PAGE_LABELS.marketplaceSeeMore}
					importTestid="checklists-empty-import-link"
					secondaryMode="link"
					browseHref="/marketplace?type=checklist"
				/>
				{/snippet}
			</Card>
		{/if}

		{#each filteredTemplates as template, ti (template.id)}
			<!-- data-tutorial: 先頭カードだけをページガイド (#4657) の spotlight 対象にする -->
			<div data-tutorial={ti === 0 ? 'checklist-card-first' : undefined}>
			<Card variant="default" padding="none">
				{#snippet children()}
				<!-- Template header -->
				<div class="flex items-center justify-between px-4 py-3 bg-[var(--color-surface-muted)] border-b border-[var(--color-border-light)]">
					<div class="flex items-center gap-2">
						<span class="text-xl">{template.icon}</span>
						<span class="font-bold text-[var(--color-text-primary)]">{template.name}</span>
						<span class="text-xs px-2 py-0.5 bg-[var(--color-feedback-info-bg)] text-[var(--color-feedback-info-text)] rounded">{timeSlotLabel(getTimeSlot(template))}</span>
						{#if !template.isActive}
							<span class="text-xs px-2 py-0.5 bg-[var(--color-surface-tertiary)] text-[var(--color-text-muted)] rounded">{ADMIN_CHECKLISTS_PAGE_LABELS.inactiveBadge}</span>
						{/if}
					</div>
					<div class="flex items-center gap-1">
						<form method="POST" action="?/toggleTemplate" use:enhance={() => async () => invalidateAll()}>
							<input type="hidden" name="templateId" value={template.id} />
							<input type="hidden" name="isActive" value={template.isActive} />
							<Button
								type="submit"
								variant="ghost"
								size="sm"
								class="bg-[var(--color-surface-secondary)] hover:bg-[var(--color-surface-tertiary)] text-[var(--color-text-muted)]"
								title={template.isActive
									? ADMIN_CHECKLISTS_PAGE_LABELS.templateDeactivateAction
									: ADMIN_CHECKLISTS_PAGE_LABELS.templateActivateAction}
							>
								{template.isActive
									? ADMIN_CHECKLISTS_PAGE_LABELS.templateDeactivateButton
									: ADMIN_CHECKLISTS_PAGE_LABELS.templateActivateButton}
							</Button>
						</form>
						<form
							method="POST"
							action="?/deleteTemplate"
							use:enhance={({ formElement, cancel }) => {
								// #4023 横展開 (#4512) / #4716: 削除は取り消せないので確認を 1 枚挟む
								// (対象名 + 配信先を明示する)。
								if (!passConfirm(formElement, ADMIN_CHECKLISTS_PAGE_LABELS.deleteConfirmTitle, deleteConfirmBodyFor(template.name, template.assignedChildIds))) {
									cancel();
									return;
								}
								return async () => invalidateAll();
							}}
						>
							<input type="hidden" name="templateId" value={template.id} />
							<Button
								type="submit"
								variant="ghost"
								size="sm"
								class="bg-[var(--color-feedback-error-bg)] hover:bg-[var(--color-feedback-error-bg-strong)] text-[var(--color-feedback-error-text)]"
								data-testid="admin-checklist-delete-{template.id}"
							>
								{ADMIN_CHECKLISTS_PAGE_LABELS.deleteButton}
							</Button>
						</form>
					</div>
				</div>

				<!-- Time slot selector -->
				<div class="flex items-center gap-1 px-4 py-2 bg-white border-b border-[var(--color-surface-muted)]">
					<span class="text-xs text-[var(--color-text-muted)] mr-1">{ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotLabel}</span>
					{#each TIME_SLOT_OPTIONS as opt}
						<form method="POST" action="?/updateTimeSlot" use:enhance={() => async () => invalidateAll()}>
							<input type="hidden" name="templateId" value={template.id} />
							<input type="hidden" name="timeSlot" value={opt.value} />
							<Button
								type="submit"
								variant="ghost"
								size="sm"
								class="text-xs px-2 py-1 {getTimeSlot(template) === opt.value ? 'bg-[var(--color-feedback-info-bg-strong)] text-[var(--color-feedback-info-text)] ring-1 ring-[var(--color-feedback-info-border)]' : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-secondary)]'}"
							>
								{opt.icon} {opt.label}
							</Button>
						</form>
					{/each}
				</div>

				<!-- Items list -->
				<div class="divide-y divide-gray-50">
					{#each template.items as item (item.id)}
						<div class="flex items-center justify-between px-4 py-2">
							<div class="flex items-center gap-2">
								<span>{item.icon}</span>
								<span class="text-sm font-medium">{item.name}</span>
								<span class="text-xs px-1.5 py-0.5 bg-[var(--color-feedback-info-bg)] text-[var(--color-feedback-info-text)] rounded">{frequencyLabel(item.frequency)}</span>
								<span class="text-xs px-1.5 py-0.5 bg-[var(--color-feedback-success-bg)] text-[var(--color-feedback-success-text)] rounded">{directionLabel(item.direction)}</span>
							</div>
							<form method="POST" action="?/removeItem" use:enhance={() => async () => invalidateAll()}>
								<!-- #2845 B1: templateId 所有権検証付き delete (composite key) -->
								<input type="hidden" name="templateId" value={template.id} />
								<input type="hidden" name="itemId" value={item.id} />
								<Button
									type="submit"
									variant="ghost"
									size="sm"
									class="text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-feedback-error-text)] px-1"
									title={ADMIN_CHECKLISTS_PAGE_LABELS.deleteButton}
								>
									✕
								</Button>
							</form>
						</div>
					{/each}
				</div>

				<!-- Add item button -->
				<div class="px-4 py-2 border-t border-[var(--color-surface-muted)]">
					<Button
						variant="ghost"
						size="sm"
						class="w-full py-2 text-sm text-[var(--color-feedback-info-text)] hover:bg-[var(--color-feedback-info-bg)]"
						onclick={() => openAddItem(template.id)}
					>
						{ADMIN_CHECKLISTS_PAGE_LABELS.addItemButton}
					</Button>
				</div>

				<!-- #2362 PR-5 Phase 2: 配信先 + per-child progress section -->
				<div
					class="px-4 py-3 border-t border-[var(--color-surface-muted)] bg-[var(--color-surface-muted)]"
					data-testid="checklist-distribution-section-{template.id}"
				>
					<div class="flex items-center justify-between mb-2">
						<h3 class="text-xs font-bold text-[var(--color-text-secondary)]">
							{ADMIN_CHECKLISTS_PAGE_LABELS.distributionSectionTitle}
						</h3>
						<Button
							variant="ghost"
							size="sm"
							class="text-xs text-[var(--color-action-primary)] hover:bg-[var(--color-feedback-info-bg)]"
							onclick={() => openDistributionDialog(template)}
							data-testid="checklist-configure-distribution-{template.id}"
						>
							{ADMIN_CHECKLISTS_PAGE_LABELS.distributionConfigureButton}
						</Button>
					</div>
					{#if template.assignedChildIds.length === 0}
						<p class="text-xs text-[var(--color-text-tertiary)]">
							{ADMIN_CHECKLISTS_PAGE_LABELS.distributionEmpty}
						</p>
					{:else}
						<ul class="space-y-1" data-testid="checklist-per-child-progress-{template.id}">
							{#each template.perChildProgress as p (p.childId)}
								<li
									class="flex items-center justify-between text-xs px-2 py-1 rounded bg-white"
									data-testid="checklist-progress-{template.id}-{p.childId}"
								>
									<span class="text-[var(--color-text-primary)]">
										{getChildName(p.childId)}
									</span>
									<span
										class="text-[var(--color-text-secondary)] {p.completedAll
											? 'text-[var(--color-feedback-success-text)] font-bold'
											: ''}"
									>
										{p.checkedCount} / {p.totalCount}
										{#if p.completedAll}✅{/if}
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
				{/snippet}
			</Card>
			</div>
		{/each}
		</div>

		<!-- #2998 (EPIC #2897): 「+ 追加」dropdown + PremiumBadge は AdminResourceHeader に集約済
		     (旧: 本文下部に Menu を別置きしていたが、3 画面で add 経路の入口を header に統一)。
		     #3097: Free プラン上限バナーは slot 4 (プラン系バナー) に移動済 (正準スロット契約)。 -->

		<!-- Today's overrides (slot 8、補助セクション — 一覧の下、(B) checklist 固有の日次 override) -->
		{#if selectedChild.overrides.length > 0}
			<!-- data-tutorial: ページガイド (#4657) の spotlight anchor (0 件時は step ごと出ない) -->
			<div data-tutorial="checklists-today-override">
			<Card variant="default" padding="none">
				{#snippet children()}
				<div class="px-4 py-3 bg-[var(--color-feedback-warning-bg)] border-b border-[var(--color-feedback-warning-bg-strong)]">
					<span class="font-bold text-[var(--color-text-primary)]">{ADMIN_CHECKLISTS_PAGE_LABELS.todayOverrideTitle}</span>
				</div>
				<div class="divide-y divide-gray-50">
					{#each selectedChild.overrides as ov (ov.id)}
						<div class="flex items-center justify-between px-4 py-2">
							<div class="flex items-center gap-2">
								<span>{ov.icon}</span>
								<span class="text-sm">{ov.itemName}</span>
								<span class="text-xs px-1.5 py-0.5 {ov.action === 'add' ? 'bg-[var(--color-feedback-success-bg)] text-[var(--color-feedback-success-text)]' : 'bg-[var(--color-feedback-error-bg)] text-[var(--color-feedback-error-text)]'} rounded">
									{ov.action === 'add'
								? ADMIN_CHECKLISTS_PAGE_LABELS.overrideActionAdd
								: ADMIN_CHECKLISTS_PAGE_LABELS.overrideActionRemove}
								</span>
							</div>
							<form method="POST" action="?/removeOverride" use:enhance={() => async () => invalidateAll()}>
								<!-- #2845 B1: childId 所有権検証付き delete (composite key) -->
								<input type="hidden" name="childId" value={ov.childId} />
								<input type="hidden" name="overrideId" value={ov.id} />
								<Button type="submit" variant="ghost" size="sm" class="text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-feedback-error-text)] px-1" title={ADMIN_CHECKLISTS_PAGE_LABELS.deleteButton} aria-label={ADMIN_CHECKLISTS_PAGE_LABELS.deleteButton}>✕</Button>
							</form>
						</div>
					{/each}
				</div>
				{/snippet}
			</Card>
			</div>
		{/if}
	{/if}
</div>

<!-- Add template dialog -->
<Dialog bind:open={addTemplateOpen} closable={true} title={ADMIN_CHECKLISTS_PAGE_LABELS.addTemplateDialogTitle}>
	<form
		method="POST"
		action="?/createTemplate"
		use:enhance={() => {
			addTemplateOpen = false;
			return async () => invalidateAll();
		}}
		class="space-y-4"
	>
		<input type="hidden" name="childId" value={selectedChildId} />

		<!-- #1755 (#1709-A): kind 選択削除 — 持ち物純化 -->

		<FormField label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldNameLabel} type="text" name="name" bind:value={templateName} placeholder={ADMIN_CHECKLISTS_PAGE_LABELS.namePlaceholderItem} required />

		<div>
			<span class="block text-sm font-medium text-[var(--color-text-primary)] mb-1">{ADMIN_CHECKLISTS_PAGE_LABELS.formIconLabel}</span>
			<div class="flex gap-1 flex-wrap">
				{#each ['📋', '🎒', '🏫', '📚'] as ic}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="w-10 h-10 text-xl {templateIcon === ic ? 'ring-2 ring-[var(--color-border-focus)] bg-[var(--color-feedback-info-bg)]' : 'bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-secondary)]'}"
						onclick={() => (templateIcon = ic)}
					>{ic}</Button>
				{/each}
			</div>
			<input type="hidden" name="icon" value={templateIcon} />
		</div>

		<FormField label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldTimeSlotLabel}>
			{#snippet children()}
				<NativeSelect
					name="timeSlot"
					bind:value={templateTimeSlotValue}
					options={TIME_SLOT_SELECT_OPTIONS}
				/>
			{/snippet}
		</FormField>

		<Button
			type="submit"
			variant="primary"
			size="md"
			class="w-full"
		>
			{ADMIN_CHECKLISTS_PAGE_LABELS.createButton}
		</Button>
	</form>
</Dialog>

<!-- Add item dialog -->
<Dialog bind:open={addItemOpen} closable={true} title={ADMIN_CHECKLISTS_PAGE_LABELS.addItemDialogTitle}>
	<form
		method="POST"
		action="?/addItem"
		use:enhance={() => {
			addItemOpen = false;
			return async () => invalidateAll();
		}}
		class="space-y-4"
	>
		<input type="hidden" name="templateId" value={addItemTemplateId} />

		<FormField
					label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldNameLabel}
					type="text"
					name="name"
					bind:value={itemName}
					placeholder={ADMIN_CHECKLISTS_PAGE_LABELS.itemNamePlaceholder}
					required
				/>

		<div>
			<span class="block text-sm font-medium text-[var(--color-text-primary)] mb-1">{ADMIN_CHECKLISTS_PAGE_LABELS.formIconLabel}</span>
			<div class="flex gap-1 flex-wrap">
				{#each COMMON_ICONS as ic}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="w-10 h-10 text-xl {itemIcon === ic ? 'ring-2 ring-[var(--color-border-focus)] bg-[var(--color-feedback-info-bg)]' : 'bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-secondary)]'}"
						onclick={() => (itemIcon = ic)}
					>{ic}</Button>
				{/each}
			</div>
			<input type="hidden" name="icon" value={itemIcon} />
		</div>

		<FormField label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldFrequencyLabel}>
			{#snippet children()}
				<NativeSelect name="frequency" bind:value={itemFrequency} options={FREQUENCY_OPTIONS} />
			{/snippet}
		</FormField>

		<FormField label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldDirectionLabel}>
			{#snippet children()}
				<NativeSelect name="direction" bind:value={itemDirection} options={DIRECTION_OPTIONS} />
			{/snippet}
		</FormField>

		<Button
			type="submit"
			variant="primary"
			size="md"
			class="w-full"
		>
			{ADMIN_CHECKLISTS_PAGE_LABELS.addButton}
		</Button>
	</form>
</Dialog>

<!-- Override dialog -->
<Dialog bind:open={overrideOpen} closable={true} title={ADMIN_CHECKLISTS_PAGE_LABELS.overrideDialogTitle}>
	<form
		method="POST"
		action="?/addOverride"
		use:enhance={() => {
			overrideOpen = false;
			return async () => invalidateAll();
		}}
		class="space-y-4"
	>
		<input type="hidden" name="childId" value={selectedChildId} />

		<FormField
					label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldDateLabel}
					type="date"
					name="targetDate"
					bind:value={overrideDate}
					required
				/>

		<FormField label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldOverrideActionLabel}>
			{#snippet children()}
				<NativeSelect
					name="action"
					bind:value={overrideAction}
					options={[
						{ value: 'add', label: ADMIN_CHECKLISTS_PAGE_LABELS.overrideActionAdd },
						{ value: 'remove', label: ADMIN_CHECKLISTS_PAGE_LABELS.overrideActionRemove },
					]}
				/>
			{/snippet}
		</FormField>

		<FormField
					label={ADMIN_CHECKLISTS_PAGE_LABELS.fieldItemNameLabel}
					type="text"
					name="itemName"
					bind:value={overrideName}
					placeholder={ADMIN_CHECKLISTS_PAGE_LABELS.overrideItemNamePlaceholder}
					required
				/>

		<div>
			<span class="block text-sm font-medium text-[var(--color-text-primary)] mb-1">{ADMIN_CHECKLISTS_PAGE_LABELS.formIconLabel}</span>
			<div class="flex gap-1 flex-wrap">
				{#each COMMON_ICONS as ic}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="w-10 h-10 text-xl {overrideIcon === ic ? 'ring-2 ring-[var(--color-border-focus)] bg-[var(--color-feedback-info-bg)]' : 'bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-secondary)]'}"
						onclick={() => (overrideIcon = ic)}
					>{ic}</Button>
				{/each}
			</div>
			<input type="hidden" name="icon" value={overrideIcon} />
		</div>

		<Button
			type="submit"
			variant="primary"
			size="md"
			class="w-full"
		>
			{ADMIN_CHECKLISTS_PAGE_LABELS.addButton}
		</Button>
	</form>
</Dialog>

<!-- #2903 (EPIC #2897): AI 提案ダイアログ。activities (addMode='ai' → Dialog 内 AiSuggestPanel) と同型。
     プレミアム gate の文脈提示は AiSuggestChecklistPanel 内部の familyOnlyDescription(kind) が
     機能名 (AI チェックリスト提案) 込みで担う (#2901 contextual paywall 整合、AC2)。 -->
<Dialog bind:open={aiDialogOpen} closable={true} title={ADMIN_CHECKLISTS_PAGE_LABELS.addDialogTitleAi} testid="checklists-ai-dialog">
	<!-- #4506: gate 導出は $lib/domain/ai-suggest-gate の述語 1 本に集約 (server enforcement と同一)。
	     判定値は旧 `data.planTier === 'family'` と同一 (顧客に見える変化なし)。
	     旧式は「page load が planTier を返さないので常に false」と 2 度誤読された (#2902 / #4506) が、
	     実際は (parent)/admin/+layout.server.ts が供給しており解決していた。
	     参照元を追える状態にするため page load でも planTier を明示返却し、
	     load 連鎖との対応は tests/unit/architecture/ai-suggest-gate-derivation.test.ts が機械検査する。 -->
	<AiSuggestChecklistPanel onaccept={acceptAiChecklist} isFamily={isAiSuggestUnlocked(data.planTier)} />
</Dialog>

<!-- #3098: 「別の子から copy」dialog — source child の配信 template を選択中 child にも配信 (assignments 追加)。
     activity (copy-from-child-dialog) と同型。template 自体は family master のまま複製しない。 -->
<Dialog
	bind:open={showCopyFromChildDialog}
	closable={true}
	title={ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogTitle}
	testid="checklist-copy-from-child-dialog"
>
	<p class="copy-dialog-desc">
		{ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogDescPrefix}<strong>{selectedChild?.nickname ?? ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogSelectedPlaceholder}</strong>{ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogDescSuffix}
	</p>
	<div class="copy-source-list">
		{#each data.children.filter((c) => c.id !== selectedChildId) as child (child.id)}
			<label class="copy-source-option">
				<input
					type="radio"
					name="checklist-copy-source"
					value={child.id}
					checked={copySourceChildId === child.id}
					onchange={() => { copySourceChildId = child.id; }}
					data-testid="checklist-copy-source-{child.id}"
				/>
				<span class="copy-source-option__label">
					{child.nickname}
					<span class="copy-source-option__age">({child.age} {ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogAgeSuffix})</span>
					<span class="copy-source-option__count">
						{assignedCountForChild(child.id)} {ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogCountSuffix}
					</span>
				</span>
			</label>
		{:else}
			<p class="copy-source-empty">{ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogEmpty}</p>
		{/each}
	</div>
	<div class="copy-dialog-footer">
		<Button variant="ghost" onclick={() => { showCopyFromChildDialog = false; copySourceChildId = null; }}>
			{ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogCancel}
		</Button>
		<Button
			variant="primary"
			disabled={!copySourceChildId}
			data-testid="checklist-copy-from-child-confirm"
			onclick={handleCopyFromChild}
		>
			{ADMIN_CHECKLISTS_PAGE_LABELS.copyDialogConfirm}
		</Button>
	</div>
</Dialog>

<!-- #2362 PR-5 Phase 2: ChildSelectionDialog (auto-open via `?import=<presetId>`) -->
<ChildSelectionDialog
	children={childSelectionOptions}
	bind:open={showChildSelectionDialog}
	allowMultiple={true}
	onConfirm={handleChildSelectionConfirm}
	onCancel={handleChildSelectionCancel}
	confirmLoading={isImporting}
	closeOnConfirm={false}
	testid="checklist-import-child-selection-dialog"
/>

<!-- #2362 PR-5 Phase 2: ChecklistDistributionDialog (per-template 配信先設定) -->
<Dialog
	bind:open={showDistributionDialog}
	closable={true}
	title={ADMIN_CHECKLISTS_PAGE_LABELS.distributionDialogTitle}
	testid="checklist-distribution-dialog"
>
	<div class="space-y-3">
		<p class="text-sm text-[var(--color-text-secondary)]">
			{ADMIN_CHECKLISTS_PAGE_LABELS.distributionDialogDesc}
		</p>
		<VisibilityChipGroup
			children={visibilityChildren}
			visibility={distributionVisibility}
			onToggle={toggleVisibility}
			testid="checklist-distribution-visibility"
		/>
		<div class="flex justify-end gap-2 pt-2 border-t border-[var(--color-border-light)]">
			<Button variant="ghost" onclick={closeDistributionDialog}>{UI_LABELS.cancel}</Button>
			<Button
				variant="primary"
				onclick={saveDistribution}
				data-testid="checklist-distribution-save"
			>
				{ADMIN_CHECKLISTS_PAGE_LABELS.distributionSaveButton}
			</Button>
		</div>
	</div>
</Dialog>

<!-- #2362 PR-5 Phase 2: OverflowMenu の Help dialog -->
<Dialog bind:open={helpDialogOpen} closable={true} title={ADMIN_CHECKLISTS_PAGE_LABELS.helpDialogTitle}>
	<p class="text-sm text-[var(--color-text-secondary)]">
		{ADMIN_CHECKLISTS_PAGE_LABELS.helpDialogDesc}
	</p>
</Dialog>

<!-- #3079: バックアップから復元 dialog (preview → 実行の 2 段)。
     JSON v2 envelope を読み込んで family checklist を復元。マーケットプレイス取込とは別概念。 -->
<Dialog
	bind:open={restoreDialogOpen}
	closable={true}
	title={BACKUP_RESTORE_LABELS.restoreDialogTitle}
	testid="restore-checklist-dialog"
>
	<p class="restore-dialog-desc">{BACKUP_RESTORE_LABELS.restoreDialogDesc(RESTORE_NOUN)}</p>
	{#if restorePreview === null}
		<input
			type="file"
			accept="application/json,.json"
			class="restore-file-input"
			disabled={restoreLoading}
			onchange={onRestoreFileChange}
			data-testid="restore-checklist-file-input"
		/>
		<div class="restore-footer">
			<Button variant="ghost" onclick={() => { restoreDialogOpen = false; }}>
				{BACKUP_RESTORE_LABELS.cancelButton}
			</Button>
			<Button
				variant="primary"
				loading={restoreLoading}
				disabled={!restoreFile}
				data-testid="restore-checklist-check"
				onclick={handleRestorePreview}
			>
				{restoreLoading ? BACKUP_RESTORE_LABELS.checking : BACKUP_RESTORE_LABELS.checkButton}
			</Button>
		</div>
	{:else}
		<div class="restore-preview" data-testid="restore-checklist-preview">
			<p class="restore-preview__heading">{BACKUP_RESTORE_LABELS.previewHeading}</p>
			{#if restorePreview.newItems === 0 && restorePreview.duplicates > 0}
				<p class="restore-preview__all-dup">{BACKUP_RESTORE_LABELS.previewAllDuplicates(RESTORE_NOUN)}</p>
			{:else}
				<p class="restore-preview__summary">
					{BACKUP_RESTORE_LABELS.previewSummary(restorePreview.total, restorePreview.newItems, restorePreview.duplicates)}
				</p>
			{/if}
		</div>
		<div class="restore-footer">
			<Button variant="ghost" disabled={restoreLoading} onclick={() => { restorePreview = null; }}>
				{BACKUP_RESTORE_LABELS.backButton}
			</Button>
			<Button
				variant="primary"
				loading={restoreLoading}
				disabled={restorePreview.newItems === 0}
				data-testid="restore-checklist-confirm"
				onclick={handleRestoreConfirm}
			>
				{restoreLoading ? BACKUP_RESTORE_LABELS.restoreProcessing : BACKUP_RESTORE_LABELS.restoreSubmitBtn}
			</Button>
		</div>
	{/if}
</Dialog>

<!-- #3079: エクスポート dialog — テンプレートを選んで JSON 書き出し (checklist payload は単一テンプレート単位)。 -->
<Dialog
	bind:open={exportDialogOpen}
	closable={true}
	title={ADMIN_CHECKLISTS_PAGE_LABELS.exportSelectTitle}
	testid="export-checklist-dialog"
>
	<p class="restore-dialog-desc">{ADMIN_CHECKLISTS_PAGE_LABELS.exportSelectDesc}</p>
	{#if data.familyTemplates.length === 0}
		<p class="restore-preview__all-dup">{ADMIN_CHECKLISTS_PAGE_LABELS.exportSelectEmpty}</p>
	{:else}
		<div class="export-template-list">
			{#each data.familyTemplates as tpl (tpl.id)}
				<Button
					variant="ghost"
					data-testid="export-checklist-item-{tpl.id}"
					onclick={() => exportTemplate(tpl.id)}
				>
					{ADMIN_CHECKLISTS_PAGE_LABELS.exportItemButton(tpl.name)}
				</Button>
			{/each}
		</div>
	{/if}
</Dialog>

<!-- #4023 横展開 (#4512): テンプレート削除の確認ダイアログ (DESIGN.md §5 Dialog primitive) -->
<Dialog
	bind:open={confirmOpen}
	onOpenChange={(details) => {
		if (!details.open) dismissConfirm();
	}}
	title={pendingConfirm?.title ?? ''}
	size="md"
	testid="admin-checklists-confirm-dialog"
>
	<p class="text-sm text-[var(--color-text-secondary)]">
		{pendingConfirm?.body ?? ''}
	</p>
	<div class="mt-4 flex items-center justify-end gap-2">
		<Button
			type="button"
			variant="outline"
			size="sm"
			onclick={dismissConfirm}
			data-testid="admin-checklists-confirm-cancel"
		>
			{UI_LABELS.cancel}
		</Button>
		<Button
			type="button"
			variant="danger"
			size="sm"
			onclick={acceptConfirm}
			data-testid="admin-checklists-confirm-accept"
		>
			{ADMIN_CHECKLISTS_PAGE_LABELS.deleteConfirmAccept}
		</Button>
	</div>
</Dialog>

<style>
	/* #3079: restore/export dialog (comments use ASCII for local/no-hardcoded-jp-text in style) */
	.restore-dialog-desc {
		font-size: 0.875rem;
		color: var(--color-text-muted);
		margin-bottom: 1rem;
		line-height: 1.6;
	}
	.restore-file-input {
		display: block;
		width: 100%;
		margin-bottom: 1rem;
	}
	.restore-preview {
		background: var(--color-surface-muted);
		border-radius: 0.5rem;
		padding: 0.75rem 1rem;
		margin-bottom: 1rem;
	}
	.restore-preview__heading {
		font-weight: 600;
		margin-bottom: 0.25rem;
	}
	.restore-preview__summary {
		color: var(--color-text);
	}
	.restore-preview__all-dup {
		color: var(--color-text-muted);
	}
	.restore-footer {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--color-border-light);
	}
	.export-template-list {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	/* #3098: copy-from-child dialog (mirrors admin/activities copy dialog; ASCII comments for local/no-hardcoded-jp-text) */
	.copy-dialog-desc {
		font-size: 0.9rem;
		color: var(--color-text-secondary);
		margin-bottom: 0.75rem;
	}
	.copy-source-list {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-bottom: 1rem;
	}
	.copy-source-option {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.5rem;
		border: 1px solid var(--color-border-default);
		border-radius: var(--radius-sm);
		cursor: pointer;
	}
	.copy-source-option:has(input:checked) {
		background: var(--color-surface-accent);
		border-color: var(--color-border-focus);
	}
	.copy-source-option__label {
		display: flex;
		gap: 0.5rem;
		flex: 1;
	}
	.copy-source-option__age,
	.copy-source-option__count {
		color: var(--color-text-muted);
		font-size: 0.85rem;
	}
	.copy-source-empty {
		text-align: center;
		color: var(--color-text-muted);
		padding: 1rem;
	}
	.copy-dialog-footer {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--color-border-light);
	}
</style>
