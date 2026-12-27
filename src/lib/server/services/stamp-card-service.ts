import type { ChildId } from '#lib/domain/ids.ts';
// src/lib/server/services/stamp-card-service.ts
// スタンプカードサービス層 — ビジネスロジックのみ。DB操作はリポジトリfacade経由

import { todayDateJST, weekEndOfDateJST, weekStartOfDateJST } from '#lib/domain/date-utils.ts';
import { pickOmikujiRank } from '#lib/domain/stamp-image.ts';
import { POINT_TERMS } from '#lib/domain/terms.ts';
import { insertPointEntry } from '#lib/server/db/point-repo.ts';
import {
	findCardByChildAndWeek,
	findEnabledStampMasters,
	findEntriesWithMasterByCardId,
	findUnredeemedCardsBefore,
	insertCard,
	insertEntry,
	updateCardStatusIfCollecting,
} from '#lib/server/db/stamp-card-repo.ts';
import { logger } from '#lib/server/logger.ts';

// レア度別排出確率
const RARITY_WEIGHTS: Record<string, number> = {
	N: 60,
	R: 25,
	SR: 12,
	UR: 3,
};

// レア度別ポイント倍率
const RARITY_MULTIPLIER: Record<string, number> = {
	N: 1,
	R: 2,
	SR: 4,
	UR: 8,
};

/** 押印時の基本ポイント（レア度倍率を掛ける） */
const INSTANT_STAMP_BASE = 5;
/** 週末redeem時のスタンプ1個あたりの固定ポイント（レア度無関係） */
const POINTS_PER_STAMP = 10;
/** 5/5コンプリートボーナス（週末redeem時） */
const COMPLETE_BONUS = 50;
/** 週間スロット数（曜日非依存、最大5個） */
const MAX_SLOTS = 5;

export interface StampMasterData {
	id: string;
	name: string;
	emoji: string;
	rarity: string;
}

export interface StampEntryData {
	slot: number;
	stampMasterId: string | null;
	omikujiRank: string | null;
	name: string;
	emoji: string;
	rarity: string;
	loginDate: string;
}

export interface StampCardData {
	id: string;
	childId: ChildId;
	weekStart: string;
	weekEnd: string;
	status: string;
	entries: StampEntryData[];
	canStampToday: boolean;
	totalSlots: number;
	filledSlots: number;
	redeemedPoints: number | null;
}

/** 今週の月曜日と日曜日を取得 (JST 基準、`#lib/domain/date-utils.ts` の週 SSOT 経由) */
function getWeekRange(dateStr: string): { weekStart: string; weekEnd: string } {
	return { weekStart: weekStartOfDateJST(dateStr), weekEnd: weekEndOfDateJST(dateStr) };
}

/** レア度に応じたランダムスタンプ選出 */
function pickRandomStamp(stamps: StampMasterData[]): StampMasterData {
	// レア度ごとにスタンプを分類
	const byRarity: Record<string, StampMasterData[]> = {};
	for (const s of stamps) {
		if (!byRarity[s.rarity]) byRarity[s.rarity] = [];
		byRarity[s.rarity]?.push(s);
	}

	// まずレア度を確率で決定
	const totalWeight = Object.entries(RARITY_WEIGHTS).reduce((sum, [r, w]) => {
		return byRarity[r]?.length ? sum + w : sum;
	}, 0);

	let roll = Math.random() * totalWeight;
	let selectedRarity = 'N';
	for (const [rarity, weight] of Object.entries(RARITY_WEIGHTS)) {
		if (!byRarity[rarity]?.length) continue;
		roll -= weight;
		if (roll <= 0) {
			selectedRarity = rarity;
			break;
		}
	}

	// そのレア度内からランダムに1つ選択
	const pool = byRarity[selectedRarity] ?? stamps;
	return pool[Math.floor(Math.random() * pool.length)] as StampMasterData;
}

/** 有効なスタンプマスタ一覧を取得 */
export async function getEnabledStamps(tenantId: string): Promise<StampMasterData[]> {
	const rows = await findEnabledStampMasters(tenantId);
	return rows.map((r) => ({
		id: r.id,
		name: r.name,
		emoji: r.emoji,
		rarity: r.rarity,
	}));
}

