// tests/unit/services/import-service.test.ts
// データインポートサービスのユニットテスト

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asActivityId, asCategoryId, asChildId } from '#lib/domain/ids.ts';

// ---------- Top-level mocks ----------

const mockFindActivities = vi.fn();
const mockFindActivityLogs = vi.fn();
const mockInsertActivity = vi.fn();
const mockInsertActivityLog = vi.fn();
const mockInsertPointLedger = vi.fn();
const mockInsertChild = vi.fn();
const mockUpsertStatus = vi.fn();
const mockInsertStatusHistory = vi.fn();
const mockFindAllAchievements = vi.fn();
const mockInsertChildAchievement = vi.fn();
const mockUpsertStreak = vi.fn();
const mockInsertTemplate = vi.fn();
const mockInsertTemplateItem = vi.fn();
const mockFindTemplatesByChild = vi.fn();
// #2362 PR-5: family master 化に伴い import 時 assignment 自動付与が必要
const mockAssignTemplateToChildren = vi.fn();
// #3078: checklistLogs export/import 往復
const mockFindLogsByChild = vi.fn();
const mockUpsertLog = vi.fn();
const mockFindSpecialRewards = vi.fn();
const mockInsertSpecialReward = vi.fn();
// #3077: 静的ファイル復元
const mockSaveFile = vi.fn();
const mockUpdateChildAvatarUrl = vi.fn();

// #4693 (QM #4784 → PO 回答 2026-09-03 #2): quota 判定は activity-quota-import-enforcement.test.ts /
// activity-quota-restore-archive-4693.test.ts で単体検証する。ここでは復元 / 取込の配線だけを
// 見るため、gate は「何も archived にしない」stub にする。
const mockArchiveActivityQuotaOverflow = vi.fn(async () => ({
	total: 0,
	activated: 0,
	archived: 0,
	reason: null,
	message: '',
	upgradeUrl: null,
}));
vi.mock('#lib/server/services/activity-quota.ts', () => ({
	archiveActivityQuotaOverflow: mockArchiveActivityQuotaOverflow,
}));

vi.mock('#lib/server/db/activity-repo.ts', () => ({
	findActivities: (...args: unknown[]) => mockFindActivities(...args),
	findActivityLogs: (...args: unknown[]) => mockFindActivityLogs(...args),
	insertActivity: (...args: unknown[]) => mockInsertActivity(...args),
	insertActivityLog: (...args: unknown[]) => mockInsertActivityLog(...args),
	insertPointLedger: (...args: unknown[]) => mockInsertPointLedger(...args),
}));

// #3327 P3: import が per-child 活動を getRepos().childActivity.insertActivity 経由で復元するため
// factory の childActivity facade を mock する (insertActivity / findActivitiesByChild)。
const mockChildActivityInsert = vi.fn();
const mockChildActivityFindByChild = vi.fn();
// #3329: childVoices DB 行復元は getRepos().voice.insertForRestore 経由。
const mockVoiceInsertForRestore = vi.fn();
vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		childActivity: {
			insertActivity: (...args: unknown[]) => mockChildActivityInsert(...args),
			findActivitiesByChild: (...args: unknown[]) => mockChildActivityFindByChild(...args),
		},
		voice: {
			insertForRestore: (...args: unknown[]) => mockVoiceInsertForRestore(...args),
		},
	}),
}));

vi.mock('#lib/server/db/child-repo.ts', () => ({
	insertChild: (...args: unknown[]) => mockInsertChild(...args),
}));

// #3382: 各種設定 (settings) の書き戻しは setSetting 経由。値バリデーションで skip される値は
// setSetting が呼ばれないことを検証するため spy 化する。
const mockSetSetting = vi.fn();
vi.mock('#lib/server/db/settings-repo.ts', () => ({
	setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

vi.mock('#lib/server/db/status-repo.ts', () => ({
	upsertStatus: (...args: unknown[]) => mockUpsertStatus(...args),
	insertStatusHistory: (...args: unknown[]) => mockInsertStatusHistory(...args),
}));

vi.mock('#lib/server/db/achievement-repo', () => ({
	findAllAchievements: (...args: unknown[]) => mockFindAllAchievements(...args),
	insertChildAchievement: (...args: unknown[]) => mockInsertChildAchievement(...args),
}));

vi.mock('#lib/server/db/login-bonus-repo.ts', () => ({
	upsertStreak: (...args: unknown[]) => mockUpsertStreak(...args),
}));

vi.mock('#lib/server/db/checklist-repo.ts', () => ({
	insertTemplate: (...args: unknown[]) => mockInsertTemplate(...args),
	insertTemplateItem: (...args: unknown[]) => mockInsertTemplateItem(...args),
	findTemplatesByChild: (...args: unknown[]) => mockFindTemplatesByChild(...args),
	// #2362 PR-5 (ADR-0055): family master 化に伴い import 時 assignment 自動付与が必要
	assignTemplateToChildren: (...args: unknown[]) => mockAssignTemplateToChildren(...args),
	// #3078: checklistLogs export/import 往復
	findLogsByChild: (...args: unknown[]) => mockFindLogsByChild(...args),
	upsertLog: (...args: unknown[]) => mockUpsertLog(...args),
}));

vi.mock('#lib/server/db/special-reward-repo.ts', () => ({
	findSpecialRewards: (...args: unknown[]) => mockFindSpecialRewards(...args),
	insertSpecialReward: (...args: unknown[]) => mockInsertSpecialReward(...args),
}));

// #3077: 静的ファイル復元 (storage / image-repo)
// #3136: fileExists は「実際に saveFile された key」のみ true を返す (savedKeys 追跡) ことで、
// 復元済ファイルが実在する場合のみ avatarUrl を貼り替える remap の挙動を忠実に再現する。
const savedKeys = new Set<string>();
vi.mock('#lib/server/storage.ts', () => ({
	saveFile: (...args: unknown[]) => {
		savedKeys.add(String(args[0]));
		return mockSaveFile(...args);
	},
	fileExists: (key: string) => Promise.resolve(savedKeys.has(key)),
}));

vi.mock('#lib/server/db/image-repo.ts', () => ({
	updateChildAvatarUrl: (...args: unknown[]) => mockUpdateChildAvatarUrl(...args),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('#lib/domain/validation/activity.ts', async (importActual) => ({
	// #3463: sanitizeDailyLimit / sanitizeActivityNameField は実装をそのまま使う
	// (mock が CATEGORY_CODES のみだと import-service の sanitize 呼び出しが undefined→throw する)。
	...(await importActual<typeof import('#lib/domain/validation/activity.ts')>()),
	CATEGORY_CODES: ['undou', 'benkyou', 'seikatsu', 'kouryuu', 'souzou'],
}));

// ---------- Import after mocks ----------

import type { ExportData } from '../../../src/lib/domain/export-format';
import {
	importFamilyData,
	previewImport,
	validateExportData,
} from '../../../src/lib/server/services/import-service';

// ---------- Helpers ----------

const TENANT = 'test-tenant-001';

function makeExportData(overrides: Partial<ExportData> = {}): ExportData {
	return {
		format: 'ganbari-quest-backup',
		version: '1.1.0',
		exportedAt: new Date().toISOString(),
		checksum: 'test-checksum',
		master: {
			categories: [],
			activities: [],
			titles: [],
			achievements: [],
			avatarItems: [],
		},
		family: {
			children: [],
		},
		data: {
			childActivities: [],
			activityLogs: [],
			pointLedger: [],
			statuses: [],
			statusHistory: [],
			childAchievements: [],
			childTitles: [],
			loginStreaks: [],
			evaluations: [],
			specialRewards: [],
			checklistTemplates: [],
			checklistLogs: [],
			childAvatarItems: [],
			dailyMissions: [],
			rewardRedemptions: [],
			settings: [],
		},
		...overrides,
	} as ExportData;
}

function makeChild(exportId: string, nickname = 'テスト太郎') {
	return {
		exportId,
		nickname,
		age: 5,
		birthDate: '2021-01-15',
		theme: 'blue',
		uiMode: 'preschool',
		avatarUrl: null,
		activeTitle: null,
		createdAt: '2025-06-01T00:00:00Z',
	};
}

// ---------- Reset ----------

beforeEach(() => {
	vi.clearAllMocks();

	// Default: lookup mocks return empty arrays
	mockFindActivities.mockResolvedValue([]);
	// #3327: 活動ログ remap lookup は getRepos().childActivity.findActivitiesByChild 経由。
	mockChildActivityFindByChild.mockResolvedValue([]);
	mockFindActivityLogs.mockResolvedValue([]);
	mockFindAllAchievements.mockResolvedValue([]);
	mockUpsertStreak.mockResolvedValue(true);
	mockFindSpecialRewards.mockResolvedValue([]);
	mockFindTemplatesByChild.mockResolvedValue([]);
	mockFindLogsByChild.mockResolvedValue([]);
	mockSaveFile.mockResolvedValue(undefined);
	mockUpdateChildAvatarUrl.mockResolvedValue(undefined);
	savedKeys.clear(); // #3136: fileExists 追跡をテストごとにリセット
});

// ============================================================
// validateExportData
// ============================================================

describe('validateExportData', () => {
	it('null を渡すと invalid を返す', () => {
		const result = validateExportData(null);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('JSONオブジェクト');
		}
	});

	it('undefined を渡すと invalid を返す', () => {
		const result = validateExportData(undefined);
		expect(result.valid).toBe(false);
	});

	it('文字列を渡すと invalid を返す', () => {
		const result = validateExportData('not-an-object');
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('JSONオブジェクト');
		}
	});

	it('数値を渡すと invalid を返す', () => {
		const result = validateExportData(42);
		expect(result.valid).toBe(false);
	});

	it('空配列を渡すと format 不正エラーになる', () => {
		// Array is typeof 'object' and truthy, so passes first check
		const result = validateExportData([]);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('フォーマット');
		}
	});

	it('format が不正な場合は期待されるフォーマット名を含むエラーを返す', () => {
		const result = validateExportData({ format: 'wrong-format' });
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('ganbari-quest-backup');
		}
	});

	it('version が不正な場合は対応バージョンを含むエラーを返す', () => {
		const result = validateExportData({
			format: 'ganbari-quest-backup',
			version: '2.0.0',
		});
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('1.1.0');
			expect(result.error).toContain('1.0.0');
			expect(result.error).toContain('2.0.0');
		}
	});

	it('version 1.0.0 は受け入れられる', () => {
		const data = makeExportData({ version: '1.0.0' });
		// Need children to pass validation
		data.family.children = [makeChild('c1')];
		const result = validateExportData(data);
		expect(result.valid).toBe(true);
	});

	it('family が存在しない場合は invalid を返す', () => {
		const result = validateExportData({
			format: 'ganbari-quest-backup',
			version: '1.1.0',
		});
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('family');
		}
	});

	it('family.children が空配列の場合は invalid を返す', () => {
		const result = validateExportData({
			format: 'ganbari-quest-backup',
			version: '1.1.0',
			family: { children: [] },
		});
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('子供データ');
		}
	});

	it('data セクションが存在しない場合は invalid を返す', () => {
		const result = validateExportData({
			format: 'ganbari-quest-backup',
			version: '1.1.0',
			family: { children: [makeChild('c1')] },
		});
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.error).toContain('data セクション');
		}
	});

	it('完全な有効データを渡すと valid: true と data を返す', () => {
		const exportData = makeExportData();
		exportData.family.children = [makeChild('c1')];
		const result = validateExportData(exportData);
		expect(result.valid).toBe(true);
		if (result.valid) {
			expect(result.data).toEqual(exportData);
		}
	});
});

