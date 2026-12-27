import type { RecordActivityFailure } from '#lib/domain/activity-record-failure.ts';
import { monthKeyJST } from '#lib/domain/date-utils.ts';
import type { ActivityId, CategoryId, ChildId } from '#lib/domain/ids.ts';
import {
	CANCEL_WINDOW_MS,
	calcMasteryBonusRefundOnCancel,
	calcMasteryLevel,
	getActivityDisplayName,
	getCategoryById,
	MASTERY_MILESTONE_LEVELS,
	todayDate,
} from '#lib/domain/validation/activity.ts';
import { calcLevelFromXp } from '#lib/domain/validation/status.ts';
import {
	findByChildAndActivity as findMastery,
	upsert as upsertMastery,
} from '#lib/server/db/activity-mastery-repo.ts';
import {
	countActiveActivityLogs,
	findActivityById,
	findActivityLogById,
	getTodayActivityCountsByChild,
	insertActivityLog,
	insertPointLedger,
	markActivityLogCancelled,
} from '#lib/server/db/activity-repo.ts';
// EPIC #3424 Phase Z (#3541): DATA_SOURCE=dsql は core 単一 txn + optional 隔離経路へ dispatch (§8)
import { isPgBackend } from '#lib/server/db/backend.ts';
import { cancelActivityDsql } from '#lib/server/services/activity-cancel-dsql.ts';
// #4686: とりけし時の optional 付与 (combo / mission / challenge / must / focus) 対称巻き戻し (両経路共有)
import { revertOptionalAwardsOnCancel } from '#lib/server/services/activity-cancel-optional.ts';
import {
	type ActivityLogEntry,
	type ActivityLogSummary,
	aggregateActivityLogsByCategory,
} from '#lib/server/services/activity-log-aggregation.ts';
import { recordActivityDsql } from '#lib/server/services/activity-record-dsql.ts';
// 書込前計算 (検証 / streak / mastery / bonus-hook) は sqlite / dsql 両経路の共有 SSOT (#3541)
import {
	buildPointBreakdown,
	type PointBreakdownItem,
	prepareActivityRecord,
} from '#lib/server/services/activity-record-preparation.ts';
import { type ComboResult, checkAndGrantCombo } from '#lib/server/services/combo-service.ts';
import { checkMissionCompletion } from '#lib/server/services/daily-mission-service.ts';
import { createOptionalWriteFailureHandler } from '#lib/server/services/optional-write-alert.ts';
import type { RetentionRange } from '#lib/server/services/plan-limit-service.ts';
import { type LevelUpInfo, updateStatus } from '#lib/server/services/status-service.ts';

// Re-export for backward compatibility with existing callers.
export type { ActivityLogEntry, ActivityLogSummary };

/**
 * XP = ポイント統合: 活動で得るポイントがそのままXPとしてカテゴリに蓄積される。
 * STATUS_PER_ACTIVITY は廃止。totalPoints が直接 XP に加算される。
 */

/** 活動記録時のカテゴリXP変化情報 */
export interface XpGainInfo {
	categoryId: CategoryId;
	categoryName: string;
	xpBefore: number;
	xpAfter: number;
	maxValue: number;
	levelBefore: number;
	levelAfter: number;
}

export interface MasteryLevelUpInfo {
	oldLevel: number;
	newLevel: number;
	isMilestone: boolean;
}