/** 現在の週のスタンプカードを取得（なければ作成） */
export async function getOrCreateCurrentCard(
	childId: ChildId,
	tenantId: string,
): Promise<StampCardData> {
	const today = todayDateJST();
	const { weekStart, weekEnd } = getWeekRange(today);

	// 既存カードを検索
	let card = await findCardByChildAndWeek(childId, weekStart, tenantId);

	if (!card) {
		// 新しいカードを作成
		card = await insertCard({ childId, weekStart, weekEnd, status: 'collecting' }, tenantId);
	}

	// エントリ取得
	const rawEntries = await findEntriesWithMasterByCardId(card.id, tenantId);

	const entries: StampEntryData[] = rawEntries.map((e) => ({
		slot: e.slot,
		stampMasterId: e.stampMasterId,
		omikujiRank: e.omikujiRank,
		name: e.name ?? e.omikujiRank ?? '?',
		emoji: e.emoji ?? '',
		rarity: e.rarity ?? 'N',
		loginDate: e.loginDate,
	}));

	// 今日スタンプ押印済みか確認
	const todayEntry = entries.find((e) => e.loginDate === today);
	const filledSlots = entries.length;

	return {
		id: card.id,
		childId: card.childId,
		weekStart: card.weekStart,
		weekEnd: card.weekEnd,
		status: card.status,
		entries,
		canStampToday: !todayEntry && filledSlots < MAX_SLOTS && card.status === 'collecting',
		totalSlots: MAX_SLOTS,
		filledSlots,
		redeemedPoints: card.redeemedPoints,
	};
}

/** スタンプを押印する（即時 INSTANT_STAMP_POINTS pt 付与） */
export async function stampToday(
	childId: ChildId,
	tenantId: string,
): Promise<
	| { error: 'ALREADY_STAMPED' | 'CARD_FULL' | 'NOT_COLLECTING' | 'NO_STAMPS_AVAILABLE' }
	| { stamp: StampEntryData; cardData: StampCardData; instantPoints: number }
> {
	const today = todayDateJST();
	const cardData = await getOrCreateCurrentCard(childId, tenantId);

	if (cardData.status !== 'collecting') {
		return { error: 'NOT_COLLECTING' };
	}

	// 今日すでに押印済み
	if (cardData.entries.find((e) => e.loginDate === today)) {
		return { error: 'ALREADY_STAMPED' };
	}

	// 7枠すべて埋まっている
	if (cardData.filledSlots >= MAX_SLOTS) {
		return { error: 'CARD_FULL' };
	}

	// ランダムスタンプを選出（レアリティで抽選）
	// 防御層: 万一 stamp master が 0 件でも throw せず error code で gracefully return
	// (本来 dynamodb fallback / sqlite seed / demo fixture すべてに 16 件配備されており
	//  ここに到達するのは onboarding 未完了 tenant 等の異常系のみ)
	const enabledStamps = await getEnabledStamps(tenantId);
	if (enabledStamps.length === 0) {
		logger.error('[stamp] enabledStamps is empty — onboarding seed missing?', {
			context: { childId, tenantId },
		});
		return { error: 'NO_STAMPS_AVAILABLE' };
	}
	const picked = pickRandomStamp(enabledStamps);
	const omikujiRank = pickOmikujiRank(picked.rarity);
	const nextSlot = cardData.filledSlots + 1;

	await insertEntry(
		{
			cardId: cardData.id,
			stampMasterId: picked.id,
			omikujiRank,
			slot: nextSlot,
			loginDate: today,
		},
		tenantId,
	);

	const entry: StampEntryData = {
		slot: nextSlot,
		stampMasterId: picked.id,
		omikujiRank,
		name: picked.name,
		emoji: picked.emoji,
		rarity: picked.rarity,
		loginDate: today,
	};

	// 即時ポイント付与（レア度に応じた報酬）
	const instantPoints = INSTANT_STAMP_BASE * (RARITY_MULTIPLIER[picked.rarity] ?? 1);
	try {
		await insertPointEntry(
			{
				childId,
				amount: instantPoints,
				type: 'stamp_instant',
				description: `スタンプ押印 +${instantPoints} ${POINT_TERMS.unit} (${omikujiRank})`,
			},
			tenantId,
		);
	} catch (error) {
		logger.error('[stamp] insertPointEntry failed after stamp insert', {
			error: String(error),
			context: { childId, tenantId, cardId: cardData.id, slot: nextSlot },
		});
	}

	// 更新後のカード取得
	const updatedCard = await getOrCreateCurrentCard(childId, tenantId);

	return { stamp: entry, cardData: updatedCard, instantPoints };
}

/** スタンプカードの週末 redeem ポイントを計算（スタンプ数 × 固定ポイント + コンプリートボーナス） */
function calcCardPoints(
	entries: StampEntryData[],
	loginMultiplier = 1,
): {
	stampPoints: number;
	completeBonus: number;
	multiplier: number;
	total: number;
} {
	const stampPoints = entries.length * POINTS_PER_STAMP;
	const completeBonus = entries.length >= MAX_SLOTS ? COMPLETE_BONUS : 0;
	const subtotal = stampPoints + completeBonus;
	const total = Math.round(subtotal * loginMultiplier);
	return { stampPoints, completeBonus, multiplier: loginMultiplier, total };
}

/** スタンプカードをポイントに交換（週末 redeem: レアリティボーナス + コンプリートボーナス） */
export async function redeemStampCard(
	childId: ChildId,
	tenantId: string,
	loginMultiplier = 1,
): Promise<
	| { error: 'NO_CARD' | 'ALREADY_REDEEMED' | 'EMPTY_CARD' }
	| { points: number; stampPoints: number; completeBonus: number; multiplier: number }
