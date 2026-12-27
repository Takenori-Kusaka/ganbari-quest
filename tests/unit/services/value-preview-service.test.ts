// tests/unit/services/value-preview-service.test.ts
// #1600 ADR-0023 I9 — 初月価値プレビューサービスのユニットテスト
//
// **日付は JST SSOT (`todayDateJST` / `addDaysJST`) で組み立てる** (#4015 / #4192 で是正)。
// 旧実装は `new Date().toISOString().slice(0,10)` = **UTC** で期待値を作っていたが、
// service 側は `todayDateJST()` で数えるため、UTC 15:00〜24:00 (= JST 00:00〜09:00) の 9 時間だけ
// 両者が 1 日ずれて `daysSinceTenantSignup` が全て off-by-one で落ちた
// (2026-08-02 00:0x JST の CI で実際に発生)。「1 日のうち 15 時間しか通らない test」は
// 検証としても回帰検出としても成立しないため、被検証コードと同じ SSOT に合わせる。

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDaysJST, todayDateJST } from '../../../src/lib/domain/date-utils';
import * as schema from '../../../src/lib/server/db/schema';
import { closeDb, createTestDb, resetDb, type TestDb, type TestSqlite } from '../helpers/test-db';

let sqlite: TestSqlite;
let testDb: TestDb;

vi.mock('#lib/server/db', () => ({
	get db() {
		return testDb;
	},
}));
vi.mock('#lib/server/db/client.ts', () => ({
	get db() {
		return testDb;
	},
}));
vi.mock('#lib/server/logger.ts', () => ({
	logger: {
		info: vi.fn(),
		error: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
	},
}));

import {
	getTenantValuePreview,
	MILESTONES,
} from '../../../src/lib/server/services/value-preview-service';

const TENANT = 'tenant-1600';

beforeAll(() => {
	({ sqlite, db: testDb } = createTestDb());
});

afterAll(() => {
	closeDb(sqlite);
});

function seed(opts: { childCreatedAt: string }): { childId: number } {
	resetDb(sqlite);
	const child = testDb
		.insert(schema.children)
		.values({
			nickname: 'プレビュー子',
			age: 6,
			theme: 'blue',
			createdAt: opts.childCreatedAt,
		})
		.returning()
		.get();
	// #2362 PR-3 Phase 7b-2c: child_activities へ insert (child.id 紐付け)
	testDb
		.insert(schema.childActivities)
		.values({
			childId: child.id,
			name: 'たいそう',
			categoryId: 1,
			icon: '🤸',
			basePoints: 5,
		})
		.run();
	testDb
		.insert(schema.childActivities)
		.values({
			childId: child.id,
			name: 'えほん',
			categoryId: 2,
			icon: '📖',
			basePoints: 5,
		})
		.run();
	return { childId: child.id };
}

function logActivity(
	childId: number,
	activityId: number,
	recordedDate: string,
	points = 5,
	streakBonus = 0,
) {
	testDb
		.insert(schema.activityLogs)
		.values({
			childId,
			activityId,
			points,
			streakDays: 1,
			streakBonus,
			recordedDate,
			recordedAt: `${recordedDate}T10:00:00.000Z`,
		})
		.run();
}

describe('getTenantValuePreview - 子供未登録', () => {
	beforeEach(() => {
		resetDb(sqlite);
	});

	it('子供 0 件のテナントは空のプレビューを返す', async () => {
		const preview = await getTenantValuePreview(TENANT);
		expect(preview.children).toHaveLength(0);
		expect(preview.tenantSignupDate).toBeNull();
		expect(preview.daysSinceTenantSignup).toBeNull();
		expect(preview.isInFirstMonth).toBe(false);
		expect(preview.previewEligible).toBe(false);
	});
});

describe('getTenantValuePreview - 初月期間判定', () => {
	it('signup 5 日後は isInFirstMonth=true / previewEligible=true', async () => {
		const today = todayDateJST();
		const fiveDaysAgo = addDaysJST(todayDateJST(), -5);
		seed({ childCreatedAt: `${fiveDaysAgo}T10:00:00.000Z` });

		const preview = await getTenantValuePreview(TENANT);
		expect(preview.tenantSignupDate).toBe(fiveDaysAgo);
		expect(preview.daysSinceTenantSignup).toBe(5);
		expect(preview.isInFirstMonth).toBe(true);
		expect(preview.previewEligible).toBe(true);
		// 確認: today が定数のため 0 ではない
		expect(today.length).toBe(10);
	});

	it('signup 60 日後は isInFirstMonth=false / previewEligible=true', async () => {
		const sixtyDaysAgo = addDaysJST(todayDateJST(), -60);
		seed({ childCreatedAt: `${sixtyDaysAgo}T10:00:00.000Z` });

		const preview = await getTenantValuePreview(TENANT);
		expect(preview.daysSinceTenantSignup).toBe(60);
		expect(preview.isInFirstMonth).toBe(false);
		expect(preview.previewEligible).toBe(true);
	});

	it('signup 当日 (0 日経過) は previewEligible=false', async () => {
		const today = todayDateJST();
		seed({ childCreatedAt: `${today}T00:00:00.000Z` });

		const preview = await getTenantValuePreview(TENANT);
		expect(preview.daysSinceTenantSignup).toBe(0);
		expect(preview.isInFirstMonth).toBe(true);
		expect(preview.previewEligible).toBe(false);
	});
});