export interface RecordActivityResult {
	id: string;
	childId: ChildId;
	activityId: ActivityId;
	activityName: string;
	basePoints: number;
	streakDays: number;
	streakBonus: number;
	masteryBonus: number;
	masteryLevel: number;
	masteryLeveledUp: MasteryLevelUpInfo | null;
	totalPoints: number;
	/**
	 * #4916: この記録アクションで実際に残高へ加算された「最終合計」。
	 * totalPoints (基本+streak+熟練) に comboBonus / missionComplete / focusBonus の
	 * 純増分を足した値で、結果ダイアログの主要数字はこれを表示する
	 * (= 履歴に載る額 = 残高の増分、Issue #4916 AC1)。
	 */
	grandTotal: number;
	/** #4916: 基本/streak/bonus-hook/熟練の内訳 (comboBonus 等は既存の専用 field を併用)。 */
	pointBreakdown: PointBreakdownItem[];
	recordedAt: string;
	cancelableUntil: string;
	unlockedAchievements: {
		code?: string;
		name: string;
		icon: string;
		bonusPoints: number;
		rarity: string;
	}[];
	comboBonus: ComboResult | null;
	missionComplete: { missionCompleted: boolean; allComplete: boolean; bonusAwarded: number } | null;
	eventMissions: { eventId: string; missionComplete: boolean; eventName: string }[];
	calendarEvents: { eventCode: string; eventName: string; completed: boolean }[];
	siblingChallenges: {
		challengeId: string;
		allSiblingsComplete: boolean;
		challengeTitle: string;
	}[];
	focusBonus: { bonusPoints: number } | null;
	levelUp: LevelUpInfo | null;
	xpGain: XpGainInfo;
	customUnlocked: { type: string; name: string; icon: string; bonusPoints: number }[];
}

// ActivityLogEntry / ActivityLogSummary types are defined in activity-log-aggregation.ts
// and re-exported from the module header (see imports above).

