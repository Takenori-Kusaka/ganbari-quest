import type { ActivityId, CategoryId, ChildId } from '#lib/domain/ids.ts';
// src/lib/server/services/recommendation-service.ts
// #0264 G2: おすすめ活動の選定ロジック（カテゴリ分散・難易度・日替わり）

import { todayDateJST } from '#lib/domain/date-utils.ts';
import { getSetting } from '#lib/server/db/settings-repo.ts';

/**
 * #2362 PR-3 Phase 7b-2c: selectRecommendations の引数型を Activity / ChildActivity 双方が
 * 満たす共通 subset (`RecommendableActivity`) に緩める。
 * selection は `id / categoryId / basePoints / isVisible` のみ参照するため、削除済 fields
 * (ageMin / ageMax / gradeLevel / subcategory / description) には依存しない。
 */
export interface RecommendableActivity {
	id: ActivityId;
	categoryId: CategoryId;
	basePoints: number;
	isVisible: number | boolean;
}

export interface RecommendedActivity {
	activityId: ActivityId;
	reason: 'category_diversity' | 'easy_win' | 'daily_rotation';
}

/**
 * デイリークエストの有効/無効を判定
 * #0288: 3日限定を撤廃し常時有効化
 */
export async function isFocusModeActive(_childId: ChildId, _tenantId: string): Promise<boolean> {
	return true;
}

/**
 * フォーカスモード開始日を記録（初回のみ）
 */
export async function markFocusModeStart(childId: ChildId, tenantId: string): Promise<void> {
	const { setSetting } = await import('#lib/server/db/settings-repo.ts');
	const key = `focus_mode_start_${childId}`;
	const existing = await getSetting(key, tenantId);
	if (!existing) {
		const today = todayDateJST();
		await setSetting(key, today, tenantId);
	}
}

/**
 * おすすめ活動3件を選定
 *
 * 選定ルール:
 * 1. カテゴリ分散 — 異なるカテゴリから1件ずつ
 * 2. 難易度優先 — basePoints が低い（=簡単な）活動を優先
 * 3. 日替わり — 日付ベースのハッシュで毎日異なる組み合わせ
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 複雑なビジネスロジックのため、別 Issue でリファクタ予定
export function selectRecommendations<T extends RecommendableActivity>(
	activities: T[],
	date: string,
	count = 3,
): RecommendedActivity[] {
	if (activities.length === 0) return [];

	// 可視活動のみ (number 0/1 / boolean 双方対応)
	const visible = activities.filter((a) => Boolean(a.isVisible));
	if (visible.length === 0) return [];

	// カテゴリ別にグループ化
	const byCategory = new Map<CategoryId, T[]>();
	for (const a of visible) {
		const group = byCategory.get(a.categoryId) ?? [];
		group.push(a);
		byCategory.set(a.categoryId, group);
	}

	// 各カテゴリ内をポイント昇順にソート（簡単なものを優先）
	for (const group of byCategory.values()) {
		group.sort((a, b) => a.basePoints - b.basePoints);
	}

	// 日替わりシード: 日付文字列から簡易ハッシュ
	const seed = dateHash(date);
	// #3575: id は opaque string。10 進文字列では (桁数, 辞書順) 比較が旧 numeric 昇順と同値。
	const categoryIds = [...byCategory.keys()].sort(
		(a, b) => a.length - b.length || a.localeCompare(b),
	);

	// ラウンドロビンで各カテゴリから1件ずつ選択
	const selected: RecommendedActivity[] = [];
	let catIndex = seed % categoryIds.length;

	for (let i = 0; i < count && i < visible.length; i++) {
		const catId = categoryIds[catIndex % categoryIds.length];
		if (catId === undefined) break;
		const group = byCategory.get(catId);
		if (!group || group.length === 0) {
			catIndex++;
			continue;
		}

		// 日替わりオフセットでグループ内の位置を決定
		const itemIndex = (seed + i) % group.length;
		const activity = group[itemIndex];
		if (!activity) {
			catIndex++;
			continue;
		}

		// 重複チェック
		if (!selected.some((s) => s.activityId === activity.id)) {
			selected.push({
				activityId: activity.id,
				reason: i === 0 ? 'category_diversity' : i === 1 ? 'easy_win' : 'daily_rotation',
			});
		}

		catIndex++;
	}

	// カテゴリが少ない場合、不足分を未選択の活動から補充
	if (selected.length < count) {
		const selectedIds = new Set(selected.map((s) => s.activityId));
		for (const a of visible) {
			if (selected.length >= count) break;
			if (!selectedIds.has(a.id)) {
				selected.push({ activityId: a.id, reason: 'daily_rotation' });
				selectedIds.add(a.id);
			}
		}
	}

	return selected.slice(0, count);
}

/**
 * フォーカスモードのおすすめ3件全完了をチェックし、ボーナスを付与
 * 1日1回のみ。focus_bonus タイプで point_ledger に記録
 * @param referenceLogId #4916: このボーナスが起因する活動記録の log id (結果ダイアログ / 履歴の
 *   grandTotal 集計に使う point_ledger.reference_id 紐付け)。
 */
