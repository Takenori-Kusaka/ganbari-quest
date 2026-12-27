import type { ChildId } from '#lib/domain/ids.ts';
// Demo IBattleRepo implementation
// ADR-0048 §決定 §2: stateless Fake (read) + Stub (write) hybrid.
// #2097 Phase B-5b + battle fixture: 日次バトル fixture を返すことで
// /demo/lower/battle 等の RPG バトル画面が demo 環境でも稼働する。

import type { BattleOutcome, BattleStats } from '#lib/domain/battle-types.ts';
import { todayDateJST } from '#lib/domain/date-utils.ts';
import { DEMO_BATTLES, TODAY } from '#lib/server/demo/demo-data.ts';
import type { DailyBattleRow, EnemyCollectionRow } from '../interfaces/battle-repo.interface';

export async function findTodayBattle(
	childId: ChildId,
	date: string,
	_tenantId: string,
): Promise<DailyBattleRow | undefined> {
	const exact = DEMO_BATTLES.find((b) => b.childId === childId && b.date === date);
	if (exact) return exact;
	// fixture の「当日」は固定日付 (TODAY) なので、実際の今日と一致しない。素通しにすると
	// battle-service が Math.random() で敵を選び、同じコミットでも表示 (LP スクリーンショット
	// を含む) が実行ごとに変わる。実際の今日を問われたら fixture の当日 battle を返して敵を固定する。
	if (date !== todayDateJST()) return undefined;
	const fixtureToday = DEMO_BATTLES.find((b) => b.childId === childId && b.date === TODAY);
	return fixtureToday ? { ...fixtureToday, date } : undefined;
}

export async function findRecentBattles(
	childId: ChildId,
	limit: number,
	_tenantId: string,
): Promise<DailyBattleRow[]> {
	// 新しい順 (date DESC) で返す
	return DEMO_BATTLES.filter((b) => b.childId === childId)
		.slice()
		.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
		.slice(0, limit);
}

export async function countConsecutiveLosses(
	_childId: ChildId,
	_tenantId: string,
): Promise<number> {
	return 0;
}

export async function insertDailyBattle(
	_childId: ChildId,
	_enemyId: number,
	_date: string,
	_playerStats: BattleStats,
	_tenantId: string,
): Promise<string> {
	// Stub: return dummy battle id
	return '0';
}

export async function completeBattle(
	_battleId: string,
	_outcome: BattleOutcome,
	_rewardPoints: number,
	_turnsUsed: number,
	_tenantId: string,
): Promise<void> {
	// Stub: no-op
}

export async function completeBattleAndGrantPoints(
	_battleId: string,
	_result: { outcome: BattleOutcome; rewardPoints: number; turnsUsed: number },
	_ledger: { childId: ChildId; amount: number; description: string },
	_tenantId: string,
): Promise<number> {
	// Stub: demo は write 非永続 (ADR-0048)。flip 成立扱いにして UI 契約だけ満たす。
	return 1;
}

export async function findCollection(
	_childId: ChildId,
	_tenantId: string,
): Promise<EnemyCollectionRow[]> {
	return [];
}

export async function upsertCollectionEntry(
	_childId: ChildId,
	_enemyId: number,
	_tenantId: string,
): Promise<void> {
	// Stub: no-op
}