/** Record an activity for a child. Enforces daily limit and streak calculation. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 複雑なビジネスロジックのため、別 Issue でリファクタ予定
export async function recordActivity(
	childId: ChildId,
	activityId: ActivityId,
	tenantId: string,
	// 失敗契約は domain SSOT (`#lib/domain/activity-record-failure.ts`)。inline union に戻さない —
	// 画面側の文言解決 (`getSetupFirstAdventureRecordError`) が型で結ばれなくなり、
	// コードを増減しても無警告で汎用文言に落ちる。
): Promise<RecordActivityResult | RecordActivityFailure> {
	// EPIC #3424 Phase Z (#3541): pg 系 backend (DSQL / NUC PGlite) は core 単一 txn + optional 隔離の
	// 専用経路。sqlite / demo は従来経路 (以下) を無変更で通る (現行挙動の凍結)。
	// #4720: 判定は isPgBackend (dsql だけ見ると NUC PGlite が逐次 await 経路に落ちる)。
	if (isPgBackend()) {
		return recordActivityDsql(childId, activityId, tenantId);
	}

	// 書込前計算 (検証 / dailyLimit / streak / mastery / bonus-hook / 倍率) は
	// activity-record-preparation.ts に抽出済 (dsql 経路と共有、#3541。挙動・順序は不変)
	const prep = await prepareActivityRecord(childId, activityId, tenantId);
	if ('error' in prep) return prep;
	const {
		child,
		activity,
		today,
		isFirstToday,
		streakDays,
		streakBonus,
		masteryBonus,
		currentMasteryLevel: currentLevel,
		newMasteryCount: newCount,
		newMasteryLevel: newLevel,
		effectiveBasePoints,
		totalPoints,
		ledgerDescription,
	} = prep;

	// Insert activity log
	const now = new Date().toISOString();
	const log = await insertActivityLog(
		{
			childId,
			activityId,
			points: effectiveBasePoints,
			streakDays,
			streakBonus,
			recordedDate: today,
			recordedAt: now,
		},
		tenantId,
	);

	// 習熟度更新（count+1 → レベル再計算。計算は prepareActivityRecord 済、#3541）
	const masteryLeveledUp =
		newLevel > currentLevel
			? { oldLevel: currentLevel, newLevel, isMilestone: MASTERY_MILESTONE_LEVELS.has(newLevel) }
			: null;
	await upsertMastery(childId, activityId, newCount, newLevel, tenantId);

	// Insert point ledger entry (description は prepareActivityRecord が両経路共通で組み立て済)
	await insertPointLedger(
		{
			childId,
			amount: totalPoints,
			type: 'activity',
			description: ledgerDescription,
			referenceId: log.id,
		},
		tenantId,
	);

	// ステータスを即時更新（XP = ポイント統合）
	const statusResult = await updateStatus(
		childId,
		activity.categoryId,
		totalPoints,
		'activity_record',
		tenantId,
	);
	const levelUp = !('error' in statusResult) && statusResult.levelUp ? statusResult.levelUp : null;

	// XP 変化情報の構築
	const catDef = getCategoryById(activity.categoryId);
	let xpGain: XpGainInfo;
	if (!('error' in statusResult)) {
		const { valueBefore, valueAfter, maxValue } = statusResult;
		const lvBefore = calcLevelFromXp(valueBefore);
		const lvAfter = calcLevelFromXp(valueAfter);
		xpGain = {
			categoryId: activity.categoryId,
			categoryName: catDef?.name ?? '',
			xpBefore: valueBefore,
			xpAfter: valueAfter,
			maxValue,
			levelBefore: lvBefore.level,
			levelAfter: lvAfter.level,
		};
	} else {
		xpGain = {
			categoryId: activity.categoryId,
			categoryName: catDef?.name ?? '',
			xpBefore: 0,
			xpAfter: 0,
			maxValue: 0,
			levelBefore: 1,
			levelAfter: 1,
		};
	}

	const cancelableUntil = new Date(Date.now() + CANCEL_WINDOW_MS).toISOString();

	// 実績システム廃止（#322）— 常に空配列を返す
	const unlockedAchievements: {
		code?: string;
		name: string;
		icon: string;
		bonusPoints: number;
		rarity: string;
	}[] = [];

	// コンボボーナスチェック
	// #4916: log.id を referenceId に紐付け、結果ダイアログ/履歴の grandTotal 集計を可能にする
	const comboBonus = await checkAndGrantCombo(childId, today, tenantId, log.id);

	// デイリーミッション判定
	const missionResult = await checkMissionCompletion(childId, activityId, tenantId, log.id);

	// #2295 (EPIC #2294 ①): シーズンイベント / シーズンパス / カレンダーイベント進捗チェック削除済 (2026-05-19)
	// season-event-service / seasonal-content-service / calendar-event-service とも撤去。
	// 後続で参照される空配列は型整合のため宣言だけ残す。
	const eventMissionResults: { eventId: string; missionComplete: boolean; eventName: string }[] =
		[];
	const calendarEventResults: { eventCode: string; eventName: string; completed: boolean }[] = [];

	// per-child チャレンジ進捗チェック (#2458-B: sibling-challenge-service → child-challenge-service)
	// #3213: auto_challenges 廃止。週次自動生成は child_challenges へ一本化され、ここでの進捗更新は
	// updateChildChallengeProgress (per-child instance) のみが担う。
	// 戻り値型: sibling-challenge は `allSiblingsComplete` (group 全員完了) を返したが、
	// per-child instance では自身の completed のみ判定し、group 全員完了は admin/challenges 側で集計する。
	// 上流呼び出し (record action UI) では本配列の各要素を「自身が completed したか」のシグナルのみ使用。
	let siblingChallengeResults: {
		challengeId: string;
		allSiblingsComplete: boolean;
		challengeTitle: string;
	}[] = [];
	try {
		const { updateChildChallengeProgress } = await import(
			'#lib/server/services/child-challenge-service.ts'
		);
		const perChildResults = await updateChildChallengeProgress(
			childId,
			activityId,
			activity.categoryId,
			tenantId,
		);
		// shape adapter: ChallengeCompleted (per-child) → allSiblingsComplete 互換 (自身完了 = 1 件達成)
		// 全兄弟完了演出は SiblingCelebration 側 (home/+page.svelte) で group 集計済の allCompleted を参照するため
		// 本配列では自身 completed の boolean のみ意味を持つ。
		siblingChallengeResults = perChildResults.map((r) => ({
			challengeId: r.challengeId,
			allSiblingsComplete: r.completed,
			challengeTitle: r.challengeTitle,
		}));
	} catch {
		// per-child チャレンジチェック失敗は記録フローを止めない
	}

	// フォーカスモードおすすめ3件達成ボーナスチェック
	// #2458-A1 (ADR-0055): per-child API に migrate。childAge filter は per-child instance では
	// 不要 (instance 化時点で適齢のため)。signature 互換性は `getChildActivities` 側で吸収。
	let focusBonus: { bonusPoints: number } | null = null;
	try {
		const { checkAndGrantFocusBonus } = await import(
			'#lib/server/services/recommendation-service.ts'
		);
		const { getChildActivities } = await import('#lib/server/services/activity-service.ts');
		const { selectRecommendations } = await import(
			'#lib/server/services/recommendation-service.ts'
		);
		const childActs = await getChildActivities(childId, tenantId, { childAge: child.age });
		const recs = selectRecommendations(childActs, today, 3);
		const recIds = recs.map((r) => r.activityId);
		focusBonus = await checkAndGrantFocusBonus(childId, recIds, tenantId, log.id);
	} catch {
		// フォーカスボーナスチェック失敗は記録フローを止めない
	}

	// プッシュ通知: 達成通知・レベルアップ通知
	try {
		const { sendAchievementNotification } = await import(
			'#lib/server/services/notification-service.ts'
		);
		await sendAchievementNotification(tenantId, {
			childName: child.nickname,
			activityName: getActivityDisplayName(activity, child.age),
			totalPoints,
			levelUp,
			unlockedAchievements,
		});
	} catch {
		// 通知送信失敗は記録フローを止めない
	}

	// がんばり証明書: ストリーク・レベルアップ・カテゴリマスター自動発行
	try {
		const {
			checkAndIssueStreakCertificates,
			checkAndIssueLevelCertificates,
			issueCategoryMasterCertificate,
			issueMonthlyHabitCertificateIfEligible,
		} = await import('#lib/server/services/certificate-service.ts');
		// ストリーク証明書
		if (isFirstToday && streakDays >= 7) {
			await checkAndIssueStreakCertificates(childId, streakDays, tenantId);
		}
		// レベルアップ証明書
		if (levelUp) {
			await checkAndIssueLevelCertificates(childId, levelUp.newLevel, tenantId);
		}
		// カテゴリマスター証明書（カテゴリ★5 = XPレベル5到達時）
		if (xpGain.levelAfter >= 5 && xpGain.levelBefore < 5 && catDef) {
			await issueCategoryMasterCertificate(childId, String(catDef.id), catDef.name, tenantId);
		}

		// #4172: 月間の習慣化 (その月に記録した日数が閾値以上) を褒める。
		// **1 日 1 回だけ評価する** — 同日 2 回目以降は既に評価済みなので走らせない。
		// 発行は同月の証明書行が冪等キーなので、多重に呼んでも 2 回目以降は no-op。
		if (isFirstToday) {
			await issueMonthlyHabitCertificateIfEligible(childId, monthKeyJST(), tenantId);
		}
	} catch (err) {
		// 証明書発行失敗は記録フローを止めない。
		//
		// #4261: ただし**握りつぶさない**。このブロックは月間の習慣化証明書 (#4172) の発行を
		// 含み、その中で `insertPointEntry` が**通貨 (ポイント / 思い出チケット) を発行する**。
		// 無ログだと「チケットがもらえていない」という問い合わせに対し、付与を試みたのか
		// 失敗したのかを後から判別できない。
		//
		// DSQL 経路 (activity-record-dsql.ts) は `runOptionalWrite` + 本 handler で既に
		// 観測できていたため、sqlite 経路も**同じ handler を通す**(観測の形を 2 つ持たない)。
		// tenantId / childId は CloudWatch Logs 側にだけ載る (Discord payload からは
		// handler 内で落とされる、#4174 Q3 / #4192)。
		createOptionalWriteFailureHandler({ childId, tenantId })('certificate', err);
	}

	// #1782: カスタム実績機能廃止（ADR-0012 §6 整合 / #404 廃止合意の revert 復活への対応）。
	// 「収集目的の独立 UI / 称号コレクション閲覧ページ / ミッションリスト UI 駆動導線」禁止再宣言に伴い、
	// カスタム実績の解除フック・ボーナスポイント付与 (`type: 'custom_achievement'`) を削除。
	// 既存の point_ledger 履歴は保持される（ただし新規発行は行われない）。
	// 後継機能: チャレンジ機能 (/admin/challenges) のチャレンジ達成 reward。
	const customUnlocked: { type: string; name: string; icon: string; bonusPoints: number }[] = [];

	// #4172: 固定間隔自動ごほうび (活動 5 回ごとに `${n}かいきろく達成！` を棚へ INSERT + 50pt 発行) は撤去。
	// 達成の表現は `value-preview-service.ts` の MILESTONES (初回記録 + 連続日数、報酬を発行しない通知) が担う。
	// #4268: その MILESTONES 側にも残っていた量ベース (5 回 / 10 回) の称賛は撤去済。褒める軸は日数。
	// 撤去理由: 26-ゲーミフィケーション設計書 §2.4「唯一の出口はごほうびショップのみ」/ §2.1-2「親が褒める仕組み」
	// (自動生成行は grantedBy=null で親が一度も関与しない) / §13 実績システム廃止 (#1782 の同型が残っていた)。

	return {
		id: log.id,
		childId,
		activityId,
		activityName: getActivityDisplayName(activity, child.age),
		basePoints: effectiveBasePoints,
		streakDays,
		streakBonus,
		masteryBonus,
		masteryLevel: newLevel,
		masteryLeveledUp,
		totalPoints,
		// #4916: 結果ダイアログの主要数字 = 履歴 = 残高の増分 (このアクションで実際に付与された全ボーナス込み)
		grandTotal:
			totalPoints +
			Math.max(comboBonus.totalNewBonus, 0) +
			missionResult.bonusAwarded +
			(focusBonus?.bonusPoints ?? 0),
		pointBreakdown: buildPointBreakdown(prep),
		recordedAt: now,
		cancelableUntil,
		unlockedAchievements,
		comboBonus: comboBonus.totalNewBonus > 0 || comboBonus.hints.length > 0 ? comboBonus : null,
		missionComplete: missionResult.missionCompleted ? missionResult : null,
		eventMissions: eventMissionResults,
		calendarEvents: calendarEventResults,
		siblingChallenges: siblingChallengeResults,
		focusBonus,
		levelUp,
		xpGain,
		customUnlocked,
	};
}

/** Cancel an activity record (within cancel window). */
/**
 * @param scopeChildId 「この child の記録に限る」制約。child ロールの要求では自分の childId が
 *   渡り、owner / parent では null が渡る (`requireChildScope`)。path が logId しか持たない
 *   id-only mutation のため、行の所有者はここで突合するしかない (#2845 と同じ扱い)。
 *   不一致は存在秘匿のため NOT_FOUND (403 ではない)。
 */