export async function checkAndGrantFocusBonus(
	childId: ChildId,
	recommendedActivityIds: ActivityId[],
	tenantId: string,
	referenceLogId: string | null = null,
): Promise<{ bonusPoints: number } | null> {
	if (recommendedActivityIds.length === 0) return null;

	// フォーカスモードがアクティブでなければスキップ
	const active = await isFocusModeActive(childId, tenantId);
	if (!active) return null;

	const { todayDateJST } = await import('#lib/domain/date-utils.ts');
	const today = todayDateJST();

	// 今日すでにフォーカスボーナスを付与済みかチェック
	// #4686: 件数ではなく当日付与合計 (とりけしの負行込み) で判定し、巻き戻し後の再達成で再付与できるようにする
	const { sumPointLedgerByTypeAndDescriptionPrefix } = await import(
		'#lib/server/db/activity-repo.ts'
	);
	const alreadyGranted = await sumPointLedgerByTypeAndDescriptionPrefix(
		childId,
		FOCUS_BONUS_LEDGER_TYPE,
		focusBonusLedgerPrefix(today),
		tenantId,
	);
	if (alreadyGranted >= FOCUS_BONUS_POINTS) return null;

	// おすすめ活動の今日の完了状態をチェック
	const { countTodayActiveRecords } = await import('#lib/server/db/activity-repo.ts');
	for (const activityId of recommendedActivityIds) {
		const count = await countTodayActiveRecords(childId, activityId, today, tenantId);
		if (count === 0) return null; // 1つでも未完了なら付与しない
	}

	// 全完了 → ボーナスポイント付与 (#0288: +5 → +10)。差分付与 (巻き戻し後の再達成は不足分のみ)
	const bonusPoints = FOCUS_BONUS_POINTS - alreadyGranted;
	const { insertPointLedger } = await import('#lib/server/db/activity-repo.ts');
	await insertPointLedger(
		{
			childId,
			amount: bonusPoints,
			type: FOCUS_BONUS_LEDGER_TYPE,
			description: `${focusBonusLedgerPrefix(today)} きょうのクエスト コンプリート！`,
			...(referenceLogId ? { referenceId: referenceLogId } : {}),
		},
		tenantId,
	);

	return { bonusPoints };
}

/** point_ledger.type (付与 / 巻き戻し共通、#4686) */
export const FOCUS_BONUS_LEDGER_TYPE = 'focus_bonus';
/** おすすめ 3 件全完了ボーナス (#0288: +5 → +10) */
const FOCUS_BONUS_POINTS = 10;
/** 当日 focus bonus ledger の description prefix (JST 日付) */
function focusBonusLedgerPrefix(today: string): string {
	return `[${today}]`;
}

/**
 * #4686: 活動とりけし時のフォーカスボーナス巻き戻し。当日付与済み (>0) なのに
 * おすすめのどれかが未完了に戻っていれば、付与済み合計と同額を負方向に計上する。
 * @returns 計上した差分 (負 or 0)
 */
export async function revertFocusBonusIfBroken(
	childId: ChildId,
	recommendedActivityIds: ActivityId[],
	tenantId: string,
): Promise<number> {
	if (recommendedActivityIds.length === 0) return 0;
	const { todayDateJST } = await import('#lib/domain/date-utils.ts');
	const today = todayDateJST();
	const { sumPointLedgerByTypeAndDescriptionPrefix, countTodayActiveRecords, insertPointLedger } =
		await import('#lib/server/db/activity-repo.ts');
	const granted = await sumPointLedgerByTypeAndDescriptionPrefix(
		childId,
		FOCUS_BONUS_LEDGER_TYPE,
		focusBonusLedgerPrefix(today),
		tenantId,
	);
	if (granted <= 0) return 0;
	let allDone = true;
	for (const activityId of recommendedActivityIds) {
		const count = await countTodayActiveRecords(childId, activityId, today, tenantId);
		if (count === 0) {
			allDone = false;
			break;
		}
	}
	if (allDone) return 0;
	await insertPointLedger(
		{
			childId,
			amount: -granted,
			type: FOCUS_BONUS_LEDGER_TYPE,
			description: `${focusBonusLedgerPrefix(today)} きょうのクエスト コンプリート！ とりけし`,
		},
		tenantId,
	);
	return -granted;
}

/** 日付文字列から簡易ハッシュ値を生成（日替わり用） */
function dateHash(date: string): number {
	let hash = 0;
	for (let i = 0; i < date.length; i++) {
		const char = date.charCodeAt(i);
		hash = ((hash << 5) - hash + char) | 0;
	}
	return Math.abs(hash);
}
