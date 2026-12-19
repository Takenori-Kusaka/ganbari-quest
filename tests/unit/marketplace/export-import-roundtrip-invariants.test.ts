// tests/unit/marketplace/export-import-roundtrip-invariants.test.ts
// #3143: export/import 4 type の round-trip 不変条件を網羅する単体テスト (予防的)。
//
// export/import クラスタ (#3079/#3083/#3085) が 2 サイクル連続で round-trip blocker を出した
// 構造的問題への予防策。「アプリが許容する全データ状態 ⊆ export/import が往復できる状態」という
// 不変条件を、重量 e2e を待たず develop 軽量レーン (unit) で機械的に表明する。
//
// 本ファイルが固定する根本クラス:
//   ② 値域整合 (#3132): domain validation 上限 ⊆ export schema 上限 / schema 境界の自己整合。
//   ③ 文字種整合 (#3104): 日本語/絵文字を含む name/title/icon が schema + JSON 往復を通る。
// ④ completeness 整合 (#3136/#3106) は dangling avatarUrl = import-service-avatar-remap.test.ts、
//   reward 値域単体 = reward-set-roundtrip-domain.test.ts で既に固定済 (本ファイルは重複しない)。
//
// property-based (fast-check) は未導入 (ADR-0014 OSS 先調査: Pre-PMF で新規 dep は過剰)。Issue #3143 の
// 「過剰なら代表 + 境界の example-based で可」に従い example-based で表明する。

import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { ACTIVITY_BASE_POINTS_MAX, createActivitySchema } from '#lib/domain/validation/activity.ts';
import { ActivityPackItemSchema } from '#lib/marketplace/schemas/activity-pack-schema.ts';
import { ChallengeSetItemSchema } from '#lib/marketplace/schemas/challenge-set-schema.ts';
import { ChecklistItemSchema } from '#lib/marketplace/schemas/checklist-schema.ts';
import { RewardSetItemSchema } from '#lib/marketplace/schemas/reward-set-schema.ts';

// --- 各 type の代表 valid item (日本語 + 絵文字を含む = 文字種往復も兼ねる) ---
const activityItem = (over: Record<string, unknown> = {}) => ({
	name: 'からだをうごかす🏃',
	categoryCode: 'undou',
	icon: '🏃',
	basePoints: 10,
	ageMin: null,
	ageMax: null,
	gradeLevel: null,
	...over,
});
const checklistItem = (over: Record<string, unknown> = {}) => ({
	label: 'はみがき🪥をする',
	icon: '🪥',
	order: 0,
	...over,
});
const challengeItem = (over: Record<string, unknown> = {}) => ({
	title: 'ひなまつりチャレンジ🎎',
	description: '3日間つづけてがんばろう✨',
	monthDay: '03-03',
	durationDays: 3,
	categoryId: 1,
	baseTarget: 10,
	rewardPoints: 100,
	icon: '🎎',
	...over,
});
const rewardItem = (over: Record<string, unknown> = {}) => ({
	title: 'ゲームのじかん🎮',
	points: 50,
	icon: '🎮',
	category: 'other',
	...over,
});

const ok = (schema: Parameters<typeof v.safeParse>[0], data: unknown) =>
	v.safeParse(schema, data).success;

