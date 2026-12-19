// tests/unit/services/activity-import-service.test.ts
// activity-import-service unit tests
//
// #2458-A1 (2026-05-26): facade rewrite で family master `activities` table への
// parallel write を撤去。本テストは新挙動 (per-child instance bulk insert のみ) を検証する。
// 旧 `mockInsertActivity` (facade) は assert 対象外 (内部実装としても呼ばれない)。
//
// #4692 (2026-08-20): childIds 未指定時の「tenant 最初の child に bind」silent fallback を撤去。
// 取込先未指定は ActivityImportTargetRequiredError で fail-fast する (別の子のタブで復元しても
// 最初の子に入る事故の構造的排除)。全 case で childIds を明示する。
//
// #2558 (2026-05-28): dedup scope を tenant 全体から child 単位に修正。
// dedup は `findActivitiesByChild` (child 単位) で行うため、importActivities 系テストは
// `mockFindActivitiesByChild` を既存名 source に使う (旧 `mockFindActivities` は
// previewActivityImport 専用)。末尾の「#2558 per-child dedup 回帰」describe が
// 顧客クレーム (2 人目に同パック取込 → imported:0 退行) を捕捉する。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asCategoryId, asChildId, type ChildId } from '#lib/domain/ids.ts';
import type { ActivityPackItem } from '../../../src/lib/domain/activity-pack';

// ---------- Top-level mocks ----------

const mockFindActivities = vi.fn();
// #2362 PR-3: per-child instance 配信
const mockInsertActivitiesBulk = vi.fn();
// #2558: per-child dedup 用 (child ごとの既存 activity 名読み取り)
const mockFindActivitiesByChild = vi.fn();
// #2458-A1: childIds 未指定 fallback 用
const mockFindAllChildren = vi.fn();

vi.mock('#lib/server/db/activity-repo.ts', () => ({
	findActivities: (...args: unknown[]) => mockFindActivities(...args),
}));

vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		childActivity: {
			insertActivitiesBulk: (...args: unknown[]) => mockInsertActivitiesBulk(...args),
			findActivitiesByChild: (...args: unknown[]) => mockFindActivitiesByChild(...args),
		},
		child: { findAllChildren: (...args: unknown[]) => mockFindAllChildren(...args) },
		// #4693: importActivities は取込直前に quota を強制するため、プラン解決 (契約 4 列) を読む。
		// 本 file の関心は dedup / 件数集計なので、上限のない有料テナントを返して素通りさせる
		// (上限そのものの検証は tests/unit/services/activity-quota-import-enforcement.test.ts)。
		auth: {
			findTenantById: async () => ({
				tenantId: 'test-tenant-001',
				status: 'active',
				plan: 'monthly',
				stripeSubscriptionId: 'sub_test',
			}),
		},
	}),
}));

vi.mock('#lib/server/auth/factory.ts', () => ({
	getAuthMode: () => 'cognito',
}));

vi.mock('#lib/server/services/trial-service.ts', () => ({
	getTrialStatus: async () => ({
		isTrialActive: false,
		trialUsed: false,
		trialStartDate: null,
		trialEndDate: null,
		trialTier: null,
		daysRemaining: 0,
		source: null,
		convertedToPaid: false,
	}),
}));