export async function cancelActivityLog(
	logId: string,
	tenantId: string,
	scopeChildId: ChildId | null = null,
): Promise<{ refundedPoints: number } | { error: 'NOT_FOUND' } | { error: 'CANCEL_EXPIRED' }> {
	// #3596 ②: pg 系 backend (DSQL / NUC PGlite) は cancel core 単一 txn (log-cancel / mastery /
	// ledger+total_point / status / history を all-or-nothing)。sqlite / demo は従来の逐次 await 経路
	// (以下、現行挙動の凍結)。record 経路 (#3541) と同型の backend 分岐 (#4720: isPgBackend)。
	if (isPgBackend()) {
		return cancelActivityDsql(logId, tenantId, scopeChildId);
	}

	const log = await findActivityLogById(logId, tenantId);
	if (!log) return { error: 'NOT_FOUND' };
	if (log.cancelled) return { error: 'NOT_FOUND' };
	if (scopeChildId !== null && log.childId !== scopeChildId) return { error: 'NOT_FOUND' };

	const recordedTime = new Date(log.recordedAt).getTime();
	if (Date.now() - recordedTime > CANCEL_WINDOW_MS) {
		return { error: 'CANCEL_EXPIRED' };
	}

	// #3787: mastery_bonus 対称返金。記録時 ledger / status は base+streak+mastery を計上したため、
	// cancel も同額を返金しないと record→cancel farming で mastery_bonus が balance に残り point 経済が
	// 壊れる。mastery_bonus 額は付与時と同一式 (記録前 level) で再構成する (計算 SSOT = activity.ts)。
	const mastery = await findMastery(log.childId, log.activityId, tenantId);
	const masteryBonusRefund =
		mastery && mastery.totalCount > 0 ? calcMasteryBonusRefundOnCancel(mastery.totalCount) : 0;
	const totalPoints = log.points + log.streakBonus + masteryBonusRefund;

	// 活動のカテゴリを取得してステータスXPを戻す
	const activity = await findActivityById(log.activityId, tenantId);
	if (activity) {
		await updateStatus(log.childId, activity.categoryId, -totalPoints, 'activity_cancel', tenantId);
	}

	// 習熟度を戻す（count-1、レベル再計算）
	if (mastery && mastery.totalCount > 0) {
		const revertedCount = Math.max(0, mastery.totalCount - 1);
		const revertedLevel = calcMasteryLevel(revertedCount);
		await upsertMastery(log.childId, log.activityId, revertedCount, revertedLevel, tenantId);
	}

	// Mark as cancelled
	await markActivityLogCancelled(logId, tenantId);

	// Deduct points
	await insertPointLedger(
		{
			childId: log.childId,
			amount: -totalPoints,
			type: 'cancel',
			description: 'キャンセル',
			referenceId: logId,
		},
		tenantId,
	);

	// #4686: 記録時に optional で付与したもの (コンボ / ミッション / チャレンジ進捗 / おやくそく /
	// フォーカス) を、付与した経路と同じ経路で巻き戻す (#3787 mastery 対称返金と同 class)。
	await revertOptionalAwardsOnCancel({
		childId: log.childId,
		activityId: log.activityId,
		categoryId: activity ? activity.categoryId : null,
		today: todayDate(),
		tenantId,
	});

	return { refundedPoints: totalPoints };
}