describe('#3143 export/import round-trip 不変条件 (4 type)', () => {
	describe('① 代表データが各 type の schema を通る', () => {
		it('activity-pack / checklist / challenge-set / reward-set の代表 item が valid', () => {
			expect(ok(ActivityPackItemSchema, activityItem())).toBe(true);
			expect(ok(ChecklistItemSchema, checklistItem())).toBe(true);
			expect(ok(ChallengeSetItemSchema, challengeItem())).toBe(true);
			expect(ok(RewardSetItemSchema, rewardItem())).toBe(true);
		});
	});

	describe('② 値域整合: schema 数値上限の境界 (上限値 受理 / 上限+1 拒否)', () => {
		it('activity-pack basePoints 上限 (ACTIVITY_BASE_POINTS_MAX) 受理 / +1 拒否', () => {
			// #3151: 旧 wire 上限 10000 は domain 上限 100 との 100 倍ドリフト (二重定義)。
			// 値域 SSOT 統一後は境界を hardcode せず SSOT 定数から導出する。
			expect(
				ok(ActivityPackItemSchema, activityItem({ basePoints: ACTIVITY_BASE_POINTS_MAX })),
			).toBe(true);
			expect(
				ok(ActivityPackItemSchema, activityItem({ basePoints: ACTIVITY_BASE_POINTS_MAX + 1 })),
			).toBe(false);
		});
		it('activity domain ⊆ export schema: 実 domain validator を oracle に値域整合を cross-assert (#3153)', () => {
			// #3153: 旧 test は basePoints=100 を hardcode し domain validator を import していなかったため、
			// domain max が export schema max を超えて drift しても緑のままだった (#3132 class を catch できない)。
			// 実 domain validator (createActivitySchema) を独立 oracle として import し、
			// 「domain が受理する値は export schema も受理」「export schema の上限超過値は domain も拒否」を assert する。
			const domainActivity = (basePoints: number) => ({
				name: 'からだをうごかす',
				categoryId: 1,
				icon: '🏃',
				basePoints,
				ageMin: null,
				ageMax: null,
			});
			// domain validator の境界を実 validator で確認 (hardcode でなく SSOT 定数 + validator が boundary を決める)。
			expect(
				v.safeParse(createActivitySchema, domainActivity(ACTIVITY_BASE_POINTS_MAX)).success,
			).toBe(true);
			expect(
				v.safeParse(createActivitySchema, domainActivity(ACTIVITY_BASE_POINTS_MAX + 1)).success,
			).toBe(false);
			// domain が受理する最大値は export schema を必ず通る (domain ⊆ schema)。
			expect(
				ok(ActivityPackItemSchema, activityItem({ basePoints: ACTIVITY_BASE_POINTS_MAX })),
			).toBe(true);
			// 値域整合の drift guard (#3151 で SSOT 統一済): SSOT 上限超過は wire schema も拒否する。
			// どちらかが SSOT 定数を離れて値域を広げると本 assert が落ち、
			// #3132 と同 class (domain 値域 ⊄ export schema 値域) の再混入を CI で検出する。
			expect(
				ok(ActivityPackItemSchema, activityItem({ basePoints: ACTIVITY_BASE_POINTS_MAX + 1 })),
			).toBe(false);
		});
		it('checklist order は 0 以上整数 (負値拒否)', () => {
			expect(ok(ChecklistItemSchema, checklistItem({ order: 0 }))).toBe(true);
			expect(ok(ChecklistItemSchema, checklistItem({ order: -1 }))).toBe(false);
		});
		it('challenge-set durationDays 90 / baseTarget 1000 / rewardPoints 10000 上限境界', () => {
			expect(ok(ChallengeSetItemSchema, challengeItem({ durationDays: 90 }))).toBe(true);
			expect(ok(ChallengeSetItemSchema, challengeItem({ durationDays: 91 }))).toBe(false);
			expect(ok(ChallengeSetItemSchema, challengeItem({ baseTarget: 1000 }))).toBe(true);
			expect(ok(ChallengeSetItemSchema, challengeItem({ baseTarget: 1001 }))).toBe(false);
			expect(ok(ChallengeSetItemSchema, challengeItem({ rewardPoints: 10000 }))).toBe(true);
			expect(ok(ChallengeSetItemSchema, challengeItem({ rewardPoints: 10001 }))).toBe(false);
		});
		it('reward-set points 上限 10000 受理 / 10001 拒否 (詳細 domain⊆schema は reward-set-roundtrip-domain.test.ts)', () => {
			expect(ok(RewardSetItemSchema, rewardItem({ points: 10000 }))).toBe(true);
			expect(ok(RewardSetItemSchema, rewardItem({ points: 10001 }))).toBe(false);
		});
	});

	describe('③ 文字種整合: 日本語 + 絵文字を含む文字列が schema + JSON 往復を通る (#3104 root class)', () => {
		const cases: Array<[string, Parameters<typeof v.safeParse>[0], () => unknown]> = [
			['activity-pack', ActivityPackItemSchema, () => activityItem({ name: '日本語🎌テスト活動' })],
			['checklist', ChecklistItemSchema, () => checklistItem({ label: '日本語🧹そうじする' })],
			[
				'challenge-set',
				ChallengeSetItemSchema,
				() => challengeItem({ title: '七夕🎋ちょうせん', description: '願いごと✍️をかこう' }),
			],
			['reward-set', RewardSetItemSchema, () => rewardItem({ title: 'おかし🍪パーティー' })],
		];
		for (const [name, schema, make] of cases) {
			it(`${name}: 非 ASCII (日本語/絵文字) item が JSON シリアライズ往復後も schema を通る`, () => {
				const item = make();
				expect(ok(schema, item)).toBe(true);
				// #3153: 旧 test の `JSON.parse(JSON.stringify(item)).toEqual(item)` は plain object で常に成立する
				// dead assertion だったため除去。export body は JSON 文字列として送受信されるため、JSON 往復後の
				// 「文字列値」を再 parse して schema を通ること (= 非 ASCII が JSON serialize で壊れない) を有効検証する。
				const serialized = JSON.stringify(item);
				// 非 ASCII が JSON 文字列にエスケープ落ちせず保持される (mojibake/欠落の検出)。
				expect(serialized).toContain(String((item as Record<string, unknown>).icon ?? ''));
				expect(ok(schema, JSON.parse(serialized))).toBe(true);
			});
		}
	});

	describe('③b emoji icon (ZWJ 連結含む) が icon maxLength を通る', () => {
		it('家族 ZWJ emoji 👨‍👩‍👧‍👦 (11 UTF-16 code units) が 4 type の icon を通る', () => {
			const zwj = '👨‍👩‍👧‍👦';
			expect(ok(ActivityPackItemSchema, activityItem({ icon: zwj }))).toBe(true);
			expect(ok(ChecklistItemSchema, checklistItem({ icon: zwj }))).toBe(true);
			expect(ok(ChallengeSetItemSchema, challengeItem({ icon: zwj }))).toBe(true);
			expect(ok(RewardSetItemSchema, rewardItem({ icon: zwj }))).toBe(true);
		});
	});
});