// #2458-A1: importActivities が childIds 未指定時に dynamic import する fallback
vi.mock('#lib/server/db/child-repo.ts', () => ({
	findAllChildren: (...args: unknown[]) => mockFindAllChildren(...args),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('#lib/domain/validation/activity.ts', () => ({
	CATEGORY_CODES: ['undou', 'benkyou', 'seikatsu', 'kouryuu', 'souzou'],
}));

// ---------- Import after mocks ----------

import {
	ActivityImportTargetRequiredError,
	importActivities,
	previewActivityImport,
} from '../../../src/lib/server/services/activity-import-service';

// ---------- Helpers ----------

const TENANT = 'test-tenant-001';
// #4692: childIds は必須 (旧 first-child silent fallback は撤去)。既定の配信先として使う。
const FIRST_CHILD_ID = asChildId(999);
const DEFAULT_OPTS = { childIds: [FIRST_CHILD_ID] } as const;

function makeItem(overrides: Partial<ActivityPackItem> = {}): ActivityPackItem {
	return {
		name: 'テスト活動',
		categoryCode: 'undou',
		icon: '🏃',
		basePoints: 5,
		ageMin: 3,
		ageMax: 12,
		gradeLevel: null,
		...overrides,
	};
}

// ---------- Reset ----------

beforeEach(() => {
	vi.clearAllMocks();
	mockFindActivities.mockResolvedValue([]);
	// #2824 (取込永続 honesty): insertActivitiesBulk は SQLite / DynamoDB 本実装と同様に
	//   「作成した row (name 込み)」を返す。importActivities は imported を実 persist 結果
	//   (返り値の name 集合) から算出するため、mock も入力を echo する必要がある。
	//   旧 mock の `mockResolvedValue([])` は「persist 0 件」を意味し、imported を偽る経路を
	//   隠してしまうため echo に変更した (ADR-0006 assertion 弱体化ではなく現実即応の強化)。
	mockInsertActivitiesBulk.mockImplementation(async (inputs: Array<{ name: string }>) =>
		inputs.map((i, idx) => ({ id: idx + 1, ...i })),
	);
	// #2558: 既定では各 child に既存 activity なし (per-child dedup の baseline)
	mockFindActivitiesByChild.mockResolvedValue([]);
	mockFindAllChildren.mockResolvedValue([{ id: FIRST_CHILD_ID, nickname: 'first' }]);
});

// ==========================================================
// previewActivityImport
// ==========================================================

describe('previewActivityImport', () => {
	it('既存活動なし -> 全て新規', async () => {
		const items = [
			makeItem({ name: 'サッカー', categoryCode: 'undou' }),
			makeItem({ name: '読書', categoryCode: 'benkyou' }),
			makeItem({ name: 'おかたづけ', categoryCode: 'seikatsu' }),
		];

		const result = await previewActivityImport(items, TENANT);

		expect(result.total).toBe(3);
		expect(result.newActivities).toBe(3);
		expect(result.duplicates).toBe(0);
		expect(result.duplicateNames).toEqual([]);
	});

	it('一部が重複 -> 正しいカウント', async () => {
		mockFindActivities.mockResolvedValue([{ name: 'サッカー' }, { name: 'おかたづけ' }]);

		const items = [
			makeItem({ name: 'サッカー', categoryCode: 'undou' }),
			makeItem({ name: '読書', categoryCode: 'benkyou' }),
			makeItem({ name: 'おかたづけ', categoryCode: 'seikatsu' }),
		];

		const result = await previewActivityImport(items, TENANT);

		expect(result.total).toBe(3);
		expect(result.newActivities).toBe(1);
		expect(result.duplicates).toBe(2);
		expect(result.duplicateNames).toEqual(['サッカー', 'おかたづけ']);
	});

	it('byCategory が正しく集計される', async () => {
		const items = [
			makeItem({ name: 'サッカー', categoryCode: 'undou' }),
			makeItem({ name: '水泳', categoryCode: 'undou' }),
			makeItem({ name: '読書', categoryCode: 'benkyou' }),
			makeItem({ name: 'お絵かき', categoryCode: 'souzou' }),
		];

		const result = await previewActivityImport(items, TENANT);

		expect(result.byCategory).toEqual({
			undou: 2,
			benkyou: 1,
			souzou: 1,
		});
	});

	it('空の入力 -> 全てゼロ', async () => {
		const result = await previewActivityImport([], TENANT);

		expect(result.total).toBe(0);
		expect(result.newActivities).toBe(0);
		expect(result.duplicates).toBe(0);
		expect(result.duplicateNames).toEqual([]);
		expect(result.byCategory).toEqual({});
	});

	it('全て重複 -> newActivities が 0', async () => {
		mockFindActivities.mockResolvedValue([{ name: 'サッカー' }, { name: '読書' }]);

		const items = [makeItem({ name: 'サッカー' }), makeItem({ name: '読書' })];

		const result = await previewActivityImport(items, TENANT);

		expect(result.total).toBe(2);
		expect(result.newActivities).toBe(0);
		expect(result.duplicates).toBe(2);
	});

	it('tenantId が findActivities に渡される', async () => {
		await previewActivityImport([], TENANT);

		expect(mockFindActivities).toHaveBeenCalledWith(TENANT);
	});
});

// ==========================================================
// importActivities (#2458-A1: child_activities 経由のみ)
// ==========================================================

describe('importActivities', () => {
	// ──────────────────────────────────────────────────────────
	// 基本動作 — childIds 未指定 (fallback)
	// ──────────────────────────────────────────────────────────

	it('全て新規 -> 全て per-child bulk に渡される (childIds 明示)', async () => {
		const items = [
			makeItem({ name: 'サッカー', categoryCode: 'undou' }),
			makeItem({ name: '読書', categoryCode: 'benkyou' }),
		];

		const result = await importActivities(items, TENANT, { childIds: [FIRST_CHILD_ID] });

		expect(result.imported).toBe(2);
		expect(result.skipped).toBe(0);
		expect(result.errors).toEqual([]);
		expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(1);
		const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
		expect(bulkArgs).toHaveLength(2);
		expect(bulkArgs[0]).toMatchObject({ childId: FIRST_CHILD_ID, name: 'サッカー' });
		expect(bulkArgs[1]).toMatchObject({ childId: FIRST_CHILD_ID, name: '読書' });
	});

	it('重複がスキップされる (#2558: fallback child の既存名で per-child dedup)', async () => {
		// #2558: dedup は findActivitiesByChild (child 単位) で行う。
		// fallback bind 先 FIRST_CHILD_ID に既に「サッカー」がある状態を再現。
		mockFindActivitiesByChild.mockResolvedValue([{ name: 'サッカー' }]);

		const items = [
			makeItem({ name: 'サッカー', categoryCode: 'undou' }),
			makeItem({ name: '読書', categoryCode: 'benkyou' }),
		];

		const result = await importActivities(items, TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(1);
		expect(result.errors).toEqual([]);
		expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(1);
		const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
		expect(bulkArgs).toHaveLength(1);
		expect(bulkArgs[0]).toMatchObject({ name: '読書' });
	});

	it('不明なカテゴリ -> エラー記録される', async () => {
		const items = [makeItem({ name: '謎の活動', categoryCode: 'unknown' as never })];

		const result = await importActivities(items, TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(0);
		expect(result.skipped).toBe(0);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toContain('謎の活動');
		expect(result.errors[0]).toContain('unknown');
		expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
	});

	it('per-child bulk が全件スロー -> imported=0 (偽の成功件数を出さない、#2824)', async () => {
		// #2824 取込永続 honesty: insertActivitiesBulk が throw したら persist 0 件。
		//   旧テストは imported=2 を期待していたが、これは「N 件登録しました」と偽る根因
		//   そのものだった。本番 DynamoDB stub / 容量超過 等で全 write が失敗しても UI に
		//   成功件数を出していた。修正後は persist 成功 0 → imported=0、errors に失敗を記録する。
		mockInsertActivitiesBulk.mockRejectedValueOnce(new Error('DB constraint violation'));

		const items = [
			makeItem({ name: '失敗する活動', categoryCode: 'undou' }),
			makeItem({ name: 'もうひとつの活動', categoryCode: 'benkyou' }),
		];

		const result = await importActivities(items, TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(0);
		// errors: ① per-child bulk 失敗 ② 「2 件を保存できませんでした」
		expect(result.errors.length).toBeGreaterThanOrEqual(2);
		expect(result.errors.some((e) => e.includes('per-child instance 作成失敗'))).toBe(true);
		expect(result.errors.some((e) => e.includes('DB constraint violation'))).toBe(true);
		expect(result.errors.some((e) => e.includes('保存できませんでした'))).toBe(true);
		// #2830: failed は「実失敗 activity 数」= 2 (errors.length と無関係に正確)
		expect(result.failed).toBe(2);
	});

	// ──────────────────────────────────────────────────────────
	// #2830: failed 件数精度 — errors 配列長と実失敗 activity 数の乖離
	// AC1: failed = 実失敗 activity 数 (errors.length と分離)
	// AC3: bulk throw 1 回 × 複数 activity / child A 成功・child B 失敗 を assert
	// ──────────────────────────────────────────────────────────
	describe('#2830 partial-failure failed 件数精度', () => {
		it('AC3 正例: bulk throw 1 回 × 複数 activity -> failed=実失敗数 ≠ errors.length', async () => {
			// 5 件全てが新規。fallback 単一 child に対する bulk が 1 回 throw する。
			// errors は ① per-child catch 行 ② 集計行 の 2 本しか積まれないが、
			// 実際には 5 activity 全てが persist 失敗している。
			mockInsertActivitiesBulk.mockRejectedValueOnce(new Error('bulk insert exploded'));

			const items = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
				makeItem({ name: 'C', categoryCode: 'seikatsu' }),
				makeItem({ name: 'D', categoryCode: 'kouryuu' }),
				makeItem({ name: 'E', categoryCode: 'souzou' }),
			];

			const result = await importActivities(items, TENANT, DEFAULT_OPTS);

			expect(result.imported).toBe(0);
			// failed は実失敗 activity 数 = 5 (errors.length は 2 程度に留まる)
			expect(result.failed).toBe(5);
			// 乖離の核心: errors.length は 5 を表現できない (= 旧 errorsCount 過小表示の証跡)
			expect(result.errors.length).toBeLessThan(result.failed);
		});

		it('AC3 正例: child A 成功 / child B 失敗 -> failed は失敗 child 分のみ計上', async () => {
			const CHILD_A = asChildId(11);
			const CHILD_B = asChildId(22);
			mockFindActivitiesByChild.mockResolvedValue([]);
			// child A の bulk は成功 (入力 echo)、child B の bulk は throw。
			mockInsertActivitiesBulk.mockImplementation(
				async (inputs: Array<{ childId: ChildId; name: string }>) => {
					const cid = inputs[0]?.childId;
					if (cid === CHILD_B) throw new Error('child B write failed');
					return inputs.map((i, idx) => ({ id: idx + 1, ...i }));
				},
			);

			const items = [
				makeItem({ name: 'なわとび', categoryCode: 'undou' }),
				makeItem({ name: 'おんどく', categoryCode: 'benkyou' }),
			];

			const result = await importActivities(items, TENANT, { childIds: [CHILD_A, CHILD_B] });

			// imported は「いずれかの child に persist できた名前数」= 2 (child A で成功)。
			expect(result.imported).toBe(2);
			// child A で全名が成功するため、name 粒度の failed は 0 (現行 name 集合仕様)。
			// AC2: name 粒度仕様を honest に反映 (child B 失敗は errors で可視化)。
			expect(result.failed).toBe(0);
			expect(result.errors.some((e) => e.includes('child B write failed'))).toBe(true);
		});

		it('AC3 負例: 全 child 成功 -> failed=0 (false positive を出さない)', async () => {
			const result = await importActivities(
				[makeItem({ name: 'X', categoryCode: 'undou' })],
				TENANT,
				{ childIds: [asChildId(1), asChildId(2)] },
			);
			expect(result.imported).toBe(1);
			expect(result.failed).toBe(0);
			expect(result.errors).toEqual([]);
		});

		it('AC1 負例: カテゴリ不明 (validation error) は failed に計上しない (persist 失敗ではない)', async () => {
			// validation error は plannedNewNames に入らないため persist 失敗ではなく、
			// failed=0。errors には記録される (件数の意味を混同しない)。
			const items = [makeItem({ name: '謎', categoryCode: 'invalid' as never })];
			const result = await importActivities(items, TENANT, DEFAULT_OPTS);

			expect(result.imported).toBe(0);
			expect(result.failed).toBe(0);
			expect(result.errors).toHaveLength(1);
		});
	});

	it('混合シナリオ: 新規 + 重複 + カテゴリエラー', async () => {
		// #2558: per-child dedup (fallback child に「既存活動」あり)
		mockFindActivitiesByChild.mockResolvedValue([{ name: '既存活動' }]);

		const items = [
			makeItem({ name: '既存活動', categoryCode: 'undou' }),
			makeItem({ name: '新規OK', categoryCode: 'benkyou' }),
			makeItem({ name: 'カテゴリ不明', categoryCode: 'invalid' as never }),
		];

		const result = await importActivities(items, TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(1);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toContain('カテゴリ不明');
	});

	it('同名が入力に2回 -> 2つ目は existingNames.add で重複扱い', async () => {
		const items = [
			makeItem({ name: '同名活動', categoryCode: 'undou' }),
			makeItem({ name: '同名活動', categoryCode: 'benkyou' }),
		];

		const result = await importActivities(items, TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(1);
		expect(result.errors).toEqual([]);
	});

	it('per-child bulk に正しい引数が渡される', async () => {
		const items = [
			makeItem({
				name: 'テスト活動',
				categoryCode: 'seikatsu',
				icon: '🧹',
				basePoints: 3,
				ageMin: 4,
				ageMax: 10,
				triggerHint: 'おかたづけの後',
			}),
		];

		await importActivities(items, TENANT, DEFAULT_OPTS);

		const [bulkArgs, tenantArg] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
		expect(tenantArg).toBe(TENANT);
		expect(bulkArgs[0]).toMatchObject({
			childId: FIRST_CHILD_ID,
			name: 'テスト活動',
			categoryId: asCategoryId(3), // seikatsu is index 2 + 1 = 3
			icon: '🧹',
			basePoints: 3,
			triggerHint: 'おかたづけの後',
			sourcePresetId: null,
			priority: 'optional',
		});
		// #2458-A1: ChildActivity に存在しない field は drop されること
		expect(bulkArgs[0]).not.toHaveProperty('ageMin');
		expect(bulkArgs[0]).not.toHaveProperty('ageMax');
	});

	// ──────────────────────────────────────────────────────────
	// #1758 (#1709-D): mustDefault + applyMustDefault による priority 制御
	// ──────────────────────────────────────────────────────────

	describe('#1758 mustDefault / applyMustDefault による priority 設定', () => {
		it('applyMustDefault=true かつ mustDefault=true -> priority=must', async () => {
			const items = [
				makeItem({ name: 'はみがきした', categoryCode: 'seikatsu', mustDefault: true }),
			];

			await importActivities(items, TENANT, { ...DEFAULT_OPTS, applyMustDefault: true });

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({
				name: 'はみがきした',
				priority: 'must',
			});
		});

		it('applyMustDefault=true でも mustDefault=false の活動は priority=optional', async () => {
			const items = [
				makeItem({ name: 'はみがきした', categoryCode: 'seikatsu', mustDefault: true }),
				makeItem({ name: 'なわとびした', categoryCode: 'undou', mustDefault: false }),
			];

			await importActivities(items, TENANT, { ...DEFAULT_OPTS, applyMustDefault: true });

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({ name: 'はみがきした', priority: 'must' });
			expect(bulkArgs[1]).toMatchObject({ name: 'なわとびした', priority: 'optional' });
		});

		it('applyMustDefault=false なら mustDefault=true の活動でも priority=optional', async () => {
			const items = [
				makeItem({ name: 'はみがきした', categoryCode: 'seikatsu', mustDefault: true }),
				makeItem({ name: 'おきがえした', categoryCode: 'seikatsu', mustDefault: true }),
			];

			await importActivities(items, TENANT, { ...DEFAULT_OPTS, applyMustDefault: false });

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs).toHaveLength(2);
			for (const arg of bulkArgs) {
				expect(arg.priority).toBe('optional');
			}
		});

		it('options 未指定（既定）-> applyMustDefault=false 扱い -> 全て optional', async () => {
			const items = [
				makeItem({ name: 'はみがきした', categoryCode: 'seikatsu', mustDefault: true }),
			];

			await importActivities(items, TENANT, DEFAULT_OPTS);

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({ priority: 'optional' });
		});

		it('後方互換: 第3引数に文字列を渡すと presetId として扱われる', async () => {
			const items = [makeItem({ name: 'テスト活動', categoryCode: 'undou', mustDefault: true })];

			await importActivities(items, TENANT, { ...DEFAULT_OPTS, presetId: 'kinder-starter' });

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({
				sourcePresetId: 'kinder-starter',
				priority: 'optional', // applyMustDefault 未指定なので false 扱い
			});
		});

		it('options.presetId と applyMustDefault が両方反映される', async () => {
			const items = [
				makeItem({ name: 'はみがきした', categoryCode: 'seikatsu', mustDefault: true }),
			];

			await importActivities(items, TENANT, {
				...DEFAULT_OPTS,
				presetId: 'kinder-starter',
				applyMustDefault: true,
			});

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({
				sourcePresetId: 'kinder-starter',
				priority: 'must',
			});
		});
	});

	it('triggerHint が undefined の場合 null に変換される', async () => {
		const items = [
			makeItem({
				name: 'ヒントなし',
				categoryCode: 'undou',
				triggerHint: undefined,
			}),
		];

		await importActivities(items, TENANT, DEFAULT_OPTS);

		const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
		expect(bulkArgs[0]).toMatchObject({ triggerHint: null });
	});

	it('全カテゴリコードが正しい categoryId にマッピングされる', async () => {
		const codeToExpectedId: Record<string, number> = {
			undou: 1,
			benkyou: 2,
			seikatsu: 3,
			kouryuu: 4,
			souzou: 5,
		};

		const items = Object.entries(codeToExpectedId).map(([code, _], i) =>
			makeItem({ name: `活動${i}`, categoryCode: code as never }),
		);

		await importActivities(items, TENANT, DEFAULT_OPTS);

		const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
		expect(bulkArgs).toHaveLength(5);
		for (const [i, [_, expectedId]] of Object.entries(codeToExpectedId).entries()) {
			expect(bulkArgs[i].categoryId).toBe(asCategoryId(expectedId));
		}
	});

	it('空の入力 -> 何もインポートされない', async () => {
		const result = await importActivities([], TENANT, DEFAULT_OPTS);

		expect(result.imported).toBe(0);
		expect(result.skipped).toBe(0);
		expect(result.errors).toEqual([]);
		expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
	});

	// ──────────────────────────────────────────────────────────
	// #4692: 取込先未指定は silent fallback せず fail-fast する
	// ──────────────────────────────────────────────────────────

	it('childIds が空配列 -> ActivityImportTargetRequiredError で fail-fast (最初の子に silent bind しない)', async () => {
		const items = [makeItem({ name: 'A', categoryCode: 'undou' })];

		await expect(importActivities(items, TENANT, { childIds: [] })).rejects.toThrow(
			ActivityImportTargetRequiredError,
		);
		// 旧実装は findAllChildren()[0] に bind して書き込んでいた。書き込みは一切起きない。
		expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
		expect(mockFindAllChildren).not.toHaveBeenCalled();
	});

	// ──────────────────────────────────────────────────────────
	// #2362 PR-3 (ADR-0055): per-child instance 配信 — childIds 明示
	// ──────────────────────────────────────────────────────────

	describe('#2362 PR-3 per-child instance 配信 (options.childIds)', () => {
		it('childIds=[101] -> 1 child に対し bulk insert 1 回 / 件数は activities 数', async () => {
			const items = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
			];

			const result = await importActivities(items, TENANT, { childIds: [asChildId(101)] });

			expect(result.imported).toBe(2);
			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(1);
			const [bulkArgs, tenantArg] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(tenantArg).toBe(TENANT);
			expect(bulkArgs).toHaveLength(2);
			expect(bulkArgs[0]).toMatchObject({
				childId: asChildId(101),
				name: 'A',
				categoryId: asCategoryId(1),
			});
			expect(bulkArgs[1]).toMatchObject({
				childId: asChildId(101),
				name: 'B',
				categoryId: asCategoryId(2),
			});
			// fallback が使われていないことを確認 (childIds 明示時は findAllChildren 不呼出)
			expect(mockFindAllChildren).not.toHaveBeenCalled();
		});

		it('childIds=[101, 202, 303] -> 3 child それぞれに bulk insert', async () => {
			const items = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
			];

			await importActivities(items, TENANT, {
				childIds: [asChildId(101), asChildId(202), asChildId(303)],
			});

			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(3);
			const calledChildIds = mockInsertActivitiesBulk.mock.calls
				.map((c) => (c[0] as { childId: number }[])[0]?.childId)
				.sort((a, b) => (a ?? 0) - (b ?? 0));
			expect(calledChildIds).toEqual(['101', '202', '303']);
		});

		it('1 child の bulk insert が失敗しても他 child で persist 成功すれば imported=1 (partial success)', async () => {
			// #2824: child=101 は失敗するが、202/303 で 'A' が persist 成功する。
			//   imported は「いずれかの child に persist できた activity 数」= 1 が honest。
			//   返り値は実 row (name 込み) を返すことで imported を実 persist から算出させる。
			mockInsertActivitiesBulk
				.mockRejectedValueOnce(new Error('child=101 disk full'))
				.mockResolvedValueOnce([{ id: '99', name: 'A' }])
				.mockResolvedValueOnce([{ id: '100', name: 'A' }]);

			const items = [makeItem({ name: 'A', categoryCode: 'undou' })];

			const result = await importActivities(items, TENANT, {
				childIds: [asChildId(101), asChildId(202), asChildId(303)],
			});

			// 202/303 で persist 成功したので imported=1 (どこにも持続していない fiction でない)
			expect(result.imported).toBe(1);
			// errors: child=101 の失敗のみ ('A' は他 child で persist 成功 → 保存失敗 error なし)
			expect(result.errors.some((e) => e.includes('child=101'))).toBe(true);
			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(3);
		});

		it('duplicate でスキップされた activity は per-child 配信からも除外', async () => {
			// #2558: child 101 に既に「既存」がある -> その child では skip、「新規」のみ配信
			mockFindActivitiesByChild.mockImplementation(async (cid: ChildId) =>
				cid === asChildId(101) ? [{ name: '既存' }] : [],
			);

			const items = [
				makeItem({ name: '既存', categoryCode: 'undou' }),
				makeItem({ name: '新規', categoryCode: 'benkyou' }),
			];

			const result = await importActivities(items, TENANT, { childIds: [asChildId(101)] });

			expect(result.imported).toBe(1);
			expect(result.skipped).toBe(1);
			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(1);
			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs).toHaveLength(1);
			expect(bulkArgs[0]).toMatchObject({ childId: asChildId(101), name: '新規' });
		});

		it('per-child input の priority / sourcePresetId は正しく伝播', async () => {
			const items = [makeItem({ name: 'はみがき', categoryCode: 'seikatsu', mustDefault: true })];

			await importActivities(items, TENANT, {
				childIds: [asChildId(101)],
				presetId: 'kinder-starter',
				applyMustDefault: true,
			});

			const [bulkArgs] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(bulkArgs[0]).toMatchObject({
				childId: asChildId(101),
				name: 'はみがき',
				priority: 'must',
				sourcePresetId: 'kinder-starter',
			});
		});
	});

	// ──────────────────────────────────────────────────────────
	// #2558 回帰: child 単位 dedup (顧客クレーム「2 人目に追加しても無反応」)
	// ──────────────────────────────────────────────────────────
	describe('#2558 per-child dedup 回帰 (tenant 全体 dedup 退行の捕捉)', () => {
		it('child1 に取込済の同一パックを child2 に取込 -> child2 に N 件 instance が作られる (imported=N, 0 でない)', async () => {
			// 顧客クレームの再現: 1 人目 (101) に kinder-starter を取込済。
			// 同じパックを 2 人目 (202) に取込もうとすると、旧 tenant 全体 dedup では
			// 101 に存在する名前で全 skip → imported:0 → UI 上「無反応」になっていた。
			// per-child dedup では 202 にはまだ無いので全件 instance 化されるべき。
			const packItems = [
				makeItem({ name: 'からだをうごかした', categoryCode: 'undou' }),
				makeItem({ name: 'えほんをよんだ', categoryCode: 'benkyou' }),
				makeItem({ name: 'おてつだいした', categoryCode: 'seikatsu' }),
			];

			// 101 は全件取込済、202 は未取込
			mockFindActivitiesByChild.mockImplementation(async (cid: ChildId) =>
				cid === asChildId(101) ? packItems.map((p) => ({ name: p.name })) : [],
			);

			const result = await importActivities(packItems, TENANT, {
				childIds: [asChildId(202)],
				presetId: 'kinder-starter',
			});

			// 202 には 3 件すべて新規 instance が作られる (退行なら imported=0)
			expect(result.imported).toBe(3);
			expect(result.skipped).toBe(0);
			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(1);
			const [bulkArgs, tenantArg] = mockInsertActivitiesBulk.mock.calls[0] ?? [];
			expect(tenantArg).toBe(TENANT);
			expect(bulkArgs).toHaveLength(3);
			for (const arg of bulkArgs) {
				expect(arg.childId).toBe('202');
			}
			expect(bulkArgs.map((a: { name: string }) => a.name)).toEqual([
				'からだをうごかした',
				'えほんをよんだ',
				'おてつだいした',
			]);
		});

		it('複数 child のうち一部だけ取込済 -> 取込済 child は skip、未取込 child のみ instance 化', async () => {
			const packItems = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
			];

			// 101 は A のみ取込済、202 は未取込
			mockFindActivitiesByChild.mockImplementation(async (cid: ChildId) =>
				cid === asChildId(101) ? [{ name: 'A' }] : [],
			);

			const result = await importActivities(packItems, TENANT, {
				childIds: [asChildId(101), asChildId(202)],
			});

			// A は 202 に作られ、B は 101/202 両方に作られる -> どちらも「いずれかの child に新規」
			// なので imported=2、skip 0 (全 child で既存だった activity は無い)
			expect(result.imported).toBe(2);
			expect(result.skipped).toBe(0);

			// 101 への配信は B のみ (1 件)、202 への配信は A,B (2 件)
			const callsByChild = new Map<ChildId, string[]>();
			for (const call of mockInsertActivitiesBulk.mock.calls) {
				const inputs = call[0] as Array<{ childId: ChildId; name: string }>;
				if (inputs.length === 0) continue;
				const cid = inputs[0]?.childId as ChildId;
				callsByChild.set(
					cid,
					inputs.map((i) => i.name),
				);
			}
			expect(callsByChild.get(asChildId(101))).toEqual(['B']);
			expect(callsByChild.get(asChildId(202))?.sort()).toEqual(['A', 'B']);
		});

		it('全 target child で既存 -> 全 skip (imported=0)。これは正当な skip であり退行ではない', async () => {
			const packItems = [makeItem({ name: 'X', categoryCode: 'undou' })];
			// 唯一の target 101 に X が既存
			mockFindActivitiesByChild.mockImplementation(async (cid: ChildId) =>
				cid === asChildId(101) ? [{ name: 'X' }] : [],
			);

			const result = await importActivities(packItems, TENANT, { childIds: [asChildId(101)] });

			expect(result.imported).toBe(0);
			expect(result.skipped).toBe(1);
			// 配信入力が 0 件なので bulk insert は呼ばれない
			expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
		});
	});

	// ──────────────────────────────────────────────────────────
	// #2824 取込永続 honesty: imported は実 persist 数のみを反映する
	// (本番 cognito Lambda + DATA_SOURCE=dynamodb で write が永続しない CRITICAL の根治)
	// ──────────────────────────────────────────────────────────
	describe('#2824 取込永続 honesty (imported が偽らない)', () => {
		it('write が全失敗 (DynamoDB stub 相当) -> imported=0 + 保存失敗 error。35 件偽装を防ぐ', async () => {
			// 顧客レビューで観察された CRITICAL の再現: 35 件取込しようとしたが本番
			// DynamoDB repo が throw (旧 stub) → 0 件しか persist しないのに UI が
			// 「35 件登録しました」と偽った。imported は実 persist 数でなければならない。
			mockInsertActivitiesBulk.mockRejectedValue(new Error('not implemented (dynamodb stub)'));

			const items = Array.from({ length: 35 }, (_, i) =>
				makeItem({ name: `活動${i}`, categoryCode: 'undou' }),
			);

			const result = await importActivities(items, TENANT, { childIds: [asChildId(101)] });

			// 1 件も persist できていない -> imported=0 が honest
			expect(result.imported).toBe(0);
			expect(
				result.errors.some((e) => e.includes('35 件') && e.includes('保存できませんでした')),
			).toBe(true);
		});

		it('一部のみ persist 成功 -> imported は persist できた数だけ', async () => {
			// 3 件計画したが、insertActivitiesBulk は 2 件しか返さない (1 件 silent drop)。
			mockInsertActivitiesBulk.mockResolvedValueOnce([
				{ id: '1', name: 'A' },
				{ id: '2', name: 'B' },
			]);

			const items = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
				makeItem({ name: 'C', categoryCode: 'seikatsu' }),
			];

			const result = await importActivities(items, TENANT, { childIds: [asChildId(101)] });

			// A/B は persist 成功、C は未 persist -> imported=2、C は保存失敗として可視化
			expect(result.imported).toBe(2);
			expect(
				result.errors.some((e) => e.includes('1 件') && e.includes('保存できませんでした')),
			).toBe(true);
		});

		it('write が全成功 -> imported は計画件数と一致 (正常系で error を出さない)', async () => {
			const items = [
				makeItem({ name: 'A', categoryCode: 'undou' }),
				makeItem({ name: 'B', categoryCode: 'benkyou' }),
			];

			const result = await importActivities(items, TENANT, { childIds: [asChildId(101)] });

			expect(result.imported).toBe(2);
			expect(result.errors).toEqual([]);
		});
	});
});