> {
	const cardData = await getOrCreateCurrentCard(childId, tenantId);

	if (cardData.status === 'redeemed') {
		return { error: 'ALREADY_REDEEMED' };
	}

	if (cardData.entries.length === 0) {
		return { error: 'EMPTY_CARD' };
	}

	const { stampPoints, completeBonus, multiplier, total } = calcCardPoints(
		cardData.entries,
		loginMultiplier,
	);

	// カードを引き換え済みに更新（冪等ガード: 同時リクエスト対策、#2845: childId 所有権検証付き）
	const now = new Date().toISOString();
	const affected = await updateCardStatusIfCollecting(
		childId,
		cardData.id,
		{
			status: 'redeemed',
			redeemedPoints: total,
			redeemedAt: now,
			updatedAt: now,
		},
		tenantId,
	);

	if (affected === 0) {
		return { error: 'ALREADY_REDEEMED' as const };
	}

	// ポイント付与
	await insertPointEntry(
		{
			childId,
			amount: total,
			type: 'stamp_card',
			description: `スタンプカード交換 (${cardData.entries.length}/${MAX_SLOTS}枠)`,
		},
		tenantId,
	);

	return { points: total, stampPoints, completeBonus, multiplier };
}

/**
 * #4687: 今週より前の**未交換カードを全部** redeem する (ログイン時に呼ばれる)。
 *
 * 旧実装は「前週の 1 枚」だけを見ていたため、旅行 / 病気で 1 週間まるごとログインしないと
 * その前の週のカード (5/5 = 最大 100P 相当) が `collecting` のまま永久に残り、子供にも
 * 何も知らされなかった。LP は「週 5 日タップで 1 枚分のポイントに自動交換」と説明しているため、
 * **見つかった未交換カードは全て交換**し、合算して 1 回の演出で知らせる (ADR-0012: 演出は 1 回)。
 *
 * @returns 交換が 1 枚も無ければ null。複数週ぶんは合算し `weeks` に枚数を入れる
 */
export async function autoRedeemPreviousWeek(
	childId: ChildId,
	tenantId: string,
	loginMultiplier = 1,
): Promise<null | {
	points: number;
	stampPoints: number;
	completeBonus: number;
	multiplier: number;
	filledSlots: number;
	totalSlots: number;
	/** 交換したカードの枚数 (1 = 先週ぶんのみ / 2 以上 = 複数週の救済) */
	weeks: number;
}> {
	const today = todayDateJST();
	const { weekStart } = getWeekRange(today);

	// 今週より前の未交換カード (古い順)。前週固定ではなく範囲で引く (#4687)
	const cards = await findUnredeemedCardsBefore(childId, weekStart, tenantId);
	if (cards.length === 0) return null;

	let points = 0;
	let stampPointsTotal = 0;
	let completeBonusTotal = 0;
	let filledSlots = 0;
	let weeks = 0;

	for (const card of cards) {
		const rawEntries = await findEntriesWithMasterByCardId(card.id, tenantId);
		if (rawEntries.length === 0) continue;

		const entries: StampEntryData[] = rawEntries.map((e) => ({
			slot: e.slot,
			stampMasterId: e.stampMasterId,
			omikujiRank: e.omikujiRank,
			name: e.name ?? '?',
			emoji: e.emoji ?? '',
			rarity: e.rarity ?? 'N',
			loginDate: e.loginDate,
		}));

		const { stampPoints, completeBonus, total } = calcCardPoints(entries, loginMultiplier);

		// 冪等ガード: 同時リクエストで二重付与を防ぐ (#2845: childId 所有権検証付き)
		const now = new Date().toISOString();
		const affected = await updateCardStatusIfCollecting(
			childId,
			card.id,
			{ status: 'redeemed', redeemedPoints: total, redeemedAt: now, updatedAt: now },
			tenantId,
		);
		if (affected === 0) continue;

		await insertPointEntry(
			{
				childId,
				amount: total,
				type: 'stamp_card',
				description: `${card.weekStart} の週のスタンプカード交換 (${entries.length}/${MAX_SLOTS}枠)`,
			},
			tenantId,
		);

		points += total;
		stampPointsTotal += stampPoints;
		completeBonusTotal += completeBonus;
		filledSlots += entries.length;
		weeks += 1;
	}

	if (weeks === 0) return null;

	return {
		points,
		stampPoints: stampPointsTotal,
		completeBonus: completeBonusTotal,
		multiplier: loginMultiplier,
		filledSlots,
		totalSlots: MAX_SLOTS * weeks,
		weeks,
	};
}

/** スタンプカードの状態を取得（ホーム画面用の簡易版） */
export async function getStampCardStatus(
	childId: ChildId,
	tenantId: string,
): Promise<StampCardData | null> {
	try {
		return await getOrCreateCurrentCard(childId, tenantId);
	} catch {
		return null;
	}
}