// ============================================================
// previewImport
// ============================================================

describe('previewImport', () => {
	it('各データセクションの件数を正しく返す', async () => {
		const data = makeExportData();
		data.family.children = [makeChild('c1'), makeChild('c2', 'テスト花子')];
		data.data.activityLogs = [
			{
				childRef: 'c1',
				activityName: 'テスト活動',
				activityCategory: 'undou',
				points: 10,
				streakDays: 1,
				streakBonus: 0,
				recordedDate: '2026-03-15',
				recordedAt: '2026-03-15T08:30:00Z',
				cancelled: false,
			},
		];
		data.data.pointLedger = [
			{
				childRef: 'c1',
				amount: 10,
				type: 'earn',
				description: 'テスト',
				createdAt: '2026-03-15T08:30:00Z',
			},
			{
				childRef: 'c1',
				amount: 5,
				type: 'earn',
				description: 'テスト2',
				createdAt: '2026-03-15T09:00:00Z',
			},
		];
		data.data.statuses = [
			{
				childRef: 'c1',
				categoryCode: 'undou',
				totalXp: 100,
				level: 5,
				peakXp: 100,
				updatedAt: '2026-03-15T08:30:00Z',
			},
		];
		data.data.childAchievements = [
			{
				childRef: 'c1',
				achievementCode: 'first_step',
				milestoneValue: null,
				unlockedAt: '2026-03-10T00:00:00Z',
			},
		];
		data.data.childTitles = [
			{
				childRef: 'c1',
				titleCode: 'undou_master',
				unlockedAt: '2026-03-12T00:00:00Z',
			},
		];
		// #3330: 旧 backup (≤1.7.0) の per-date 行。previewImport 内の migrate seam が
		// counter 1 行に fold するため、preview 件数は fold 後の counter 数になる。
		(data.data as unknown as Record<string, unknown>).loginBonuses = [
			{
				childRef: 'c1',
				loginDate: '2026-03-15',
				rank: 'gold',
				basePoints: 5,
				multiplier: 1.5,
				totalPoints: 8,
				consecutiveDays: 3,
				createdAt: '2026-03-15T00:00:00Z',
			},
			{
				childRef: 'c1',
				loginDate: '2026-03-16',
				rank: 'silver',
				basePoints: 3,
				multiplier: 1.0,
				totalPoints: 3,
				consecutiveDays: 4,
				createdAt: '2026-03-16T00:00:00Z',
			},
		];
		data.data.checklistTemplates = [
			{
				childRef: 'c1',
				name: 'あさのしたく',
				icon: '🌅',
				pointsPerItem: 2,
				completionBonus: 5,
				isActive: true,
				items: [],
			},
		];
		data.data.specialRewards = [
			{
				childRef: 'c1',
				title: 'おこづかい',
				description: null,
				points: 100,
				icon: null,
				category: 'money',
				grantedAt: '2026-03-15T00:00:00Z',
			},
			{
				childRef: 'c2',
				title: 'おもちゃ',
				description: null,
				points: 50,
				icon: null,
				category: 'toy',
				grantedAt: '2026-03-15T00:00:00Z',
			},
		];

		const preview = await previewImport(data, TENANT);

		expect(preview.children).toBe(2);
		expect(preview.activityLogs).toBe(1);
		expect(preview.pointLedger).toBe(2);
		expect(preview.statuses).toBe(1);
		expect(preview.achievements).toBe(1);
		expect(preview.loginBonuses).toBe(1); // 2 連続日 → counter 1 行に fold (#3330)
		expect(preview.checklistTemplates).toBe(1);
		expect(preview.specialRewards).toBe(2);
		expect(preview.duplicates).toBeDefined();
	});

	it('空の配列の場合は全てゼロを返す', async () => {
		const data = makeExportData();
		const preview = await previewImport(data, TENANT);

		expect(preview.children).toBe(0);
		expect(preview.activityLogs).toBe(0);
		expect(preview.pointLedger).toBe(0);
		expect(preview.statuses).toBe(0);
		expect(preview.achievements).toBe(0);
		expect(preview.loginBonuses).toBe(0);
		expect(preview.checklistTemplates).toBe(0);
		expect(preview.specialRewards).toBe(0);
	});

	// #3521: preview も importFamilyData と同じ migration seam を通す。将来 breaking transform 時に
	// preview 件数と実取込件数が食い違わないよう、seam の存在を wiring test で機械的に固定する。
	it('移行経路が未定義の version は migrateExportData 経由で fail-loud する (#3521 preview 側 seam)', async () => {
		const data = makeExportData({ version: '99.0.0' });
		await expect(previewImport(data, TENANT)).rejects.toThrow('移行経路が未定義');
	});

	it('現行 version は migrate を通しても件数が保たれる (identity transform)', async () => {
		const data = makeExportData();
		data.family.children = [makeChild('c1'), makeChild('c2', 'テスト花子')];
		const preview = await previewImport(data, TENANT);
		expect(preview.children).toBe(2);
	});
});

// ============================================================
// importFamilyData
// ============================================================