/**
 * 期間で絞った活動ログ + 集計。
 *
 * `options` は **必須**。省略可能にすると渡し忘れが「全期間を返す」= 料金表が約束した
 * 保持期間の空洞化として静かに成立する (同 class が達成タブ / 交換タブで実際に起きた、#4818)。
 * 保持期間で絞らない用途では `NO_RETENTION_FILTER` を明示的に渡す。
 */
export async function getActivityLogs(
	childId: ChildId,
	tenantId: string,
	options: RetentionRange,
): Promise<{ logs: ActivityLogEntry[]; summary: ActivityLogSummary }> {
	// #2097 Fix 2: 集計ロジックは activity-log-aggregation.ts (循環依存解消のため抽出済) に委譲。
	return aggregateActivityLogsByCategory(childId, tenantId, options);
}

/** Get today's recorded activity counts for a child (for UI completed/badge state). */
export async function getTodayRecordedActivityCounts(
	childId: ChildId,
	tenantId: string,
): Promise<{ activityId: ActivityId; count: number }[]> {
	const today = todayDate();
	return await getTodayActivityCountsByChild(childId, today, tenantId);
}

/** Get today's recorded activity IDs for a child (backward-compatible wrapper). */
async function _getTodayRecordedActivityIds(
	childId: ChildId,
	tenantId: string,
): Promise<ActivityId[]> {
	return (await getTodayRecordedActivityCounts(childId, tenantId)).map((r) => r.activityId);
}

/** Check if a child has any activity records (for first-time experience detection). */
export async function hasAnyActivityRecords(childId: ChildId, tenantId: string): Promise<boolean> {
	const count = await countActiveActivityLogs(childId, tenantId);
	return count > 0;
}

// calculateStreak / prevDate は activity-record-preparation.ts へ移設 (#3541、sqlite/dsql 共有)。