describe('getTenantValuePreview - マイルストーン判定', () => {
	it('活動記録 0 件は全マイルストーン未達成', async () => {
		const fiveDaysAgo = addDaysJST(todayDateJST(), -5);
		seed({ childCreatedAt: `${fiveDaysAgo}T10:00:00.000Z` });

		const preview = await getTenantValuePreview(TENANT);
		const child = preview.children[0];
		expect(child).toBeDefined();
		expect(child?.totalActivities).toBe(0);
		expect(child?.milestones.every((m) => !m.achieved)).toBe(true);
	});

	it('活動 1 件で first_record マイルストーン達成', async () => {
		const fiveDaysAgo = addDaysJST(todayDateJST(), -5);
		const { childId } = seed({ childCreatedAt: `${fiveDaysAgo}T10:00:00.000Z` });
		logActivity(childId, 1, fiveDaysAgo);

		const preview = await getTenantValuePreview(TENANT);
		const child = preview.children[0];
		expect(child?.totalActivities).toBe(1);
		const firstRecord = child?.milestones.find((m) => m.id === 'first_record');
		expect(firstRecord?.achieved).toBe(true);
		expect(firstRecord?.achievedAt).toBe(fiveDaysAgo);

		// 連続記録マイルストーンは未達成
		const s7 = child?.milestones.find((m) => m.id === 'streak_7');
		expect(s7?.achieved).toBe(false);
	});

	// #4268: 旧 `records_5` / `records_10` の達成テストは、軸そのものを撤去したため
	// 「量では褒めない」ことの回帰テストに置き換えた (assertion の弱体化ではない)。
	it('同じ日に 10 件記録しても量ベースの称賛は 1 件も発生しない (#4268)', async () => {
		const tenDaysAgo = addDaysJST(todayDateJST(), -10);
		const { childId } = seed({ childCreatedAt: `${tenDaysAgo}T10:00:00.000Z` });
		// 同一日に 10 件 = 「量」は十分だが「続いた」わけではない
		const sameDay = addDaysJST(todayDateJST(), -1);
		for (let i = 0; i < 10; i++) {
			logActivity(childId, 1, sameDay);
		}

		const preview = await getTenantValuePreview(TENANT);
		const child = preview.children[0];
		expect(child?.totalActivities).toBe(10);

		// 達成するのは「開始」(first_record) のみ。連続日数系は 1 日しか記録していないので未達成
		const achieved = (child?.milestones ?? []).filter((m) => m.achieved).map((m) => m.id);
		expect(achieved).toEqual(['first_record']);
	});

	it('7 日連続記録で streak_7 マイルストーン達成（longest streak で判定）', async () => {
		const fifteenDaysAgo = addDaysJST(todayDateJST(), -15);
		const { childId } = seed({ childCreatedAt: `${fifteenDaysAgo}T10:00:00.000Z` });
		// 7 連続日記録
		for (let i = 0; i < 7; i++) {
			const date = addDaysJST(todayDateJST(), -(15 - i));
			logActivity(childId, 1, date);
		}

		const preview = await getTenantValuePreview(TENANT);
		const child = preview.children[0];
		expect(child?.longestStreak).toBe(7);
		const s7 = child?.milestones.find((m) => m.id === 'streak_7');
		expect(s7?.achieved).toBe(true);
		const s14 = child?.milestones.find((m) => m.id === 'streak_14');
		expect(s14?.achieved).toBe(false);
	});
});

describe('getTenantValuePreview - カテゴリ別集計', () => {
	it('複数カテゴリの記録が categoryBreakdown に件数降順で並ぶ', async () => {
		const tenDaysAgo = addDaysJST(todayDateJST(), -10);
		const { childId } = seed({ childCreatedAt: `${tenDaysAgo}T10:00:00.000Z` });

		// カテゴリ1 (activityId=1): 3 件、カテゴリ2 (activityId=2): 1 件
		for (let i = 0; i < 3; i++) {
			const date = addDaysJST(todayDateJST(), -(10 - i));
			logActivity(childId, 1, date);
		}
		const recentDate = addDaysJST(todayDateJST(), -1);
		logActivity(childId, 2, recentDate);

		const preview = await getTenantValuePreview(TENANT);
		const child = preview.children[0];
		expect(child?.categoryBreakdown).toHaveLength(2);
		expect(child?.categoryBreakdown[0]?.categoryId).toBe('1');
		expect(child?.categoryBreakdown[0]?.count).toBe(3);
		expect(child?.categoryBreakdown[1]?.categoryId).toBe('2');
		expect(child?.categoryBreakdown[1]?.count).toBe(1);
	});
});

describe('MILESTONES 定義', () => {
	it('4 件のマイルストーンが定義されている (#4268: 量ベース 2 件を撤去)', () => {
		expect(MILESTONES).toHaveLength(4);
	});

	it('count 系は「開始」の 1 件のみで、残りは全て streak 系 (#4268)', () => {
		const counts = MILESTONES.filter((m) => m.kind === 'count');
		const streaks = MILESTONES.filter((m) => m.kind === 'streak');
		expect(counts).toHaveLength(1);
		expect(counts[0]?.id).toBe('first_record');
		expect(counts[0]?.threshold).toBe(1);
		expect(streaks.length).toBeGreaterThan(0);
	});

	it('閾値が単調増加で重複しない（kind 別に）', () => {
		const counts = MILESTONES.filter((m) => m.kind === 'count').map((m) => m.threshold);
		const sortedCounts = [...counts].sort((a, b) => a - b);
		expect(counts).toEqual(sortedCounts);
		expect(new Set(counts).size).toBe(counts.length);

		const streaks = MILESTONES.filter((m) => m.kind === 'streak').map((m) => m.threshold);
		const sortedStreaks = [...streaks].sort((a, b) => a - b);
		expect(streaks).toEqual(sortedStreaks);
		expect(new Set(streaks).size).toBe(streaks.length);
	});
});