describe('importFamilyData', () => {
	// #3521: importFamilyData も冒頭で migrateExportData を通す。移行経路未定義の version は
	// DB へ触れる前に fail-loud する (silent に旧 shape のまま取り込まない)。restoreFromSnapshot の
	// 最終防衛線がこの seam を通ることの根拠 (dynamo テストの migrate 失敗シナリオを現実に接地する)。
	it('移行経路が未定義の version は取込前に fail-loud する (#3521 import 側 seam)', async () => {
		const data = makeExportData({ version: '99.0.0' });
		data.family.children = [makeChild('c1')];
		await expect(importFamilyData(data, TENANT)).rejects.toThrow('移行経路が未定義');
	});

	describe('空データのインポート', () => {
		it('子供なし・ログなしの場合は全カウントがゼロになる', async () => {
			const data = makeExportData();
			const result = await importFamilyData(data, TENANT);

			expect(result.childrenImported).toBe(0);
			expect(result.activitiesCreated).toBe(0);
			expect(result.activityLogsImported).toBe(0);
			expect(result.activityLogsSkipped).toBe(0);
			expect(result.pointLedgerImported).toBe(0);
			expect(result.pointLedgerSkipped).toBe(0);
			expect(result.statusesImported).toBe(0);
			expect(result.achievementsImported).toBe(0);
			expect(result.errors).toContain('子供の作成が全て失敗しました');
		});
	});

	describe('子供の作成', () => {
		it('子供の作成に成功するとカウントが増える', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1'), makeChild('c2', 'テスト花子')];

			mockInsertChild.mockResolvedValueOnce({ id: '101' }).mockResolvedValueOnce({ id: '102' });

			const result = await importFamilyData(data, TENANT);

			expect(result.childrenImported).toBe(2);
			expect(result.errors).toHaveLength(0);
			expect(mockInsertChild).toHaveBeenCalledTimes(2);
			expect(mockInsertChild).toHaveBeenCalledWith(
				expect.objectContaining({ nickname: 'テスト太郎', age: 5 }),
				TENANT,
			);
		});

		it('子供の作成が全て失敗すると早期リターンする', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.activityLogs = [
				{
					childRef: 'c1',
					activityName: 'テスト',
					activityCategory: 'undou',
					points: 10,
					streakDays: 1,
					streakBonus: 0,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T08:30:00Z',
					cancelled: false,
				},
			];

			mockInsertChild.mockRejectedValue(new Error('DB error'));

			const result = await importFamilyData(data, TENANT);

			expect(result.childrenImported).toBe(0);
			expect(result.errors).toContain('子供「テスト太郎」の作成に失敗: Error: DB error');
			expect(result.errors).toContain('子供の作成が全て失敗しました');
			// Activity log import should not have been attempted
			expect(mockInsertActivityLog).not.toHaveBeenCalled();
		});

		it('一部の子供の作成に失敗してもインポートは続行される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1'), makeChild('c2', 'テスト花子')];

			mockInsertChild
				.mockRejectedValueOnce(new Error('duplicate'))
				.mockResolvedValueOnce({ id: '102' });

			const result = await importFamilyData(data, TENANT);

			expect(result.childrenImported).toBe(1);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('テスト太郎');
		});
	});

	describe('活動マスタのインポート', () => {
		const childActivityFixture = (childRef: string, name: string, categoryCode = 'undou') => ({
			childRef,
			name,
			categoryCode,
			icon: '🏃',
			basePoints: 10,
			triggerHint: null,
			isMainQuest: 0,
			priority: 'optional',
			sourcePresetId: null,
			isVisible: 1,
			sortOrder: 0,
		});

		it('per-child 活動が childRef で元の子へ作成される (#3327)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childActivities = [childActivityFixture('c1', '新しい活動')];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);
			mockChildActivityInsert.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.activitiesCreated).toBe(1);
			expect(mockChildActivityInsert).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					name: '新しい活動',
					categoryId: asCategoryId(1), // undou = 1
					icon: '🏃',
					basePoints: 10,
				}),
				TENANT,
			);
		});

		it('#4693: 復元の quota 判定は merge (HTTP) で掛かり、verbatim (cutover / seed) では掛からない', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childActivities = [childActivityFixture('c1', '新しい活動')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);
			mockChildActivityInsert.mockResolvedValue({ id: '1' });

			mockArchiveActivityQuotaOverflow.mockClear();
			await importFamilyData(data, TENANT);
			expect(mockArchiveActivityQuotaOverflow).toHaveBeenCalledTimes(1);

			// verbatim = 自環境への完全移行 (NUC cutover / staging seed)。プラン上限は掛けず、
			// activity-quota ($app 依存) も読み込まない (tsx の CLI が起動できなくなるため)
			mockArchiveActivityQuotaOverflow.mockClear();
			await importFamilyData(data, TENANT, undefined, { mode: 'verbatim' });
			expect(mockArchiveActivityQuotaOverflow).not.toHaveBeenCalled();

			// 明示指定は mode より優先
			mockArchiveActivityQuotaOverflow.mockClear();
			await importFamilyData(data, TENANT, undefined, { mode: 'verbatim', enforceQuota: true });
			expect(mockArchiveActivityQuotaOverflow).toHaveBeenCalledTimes(1);
		});

		it('同名活動でも per-child は別 instance として復元する (dedup しない、#3327)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1', 'ゆうき'), makeChild('c2', 'たくみ')];
			data.data.childActivities = [
				childActivityFixture('c1', '同じ活動'),
				childActivityFixture('c2', '同じ活動'),
			];

			mockInsertChild.mockResolvedValueOnce({ id: '101' }).mockResolvedValueOnce({ id: '102' });
			mockFindActivities.mockResolvedValue([]);
			mockChildActivityInsert.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			// 名前重複でも子ごとに復元する (旧 master flatten の name dedup を廃止)
			expect(result.activitiesCreated).toBe(2);
			expect(mockChildActivityInsert).toHaveBeenCalledTimes(2);
		});

		it('不明なカテゴリコードの場合は警告が追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childActivities = [
				childActivityFixture('c1', '不明カテゴリ活動', 'unknown_category'),
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);

			const result = await importFamilyData(data, TENANT);

			expect(result.activitiesCreated).toBe(0);
			expect(result.warnings).toEqual(
				expect.arrayContaining([expect.stringContaining('unknown_category')]),
			);
		});

		it('childRef が解決できない活動は警告でスキップされる (#3327)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childActivities = [childActivityFixture('c-unknown', '迷子活動')];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);

			const result = await importFamilyData(data, TENANT);

			expect(result.activitiesCreated).toBe(0);
			expect(result.warnings).toEqual(
				expect.arrayContaining([expect.stringContaining('c-unknown')]),
			);
		});

		it('活動の作成失敗時は警告が追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childActivities = [childActivityFixture('c1', '失敗する活動', 'benkyou')];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);
			mockChildActivityInsert.mockRejectedValue(new Error('constraint violation'));

			const result = await importFamilyData(data, TENANT);

			expect(result.activitiesCreated).toBe(0);
			expect(result.warnings).toEqual(
				expect.arrayContaining([expect.stringContaining('失敗する活動')]),
			);
		});
	});

	describe('活動ログのインポート', () => {
		it('マスタに存在する活動のログが正常にインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.activityLogs = [
				{
					childRef: 'c1',
					activityName: 'テスト活動',
					activityCategory: 'undou',
					points: 10,
					streakDays: 3,
					streakBonus: 2,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T08:30:00Z',
					cancelled: false,
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([{ name: 'テスト活動', id: '5' }]);
			mockChildActivityFindByChild.mockResolvedValue([{ name: 'テスト活動', id: '5' }]);
			mockInsertActivityLog.mockResolvedValue({});

			const result = await importFamilyData(data, TENANT);

			expect(result.activityLogsImported).toBe(1);
			expect(result.activityLogsSkipped).toBe(0);
			expect(mockInsertActivityLog).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					activityId: asActivityId(5),
					points: 10,
					streakDays: 3,
					streakBonus: 2,
				}),
				TENANT,
			);
		});

		it('マスタに存在しない活動名のログはスキップされ警告が追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.activityLogs = [
				{
					childRef: 'c1',
					activityName: '存在しない活動',
					activityCategory: 'undou',
					points: 10,
					streakDays: 1,
					streakBonus: 0,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T08:30:00Z',
					cancelled: false,
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);

			const result = await importFamilyData(data, TENANT);

			expect(result.activityLogsSkipped).toBe(1);
			expect(result.activityLogsImported).toBe(0);
			expect(result.warnings).toEqual(
				expect.arrayContaining([expect.stringContaining('存在しない活動')]),
			);
		});

		it('同じ不明活動名の警告は重複しない', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			const logEntry = {
				childRef: 'c1' as const,
				activityName: '消えた活動',
				activityCategory: 'undou',
				points: 5,
				streakDays: 1,
				streakBonus: 0,
				recordedDate: '2026-03-15',
				recordedAt: '2026-03-15T08:30:00Z',
				cancelled: false,
			};
			data.data.activityLogs = [logEntry, { ...logEntry, recordedDate: '2026-03-16' }];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([]);

			const result = await importFamilyData(data, TENANT);

			expect(result.activityLogsSkipped).toBe(2);
			const matchingWarnings = result.warnings.filter((w) => w.includes('消えた活動'));
			expect(matchingWarnings).toHaveLength(1);
		});

		it('childRef がマッピングに存在しないログはスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.activityLogs = [
				{
					childRef: 'nonexistent',
					activityName: 'テスト活動',
					activityCategory: 'undou',
					points: 10,
					streakDays: 1,
					streakBonus: 0,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T08:30:00Z',
					cancelled: false,
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindActivities.mockResolvedValue([{ name: 'テスト活動', id: '5' }]);
			mockChildActivityFindByChild.mockResolvedValue([{ name: 'テスト活動', id: '5' }]);

			const result = await importFamilyData(data, TENANT);

			expect(result.activityLogsImported).toBe(0);
			expect(mockInsertActivityLog).not.toHaveBeenCalled();
		});
	});

	describe('ポイント台帳のインポート', () => {
		it('正常にインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.pointLedger = [
				{
					childRef: 'c1',
					amount: 10,
					type: 'earn',
					description: 'テスト報酬',
					createdAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertPointLedger.mockResolvedValue({});

			const result = await importFamilyData(data, TENANT);

			expect(result.pointLedgerImported).toBe(1);
			expect(result.pointLedgerSkipped).toBe(0);
			expect(mockInsertPointLedger).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					amount: 10,
					type: 'earn',
					description: 'テスト報酬',
				}),
				TENANT,
			);
		});

		it('description が null の場合は空文字列に変換される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.pointLedger = [
				{
					childRef: 'c1',
					amount: 5,
					type: 'earn',
					description: null,
					createdAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertPointLedger.mockResolvedValue({});

			const result = await importFamilyData(data, TENANT);

			expect(result.pointLedgerImported).toBe(1);
			expect(mockInsertPointLedger).toHaveBeenCalledWith(
				expect.objectContaining({ description: '' }),
				TENANT,
			);
		});

		it('childRef が不明な場合はスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.pointLedger = [
				{
					childRef: 'unknown',
					amount: 10,
					type: 'earn',
					description: null,
					createdAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.pointLedgerSkipped).toBe(1);
			expect(result.pointLedgerImported).toBe(0);
		});

		it('挿入失敗時はスキップカウントが増える', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.pointLedger = [
				{
					childRef: 'c1',
					amount: 10,
					type: 'earn',
					description: 'テスト',
					createdAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertPointLedger.mockRejectedValue(new Error('duplicate'));

			const result = await importFamilyData(data, TENANT);

			expect(result.pointLedgerImported).toBe(0);
			expect(result.pointLedgerSkipped).toBe(1);
		});
	});

	describe('ステータスのインポート', () => {
		it('正常にインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.statuses = [
				{
					childRef: 'c1',
					categoryCode: 'undou',
					totalXp: 100,
					level: 5,
					peakXp: 120,
					updatedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockUpsertStatus.mockResolvedValue({});

			const result = await importFamilyData(data, TENANT);

			expect(result.statusesImported).toBe(1);
			expect(mockUpsertStatus).toHaveBeenCalledWith('101', '1', 100, 5, 120, TENANT);
		});

		it('不明なカテゴリコードのステータスはスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.statuses = [
				{
					childRef: 'c1',
					categoryCode: 'invalid',
					totalXp: 50,
					level: 2,
					peakXp: 50,
					updatedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.statusesImported).toBe(0);
			expect(mockUpsertStatus).not.toHaveBeenCalled();
		});

		it('upsertStatus の失敗時はエラーが追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.statuses = [
				{
					childRef: 'c1',
					categoryCode: 'benkyou',
					totalXp: 200,
					level: 10,
					peakXp: 200,
					updatedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockUpsertStatus.mockRejectedValue(new Error('DB failure'));

			const result = await importFamilyData(data, TENANT);

			expect(result.statusesImported).toBe(0);
			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('ステータスインポート失敗')]),
			);
		});
	});

	describe('実績のインポート（廃止 #322）', () => {
		it('実績システム廃止 — achievementsImported は常に 0', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childAchievements = [
				{
					childRef: 'c1',
					achievementCode: 'first_step',
					milestoneValue: null,
					unlockedAt: '2026-03-10T00:00:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.achievementsImported).toBe(0);
		});
	});

	describe('ログインボーナスのインポート (#3330 counter 縮約 + 旧 backup fold)', () => {
		it('旧 backup (per-date) は counter に fold されて upsert される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			// 旧 1.1.0 backup の per-date 行 (2026-03-14〜15 の 2 連続日)。migrate seam が
			// deriveStreakCounter で counter (lastLoginDate=03-15, currentStreak=2) に fold する。
			(data.data as unknown as Record<string, unknown>).loginBonuses = [
				{
					childRef: 'c1',
					loginDate: '2026-03-14',
					rank: 'silver',
					basePoints: 3,
					multiplier: 1.0,
					totalPoints: 3,
					consecutiveDays: 1,
					createdAt: '2026-03-14T00:00:00Z',
				},
				{
					childRef: 'c1',
					loginDate: '2026-03-15',
					rank: 'gold',
					basePoints: 5,
					multiplier: 1.5,
					totalPoints: 8,
					consecutiveDays: 2,
					createdAt: '2026-03-15T00:00:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockUpsertStreak.mockResolvedValue(true);

			const result = await importFamilyData(data, TENANT);

			expect(mockUpsertStreak).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					lastLoginDate: '2026-03-15',
					currentStreak: 2,
					updatedAt: '2026-03-15T00:00:00Z',
				}),
				TENANT,
			);
			expect(result.loginBonusesImported).toBe(1);
		});

		it('新 backup (loginStreaks) はそのまま upsert される', async () => {
			const data = makeExportData({ version: '1.8.0' });
			data.family.children = [makeChild('c1')];
			data.data.loginStreaks = [
				{
					childRef: 'c1',
					lastLoginDate: '2026-03-15',
					currentStreak: 7,
					updatedAt: '2026-03-15T07:00:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockUpsertStreak.mockResolvedValue(true);

			const result = await importFamilyData(data, TENANT);

			expect(mockUpsertStreak).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					lastLoginDate: '2026-03-15',
					currentStreak: 7,
				}),
				TENANT,
			);
			expect(result.loginBonusesImported).toBe(1);
		});

		it('既存 counter の方が新しい場合は skip 計上される', async () => {
			const data = makeExportData({ version: '1.8.0' });
			data.family.children = [makeChild('c1')];
			data.data.loginStreaks = [
				{
					childRef: 'c1',
					lastLoginDate: '2026-03-10',
					currentStreak: 2,
					updatedAt: '2026-03-10T07:00:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockUpsertStreak.mockResolvedValue(false); // repo が「既存の方が新しい」で skip

			const result = await importFamilyData(data, TENANT);

			expect(result.loginBonusesImported).toBe(0);
			expect(result.loginBonusesSkipped).toBe(1);
		});

		it('childRef が不明な場合はスキップされる', async () => {
			const data = makeExportData({ version: '1.8.0' });
			data.family.children = [makeChild('c1')];
			data.data.loginStreaks = [
				{
					childRef: 'unknown_child',
					lastLoginDate: '2026-03-15',
					currentStreak: 1,
					updatedAt: '2026-03-15T00:00:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			await importFamilyData(data, TENANT);

			expect(mockUpsertStreak).not.toHaveBeenCalled();
		});
	});

	describe('チェックリストテンプレートのインポート', () => {
		it('テンプレートとアイテムが正常にインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 2,
					completionBonus: 5,
					isActive: true,
					items: [
						{
							name: 'はみがき',
							icon: '🪥',
							frequency: 'daily',
							direction: 'morning',
							sortOrder: 1,
						},
						{
							name: 'きがえ',
							icon: '👕',
							frequency: 'daily',
							direction: 'morning',
							sortOrder: 2,
						},
					],
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockResolvedValue({ id: '50' });
			mockInsertTemplateItem.mockResolvedValue({});
			mockAssignTemplateToChildren.mockResolvedValue([]);

			await importFamilyData(data, TENANT);

			// #2362 PR-5 (ADR-0055): family master template に childId 列なし。
			//   配信先は assignTemplateToChildren 経由で row 1 件作成される。
			expect(mockInsertTemplate).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'あさのしたく',
					isActive: 1, // boolean -> number conversion
				}),
				TENANT,
			);
			expect(mockAssignTemplateToChildren).toHaveBeenCalledWith('50', ['101'], TENANT);
			expect(mockInsertTemplateItem).toHaveBeenCalledTimes(2);
			expect(mockInsertTemplateItem).toHaveBeenCalledWith(
				expect.objectContaining({
					templateId: '50',
					name: 'はみがき',
					sortOrder: 1,
				}),
				TENANT,
			);
		});

		it('isActive が false の場合は 0 に変換される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: '非アクティブリスト',
					icon: '📋',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: false,
					items: [],
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockResolvedValue({ id: '51' });

			await importFamilyData(data, TENANT);

			expect(mockInsertTemplate).toHaveBeenCalledWith(
				expect.objectContaining({ isActive: 0 }),
				TENANT,
			);
		});

		it('テンプレート作成失敗時はエラーが追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: '失敗リスト',
					icon: '📋',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockRejectedValue(new Error('constraint error'));

			const result = await importFamilyData(data, TENANT);

			expect(result.errors).toEqual(
				expect.arrayContaining([expect.stringContaining('失敗リスト')]),
			);
		});
	});

	describe('チェックリスト完了ログのインポート (#3078)', () => {
		function makeDataWithTemplateAndLog() {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 2,
					completionBonus: 5,
					isActive: true,
					items: [],
				},
			];
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: 'あさのしたく',
					checkedDate: '2026-03-15',
					itemsJson: '{"1":true}',
					completedAll: true,
					pointsAwarded: 7,
					createdAt: '2026-03-15T08:00:00Z',
				},
			];
			return data;
		}

		it('templateName が import 後の新 templateId に再マップされて復元される', async () => {
			const data = makeDataWithTemplateAndLog();
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockResolvedValue({ id: '50' });
			mockAssignTemplateToChildren.mockResolvedValue([]);
			mockUpsertLog.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.checklistLogsImported).toBe(1);
			expect(result.checklistLogsSkipped).toBe(0);
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					templateId: '50', // 新規作成された family master template の id に再マップ
					checkedDate: '2026-03-15',
					completedAll: 1, // boolean -> number
					pointsAwarded: 7,
				}),
				TENANT,
			);
		});

		it('既存ログと同一 (templateId, checkedDate) は重複としてスキップされる', async () => {
			const data = makeDataWithTemplateAndLog();
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockResolvedValue({ id: '50' });
			mockAssignTemplateToChildren.mockResolvedValue([]);
			// 既存ログ: templateId 50, 同 checkedDate
			mockFindLogsByChild.mockResolvedValue([{ templateId: '50', checkedDate: '2026-03-15' }]);

			const result = await importFamilyData(data, TENANT);

			expect(result.checklistLogsImported).toBe(0);
			expect(result.checklistLogsSkipped).toBe(1);
			expect(mockUpsertLog).not.toHaveBeenCalled();
		});

		it('template が解決できないログ (template 未取込) はスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: '存在しないテンプレート',
					checkedDate: '2026-03-15',
					itemsJson: '{}',
					completedAll: false,
					pointsAwarded: 0,
					createdAt: '2026-03-15T08:00:00Z',
				},
			];
			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.checklistLogsImported).toBe(0);
			expect(result.checklistLogsSkipped).toBe(1);
			expect(mockUpsertLog).not.toHaveBeenCalled();
		});
	});

	describe('チェックリスト log の round-trip キー (#3107 同名取り違え防止)', () => {
		it('templateExportId を優先して正しい template に再マップする (name でなく exportId 解決)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			// 別名 2 template。log は 2 番目 (exportId e2) を指す。
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					exportId: 'e1',
				},
				{
					childRef: 'c1',
					name: 'よるのしたく',
					icon: '🌙',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					exportId: 'e2',
				},
			];
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: 'よるのしたく',
					templateExportId: 'e2',
					checkedDate: '2026-03-15',
					itemsJson: '{}',
					completedAll: true,
					pointsAwarded: 1,
					createdAt: '2026-03-15T20:00:00Z',
				},
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			// 1 件目 → id 50、2 件目 → id 51
			mockInsertTemplate.mockResolvedValueOnce({ id: '50' }).mockResolvedValueOnce({ id: '51' });
			mockAssignTemplateToChildren.mockResolvedValue([]);
			mockUpsertLog.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.checklistLogsImported).toBe(1);
			// exportId e2 → 2 番目に作成した template (id 51) に attach (name 一致でなく exportId 解決)
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ childId: asChildId(101), templateId: '51' }),
				TENANT,
			);
		});

		it('同名 (name 衝突) 2 template を exportId で distinct に復元し log を取り違えない (#3107 実シナリオ)', async () => {
			// #3107 の根本シナリオ: name に UNIQUE 制約が無く、同一 export 内に同名 template が複数存在する。
			// 旧実装は name-dedup で 2 件目を skip し exportId を 1 件目に登録 → log が誤った template に attach。
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			// 同名 'あさのしたく' を 2 件。exportId は distinct (e1 / e2)。
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					exportId: 'e1',
				},
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					exportId: 'e2',
				},
			];
			// 2 つの log がそれぞれ別 template (e1 / e2) を指す。
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: 'あさのしたく',
					templateExportId: 'e1',
					checkedDate: '2026-03-15',
					itemsJson: '{}',
					completedAll: true,
					pointsAwarded: 1,
					createdAt: '2026-03-15T08:00:00Z',
				},
				{
					childRef: 'c1',
					templateName: 'あさのしたく',
					templateExportId: 'e2',
					checkedDate: '2026-03-16',
					itemsJson: '{}',
					completedAll: true,
					pointsAwarded: 1,
					createdAt: '2026-03-16T08:00:00Z',
				},
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			// 同名でも 2 件とも作成される → id 50 / 51 (collapse されない)
			mockInsertTemplate.mockResolvedValueOnce({ id: '50' }).mockResolvedValueOnce({ id: '51' });
			mockAssignTemplateToChildren.mockResolvedValue([]);
			mockUpsertLog.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			// 同名でも 2 template が distinct に作成される (name-collapse 解消)
			expect(mockInsertTemplate).toHaveBeenCalledTimes(2);
			expect(result.skipped.name).toBe(0);
			// 2 件の log がそれぞれ正しい distinct template に attach される
			expect(result.checklistLogsImported).toBe(2);
			expect(result.checklistLogsSkipped).toBe(0);
			// e1 の log → id 50、e2 の log → id 51 (取り違えなし)
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					templateId: '50',
					checkedDate: '2026-03-15',
				}),
				TENANT,
			);
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					templateId: '51',
					checkedDate: '2026-03-16',
				}),
				TENANT,
			);
		});

		it('exportId 付き backup を既存 tenant data に再取込しても同名 template を重複作成しない (冪等性)', async () => {
			// #3107 の冪等性: pre-existing tenant に同名 template が既にある場合、exportId 付きでも
			// name 一致で skip し重複作成しない (re-import で template が増殖しない)。
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					exportId: 'e1',
				},
			];
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: 'あさのしたく',
					templateExportId: 'e1',
					checkedDate: '2026-03-15',
					itemsJson: '{}',
					completedAll: true,
					pointsAwarded: 1,
					createdAt: '2026-03-15T08:00:00Z',
				},
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			// tenant に取込前から同名 template (id 70) が存在する
			mockFindTemplatesByChild.mockResolvedValue([
				{ id: '70', name: 'あさのしたく', sourcePresetId: null },
			]);
			mockUpsertLog.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			// pre-existing と同名 → 重複作成せず skip
			expect(mockInsertTemplate).not.toHaveBeenCalled();
			expect(result.skipped.name).toBe(1);
			// log は既存 template (id 70) に exportId 経由で解決される
			expect(result.checklistLogsImported).toBe(1);
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ childId: asChildId(101), templateId: '70' }),
				TENANT,
			);
		});

		it('templateExportId が無い旧 export は templateName で fallback する (後方互換)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.checklistTemplates = [
				{
					childRef: 'c1',
					name: 'あさのしたく',
					icon: '🌅',
					pointsPerItem: 1,
					completionBonus: 0,
					isActive: true,
					items: [],
					// exportId なし (旧 export 想定)
				},
			];
			data.data.checklistLogs = [
				{
					childRef: 'c1',
					templateName: 'あさのしたく',
					// templateExportId なし
					checkedDate: '2026-03-15',
					itemsJson: '{}',
					completedAll: true,
					pointsAwarded: 1,
					createdAt: '2026-03-15T08:00:00Z',
				},
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertTemplate.mockResolvedValue({ id: '60' });
			mockAssignTemplateToChildren.mockResolvedValue([]);
			mockUpsertLog.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.checklistLogsImported).toBe(1);
			expect(mockUpsertLog).toHaveBeenCalledWith(
				expect.objectContaining({ childId: asChildId(101), templateId: '60' }),
				TENANT,
			);
		});
	});

	describe('静的ファイル (アバター画像 / 音声) のインポート (#3077)', () => {
		function makeChildWithAvatar(exportId: string, sourceChildId: number, avatarUrl: string) {
			return {
				exportId,
				nickname: 'テスト太郎',
				age: 5,
				birthDate: '2021-01-15',
				theme: 'blue',
				uiMode: 'preschool',
				avatarUrl,
				activeTitle: null,
				createdAt: '2025-06-01T00:00:00Z',
				sourceChildId: asChildId(sourceChildId),
			};
		}

		it('ZIP 同梱の静的ファイルが新 childId 配下に復元され avatarUrl が貼り替わる', async () => {
			const data = makeExportData();
			// sourceChildId 7 (export 元) → import 後に新 id 101
			data.family.children = [
				makeChildWithAvatar('c1', 7, '/tenants/old-tenant/avatars/7/abc.png'),
			];
			mockInsertChild.mockResolvedValue({ id: '101' });

			const staticFiles: Record<string, Uint8Array> = {
				'avatars/7/abc.png': new Uint8Array([1, 2, 3]),
				'voices/7/hello.mp3': new Uint8Array([4, 5, 6]),
			};

			const result = await importFamilyData(data, TENANT, staticFiles);

			expect(result.staticFilesRestored).toBe(2);
			expect(result.staticFilesSkipped).toBe(0);
			// 新 childId 101 配下 + tenant prefix に保存
			expect(mockSaveFile).toHaveBeenCalledWith(
				`tenants/${TENANT}/avatars/101/abc.png`,
				expect.any(Buffer),
				'image/png',
			);
			expect(mockSaveFile).toHaveBeenCalledWith(
				`tenants/${TENANT}/voices/101/hello.mp3`,
				expect.any(Buffer),
				'audio/mpeg',
			);
			// avatarUrl が新 storage key (公開 URL) へ貼り替え
			expect(mockUpdateChildAvatarUrl).toHaveBeenCalledWith(
				asChildId(101),
				`/tenants/${TENANT}/avatars/101/abc.png`,
				TENANT,
			);
		});

		it('childId が解決できない孤立ファイルはスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChildWithAvatar('c1', 7, '/tenants/old/avatars/7/a.png')];
			mockInsertChild.mockResolvedValue({ id: '101' });

			const staticFiles: Record<string, Uint8Array> = {
				'avatars/7/a.png': new Uint8Array([1]),
				'avatars/999/orphan.png': new Uint8Array([2]), // 対応する child なし
			};

			const result = await importFamilyData(data, TENANT, staticFiles);

			expect(result.staticFilesRestored).toBe(1);
			expect(result.staticFilesSkipped).toBe(1);
		});

		it('zip-slip: `..` を含む悪意あるパスは保存せずスキップ扱いになる', async () => {
			const data = makeExportData();
			data.family.children = [makeChildWithAvatar('c1', 7, '/tenants/old/avatars/7/ok.png')];
			mockInsertChild.mockResolvedValue({ id: '101' });

			const staticFiles: Record<string, Uint8Array> = {
				'avatars/7/ok.png': new Uint8Array([1]), // 正常エントリ
				'avatars/101/../../../../etc/passwd': new Uint8Array([6, 6, 6]), // path-escape
				'avatars\\101\\..\\..\\evil.png': new Uint8Array([7]), // backslash escape (Windows)
			};

			const result = await importFamilyData(data, TENANT, staticFiles);

			// 正常 1 件のみ復元、悪意ある 2 件はスキップ
			expect(result.staticFilesRestored).toBe(1);
			expect(result.staticFilesSkipped).toBe(2);
			// static/ を逸脱する key で saveFile が呼ばれないこと
			for (const call of mockSaveFile.mock.calls) {
				expect(String(call[0])).not.toContain('..');
				expect(String(call[0])).not.toContain('etc/passwd');
			}
			// 復元された 1 件は正規の安全パス
			expect(mockSaveFile).toHaveBeenCalledTimes(1);
			expect(mockSaveFile).toHaveBeenCalledWith(
				`tenants/${TENANT}/avatars/101/ok.png`,
				expect.any(Buffer),
				'image/png',
			);
		});

		it('staticFiles 未指定 (JSON-only) では復元処理を行わない (後方互換)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.staticFilesRestored).toBe(0);
			expect(result.staticFilesSkipped).toBe(0);
			expect(mockSaveFile).not.toHaveBeenCalled();
			expect(mockUpdateChildAvatarUrl).not.toHaveBeenCalled();
		});

		it('#3136: avatar 実体が同梱されていない場合は avatarUrl を null 化する (dangling reference を作らない)', async () => {
			const data = makeExportData();
			data.family.children = [makeChildWithAvatar('c1', 7, '/tenants/old/avatars/7/keep.png')];
			mockInsertChild.mockResolvedValue({ id: '202' });

			// staticFiles に avatar 実体が無い (voices のみ)。旧実装は存在しない storage key へ
			// 貼り替えて dangling を生んでいたが、#3136 で「実在しなければ null 化」に是正。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/x.mp3': new Uint8Array([1]),
			});

			expect(result.staticFilesRestored).toBe(1); // voices/7/x.mp3
			// avatar 実ファイルが無いため null 化 (存在しない /tenants/.../avatars/202/keep.png を指さない)
			expect(mockUpdateChildAvatarUrl).toHaveBeenCalledWith('202', null, TENANT);
		});
	});

	describe('子のカスタム音声 (childVoices) のインポート (#3329 / CWE-22 path traversal 防御)', () => {
		const makeVoice = (childRef: string, voiceRelPath: string) => ({
			childRef,
			scene: 'praise' as const,
			label: 'よくできました',
			voiceRelPath,
			durationMs: 1200,
			isActive: 1,
			createdAt: '2026-03-15T08:30:00Z',
		});

		it('正常な voiceRelPath (voices/<id>/<uuid>.ext) は新 tenant+childId へ再構成され insert される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childVoices = [makeVoice('c1', 'voices/7/abcd-1234.mp3')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			// #3394 統一冪等契約: 永続化成功は non-null ({ id }) を返す (undefined/null は skip 計上される)
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// #3781: DB 行の本体ファイルが staticFiles に存在するときのみ復元される (dangling fail-closed)。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/abcd-1234.mp3': new Uint8Array([1, 2, 3]),
			});

			expect(result.childVoicesImported).toBe(1);
			expect(result.childVoicesSkipped).toBe(0);
			expect(mockVoiceInsertForRestore).toHaveBeenCalledTimes(1);
			const row = mockVoiceInsertForRestore.mock.calls[0]?.[0];
			expect(row.filePath).toBe(`tenants/${TENANT}/voices/101/abcd-1234.mp3`);
			expect(row.publicUrl).toBe(`/tenants/${TENANT}/voices/101/abcd-1234.mp3`);
		});

		it('細工された voiceRelPath (`..` 等のトラバーサル) は insert されず skip + warning になる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childVoices = [
				makeVoice('c1', 'voices/1/../../../../etc/secret'), // 親ディレクトリ脱出
				makeVoice('c1', 'voices/1/..\\..\\evil'), // バックスラッシュ脱出 (Windows)
				makeVoice('c1', 'voices/1//etc/passwd'), // rest 先頭スラッシュ = 絶対パス
				makeVoice('c1', 'voices/7/safe.mp3'), // 正常エントリ (1 件だけ通る)
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			// #3394 統一冪等契約: 永続化成功は non-null ({ id }) を返す (undefined/null は skip 計上される)
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// 正常エントリのみ本体を同梱。トラバーサル 3 件は path-safety で本体チェック前に落ちる。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/safe.mp3': new Uint8Array([1]),
			});

			// 正常 1 件のみ insert、トラバーサル 3 件は skip
			expect(result.childVoicesImported).toBe(1);
			expect(result.childVoicesSkipped).toBe(3);
			expect(mockVoiceInsertForRestore).toHaveBeenCalledTimes(1);
			// tenant 境界外を指す filePath / publicUrl は一切 insert されない
			for (const call of mockVoiceInsertForRestore.mock.calls) {
				const [row] = call;
				expect(String(row.filePath)).not.toContain('..');
				expect(String(row.filePath)).not.toContain('etc/secret');
				expect(String(row.filePath)).not.toContain('etc/passwd');
				expect(String(row.filePath)).not.toContain('\\');
				expect(String(row.filePath).startsWith(`tenants/${TENANT}/voices/`)).toBe(true);
			}
			expect(result.warnings.some((w) => w.includes('不正なパス'))).toBe(true);
		});

		it('#3490: voiceRelPath の rest に NUL/制御文字が含まれると insert されず skip + warning になる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			const NUL = String.fromCharCode(0);
			data.data.childVoices = [
				makeVoice('c1', `voices/7/evil${NUL}.mp3`), // rest に NUL (poison-null-byte)
				makeVoice('c1', 'voices/7/safe.mp3'), // 正常エントリ (1 件だけ通る)
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// 正常エントリのみ本体を同梱。NUL エントリは path-safety で本体チェック前に落ちる。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/safe.mp3': new Uint8Array([1]),
			});

			expect(result.childVoicesImported).toBe(1);
			expect(result.childVoicesSkipped).toBe(1);
			expect(mockVoiceInsertForRestore).toHaveBeenCalledTimes(1);
			// 制御文字混入パスは一切 insert されない
			for (const call of mockVoiceInsertForRestore.mock.calls) {
				const [row] = call;
				expect(String(row.filePath)).not.toContain(NUL);
			}
			expect(result.warnings.some((w) => w.includes('不正なパス'))).toBe(true);
		});

		it('#3781: 本体ファイルが取込データ (staticFiles) に無い DB 行は insert されず skip + warning (dangling fail-closed)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childVoices = [makeVoice('c1', 'voices/7/abcd-1234.mp3')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// staticFiles に本体が無い (別の voice のみ) → 参照先ファイル欠落 = dangling publicUrl になるため skip。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/other-file.mp3': new Uint8Array([9]),
			});

			expect(result.childVoicesImported).toBe(0);
			expect(result.childVoicesSkipped).toBe(1);
			// insert は一切呼ばれない (dangling 行を作らない)
			expect(mockVoiceInsertForRestore).not.toHaveBeenCalled();
			expect(result.warnings.some((w) => w.includes('取込データに含まれない'))).toBe(true);
		});

		it('#3781: JSON-only import (staticFiles 未指定) では全 childVoice が本体欠落で skip される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childVoices = [
				makeVoice('c1', 'voices/7/a.mp3'),
				makeVoice('c1', 'voices/7/b.mp3'),
			];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// staticFiles 未指定 = JSON-only → 全行が本体を持たず dangling。1 件も復元されない。
			const result = await importFamilyData(data, TENANT);

			expect(result.childVoicesImported).toBe(0);
			expect(result.childVoicesSkipped).toBe(2);
			expect(mockVoiceInsertForRestore).not.toHaveBeenCalled();
		});

		it('#3781: どの childVoice からも参照されない voices 本体は orphan warning で surface される (逆方向)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.childVoices = [makeVoice('c1', 'voices/7/referenced.mp3')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			mockVoiceInsertForRestore.mockResolvedValue({ id: '1' });

			// referenced.mp3 は DB 行と対 (正常復元)、orphan.mp3 は参照する DB 行が無い (未参照本体)。
			const result = await importFamilyData(data, TENANT, {
				'voices/7/referenced.mp3': new Uint8Array([1]),
				'voices/7/orphan.mp3': new Uint8Array([2]),
			});

			expect(result.childVoicesImported).toBe(1);
			expect(
				result.warnings.some((w) => w.includes('orphan.mp3') && w.includes('未参照ファイル')),
			).toBe(true);
		});
	});

	describe('各種設定 (settings) のインポート (#3382 値バリデーション)', () => {
		const makeSetting = (key: string, value: string) => ({ key, value });

		it('allowlist キーの正常値は setSetting で書き戻され settingsImported に計上される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			data.data.settings = [
				makeSetting('decay_intensity', 'normal'),
				makeSetting('point_rate', '2'),
				makeSetting('weekly_report_day', 'friday'),
			];
			mockSetSetting.mockResolvedValue(undefined);

			const result = await importFamilyData(data, TENANT);

			expect(result.settingsImported).toBe(3);
			expect(result.settingsSkipped).toBe(0);
			expect(mockSetSetting).toHaveBeenCalledTimes(3);
		});

		it('範囲外/型不正/未知 enum の値は書き戻されず skip + warning になる (fail-closed)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			data.data.settings = [
				makeSetting('decay_intensity', 'EXTREME'), // 未知 enum
				makeSetting('point_rate', 'not-a-number'), // 非数値
				makeSetting('point_unit_mode', 'bitcoin'), // 未知 enum
				makeSetting('decay_intensity', 'gentle'), // 正常 (1 件だけ通る)
			];
			mockSetSetting.mockResolvedValue(undefined);

			const result = await importFamilyData(data, TENANT);

			// 正常 1 件のみ setSetting、不正 3 件は skip
			expect(result.settingsImported).toBe(1);
			expect(result.settingsSkipped).toBe(3);
			expect(mockSetSetting).toHaveBeenCalledTimes(1);
			expect(mockSetSetting).toHaveBeenCalledWith('decay_intensity', 'gentle', TENANT);
			expect(result.warnings.some((w) => w.includes('値が不正'))).toBe(true);
		});

		it('#3859: tutorial_*_at の SQL datetime 表現 (スペース区切り) は drop されず書き戻される (positive)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			data.data.settings = [
				// SQLite CURRENT_TIMESTAMP 既定値の形 (#3851 と同 class の legacy 表現)
				makeSetting('tutorial_started_at', '2026-01-02 03:04:05'),
				// JS toISOString の形 (現行書込経路)
				makeSetting('tutorial_completed_at', '2026-01-02T03:04:05.000Z'),
			];
			mockSetSetting.mockResolvedValue(undefined);

			const result = await importFamilyData(data, TENANT);

			expect(result.settingsImported).toBe(2);
			expect(result.settingsSkipped).toBe(0);
			expect(mockSetSetting).toHaveBeenCalledWith(
				'tutorial_started_at',
				'2026-01-02 03:04:05',
				TENANT,
			);
		});

		it('#3859: tutorial_*_at の真破損日時は依然 skip される (negative、握り潰し過剰でない)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			data.data.settings = [
				makeSetting('tutorial_started_at', 'not-a-valid-date'),
				makeSetting('tutorial_completed_at', '2026-13-99 99:99:99'), // Date.parse 不能
			];
			mockSetSetting.mockResolvedValue(undefined);

			const result = await importFamilyData(data, TENANT);

			expect(result.settingsImported).toBe(0);
			expect(result.settingsSkipped).toBe(2);
			expect(mockSetSetting).not.toHaveBeenCalled();
			expect(result.warnings.some((w) => w.includes('値が不正'))).toBe(true);
		});

		it('秘匿/非 allowlist キーは値の妥当性以前に書き戻されない (多層防御)', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			mockInsertChild.mockResolvedValue({ id: '101' });
			data.data.settings = [
				makeSetting('pin_hash', '$2b$10$whatever'), // 秘匿キー (allowlist 外)
				makeSetting('session_token', 'abc'), // 秘匿キー (allowlist 外)
			];

			const result = await importFamilyData(data, TENANT);

			expect(result.settingsImported).toBe(0);
			expect(result.settingsSkipped).toBe(2);
			expect(mockSetSetting).not.toHaveBeenCalled();
			expect(result.warnings.some((w) => w.includes('backup 対象外'))).toBe(true);
		});
	});

	describe('特別報酬 (ごほうび) のインポート (#1253)', () => {
		const baseReward = {
			childRef: 'c1' as const,
			description: null,
			icon: null,
			category: 'money',
			grantedAt: '2026-03-15T00:00:00Z',
		};

		it('既存と重複しない場合は全件 insert される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.specialRewards = [
				{ ...baseReward, title: 'おこづかい', points: 100 },
				{ ...baseReward, title: 'おもちゃ', points: 50 },
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindSpecialRewards.mockResolvedValue([]);
			mockInsertSpecialReward.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(2);
			expect(result.specialRewardsSkipped).toBe(0);
			expect(mockInsertSpecialReward).toHaveBeenCalledTimes(2);
			expect(mockInsertSpecialReward).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					title: 'おこづかい',
					points: 100,
					category: 'money',
				}),
				TENANT,
			);
		});

		it('全件同名で既存と重複する場合は全件 skip される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.specialRewards = [
				{ ...baseReward, title: 'おこづかい', points: 100 },
				{ ...baseReward, title: 'おもちゃ', points: 50 },
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindSpecialRewards.mockResolvedValue([
				{ id: '10', title: 'おこづかい' },
				{ id: '11', title: 'おもちゃ' },
			]);

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(0);
			expect(result.specialRewardsSkipped).toBe(2);
			expect(mockInsertSpecialReward).not.toHaveBeenCalled();
			expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining('2 件')]));
		});

		it('一部重複の場合は部分 skip + 件数レポートが正しい', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.specialRewards = [
				{ ...baseReward, title: 'おこづかい', points: 100 },
				{ ...baseReward, title: '新作ゲーム', points: 200 },
				{ ...baseReward, title: 'おもちゃ', points: 50 },
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindSpecialRewards.mockResolvedValue([{ id: '10', title: 'おこづかい' }]);
			mockInsertSpecialReward.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(2);
			expect(result.specialRewardsSkipped).toBe(1);
			expect(mockInsertSpecialReward).toHaveBeenCalledTimes(2);
			const calledTitles = mockInsertSpecialReward.mock.calls.map((c) => c[0].title);
			expect(calledTitles).toEqual(expect.arrayContaining(['新作ゲーム', 'おもちゃ']));
			expect(calledTitles).not.toContain('おこづかい');
		});

		it('childRef が不明な場合は skip され insert されない', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.specialRewards = [
				{ ...baseReward, childRef: 'unknown', title: 'ghost', points: 10 },
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(0);
			expect(result.specialRewardsSkipped).toBe(0);
			expect(mockInsertSpecialReward).not.toHaveBeenCalled();
			expect(mockFindSpecialRewards).not.toHaveBeenCalled();
		});

		it('複数子供に対して existing titles が独立してキャッシュされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1', 'たろう'), makeChild('c2', 'はなこ')];
			data.data.specialRewards = [
				{ ...baseReward, childRef: 'c1', title: 'おこづかい', points: 100 },
				{ ...baseReward, childRef: 'c2', title: 'おこづかい', points: 200 },
			];

			mockInsertChild.mockResolvedValueOnce({ id: '101' }).mockResolvedValueOnce({ id: '102' });
			// c1 has existing 'おこづかい', c2 has none
			mockFindSpecialRewards
				.mockResolvedValueOnce([{ id: '5', title: 'おこづかい' }]) // childId 101
				.mockResolvedValueOnce([]); // childId 102
			mockInsertSpecialReward.mockResolvedValue({ id: '1' });

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(1);
			expect(result.specialRewardsSkipped).toBe(1);
			expect(mockInsertSpecialReward).toHaveBeenCalledTimes(1);
			expect(mockInsertSpecialReward).toHaveBeenCalledWith(
				expect.objectContaining({ childId: asChildId(102), title: 'おこづかい' }),
				TENANT,
			);
		});

		it('insertSpecialReward の失敗時はエラーが追加される', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.specialRewards = [{ ...baseReward, title: '失敗', points: 100 }];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockFindSpecialRewards.mockResolvedValue([]);
			mockInsertSpecialReward.mockRejectedValue(new Error('DB error'));

			const result = await importFamilyData(data, TENANT);

			expect(result.specialRewardsImported).toBe(0);
			expect(result.errors).toEqual(expect.arrayContaining([expect.stringContaining('失敗')]));
		});
	});

	describe('ステータス履歴のインポート', () => {
		it('正常にインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.statusHistory = [
				{
					childRef: 'c1',
					categoryCode: 'seikatsu',
					value: 42.5,
					changeAmount: 0.5,
					changeType: 'activity',
					recordedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });
			mockInsertStatusHistory.mockResolvedValue({});

			await importFamilyData(data, TENANT);

			expect(mockInsertStatusHistory).toHaveBeenCalledWith(
				expect.objectContaining({
					childId: asChildId(101),
					categoryId: asCategoryId(3), // seikatsu = 3
					value: 42.5,
					changeAmount: 0.5,
					changeType: 'activity',
				}),
				TENANT,
			);
		});

		it('不明なカテゴリコードのステータス履歴はスキップされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1')];
			data.data.statusHistory = [
				{
					childRef: 'c1',
					categoryCode: 'invalid_code',
					value: 50,
					changeAmount: 1,
					changeType: 'activity',
					recordedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValue({ id: '101' });

			await importFamilyData(data, TENANT);

			expect(mockInsertStatusHistory).not.toHaveBeenCalled();
		});
	});

	describe('統合シナリオ: フルインポート', () => {
		it('複数の子供と各データが正しくインポートされる', async () => {
			const data = makeExportData();
			data.family.children = [makeChild('c1', 'たろう'), makeChild('c2', 'はなこ')];
			data.data.childActivities = [
				{
					childRef: 'c1',
					name: 'かけっこ',
					categoryCode: 'undou',
					icon: '🏃',
					basePoints: 5,
					triggerHint: null,
					isMainQuest: 0,
					priority: 'optional',
					sourcePresetId: null,
					isVisible: 1,
					sortOrder: 0,
				},
			];
			data.data.activityLogs = [
				{
					childRef: 'c1',
					activityName: 'かけっこ',
					activityCategory: 'undou',
					points: 5,
					streakDays: 1,
					streakBonus: 0,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T08:30:00Z',
					cancelled: false,
				},
				{
					childRef: 'c2',
					activityName: 'かけっこ',
					activityCategory: 'undou',
					points: 5,
					streakDays: 1,
					streakBonus: 0,
					recordedDate: '2026-03-15',
					recordedAt: '2026-03-15T09:00:00Z',
					cancelled: false,
				},
			];
			data.data.statuses = [
				{
					childRef: 'c1',
					categoryCode: 'undou',
					totalXp: 50,
					level: 3,
					peakXp: 50,
					updatedAt: '2026-03-15T08:30:00Z',
				},
			];

			mockInsertChild.mockResolvedValueOnce({ id: '201' }).mockResolvedValueOnce({ id: '202' });
			// #3327 P3: importChildActivitiesData は getRepos().childActivity.insertActivity 経由。
			// 活動ログ名解決は buildActivityLookupByChild の findActivitiesByChild が 'かけっこ' を返す (#3327)。
			mockChildActivityInsert.mockResolvedValue({ id: '99' });
			mockFindActivities.mockResolvedValue([{ name: 'かけっこ', id: '99' }]);
			mockChildActivityFindByChild.mockResolvedValue([{ name: 'かけっこ', id: '99' }]);
			mockInsertActivityLog.mockResolvedValue({});
			mockUpsertStatus.mockResolvedValue({});

			const result = await importFamilyData(data, TENANT);

			expect(result.childrenImported).toBe(2);
			expect(result.activitiesCreated).toBe(1);
			expect(result.activityLogsImported).toBe(2);
			expect(result.statusesImported).toBe(1);
			expect(result.errors).toHaveLength(0);
		});
	});
});
