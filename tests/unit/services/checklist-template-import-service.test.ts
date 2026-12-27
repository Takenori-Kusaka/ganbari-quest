import { asChildId } from '#lib/domain/ids.ts';
// tests/unit/services/checklist-template-import-service.test.ts
// #2137 (MP-2) checklist-template-import-service unit tests
//
// activity-import-service.test.ts と同じ pattern (top-level mock → late import → vi.clearAllMocks)。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistPayload, MarketplaceItem } from '../../../src/lib/domain/marketplace-item';

// ---------- Top-level mocks ----------

const mockGetMarketplaceItem = vi.fn();
const mockFindTemplatesByChild = vi.fn();
const mockFindTemplatesByTenant = vi.fn();
const mockCreateTemplate = vi.fn();
const mockAddTemplateItem = vi.fn();

vi.mock('#lib/data/marketplace/index.ts', () => ({
	getMarketplaceItem: (...args: unknown[]) => mockGetMarketplaceItem(...args),
}));

vi.mock('#lib/server/db/checklist-repo.ts', () => ({
	findTemplatesByChild: (...args: unknown[]) => mockFindTemplatesByChild(...args),
	// #2362 PR-5 (ADR-0055): family master 化に伴い tenant scope 重複判定で使用
	findTemplatesByTenant: (...args: unknown[]) => mockFindTemplatesByTenant(...args),
}));

vi.mock('#lib/server/services/checklist-service.ts', () => ({
	createTemplate: (...args: unknown[]) => mockCreateTemplate(...args),
	addTemplateItem: (...args: unknown[]) => mockAddTemplateItem(...args),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// ---------- Import after mocks ----------

import {
	importChecklistTemplate,
	importChecklistTemplateFromPayload,
	previewChecklistImport,
	previewChecklistImportFromPayload,
} from '../../../src/lib/server/services/checklist-template-import-service';

// ---------- Helpers ----------

const TENANT = 'test-tenant-001';
const CHILD_ID = asChildId(42);

function makePresetItem(overrides: Partial<MarketplaceItem> = {}): MarketplaceItem {
	const payload: ChecklistPayload = {
		timing: 'daily',
		items: [
			{ label: 'みずぎ', icon: '👙', order: 1 },
			{ label: 'プールバッグ', icon: '🎒', order: 2 },
			{ label: 'タオル', icon: '🏖️', order: 3 },
		],
	};
	return {
		type: 'checklist',
		itemId: 'event-pool',
		name: 'プールの もちもの',
		description: 'desc',
		icon: '🏊',
		targetAgeMin: 4,
		targetAgeMax: 12,
		tags: ['イベント'],
		personas: [],
		curator: 'official',
		payload,
		...overrides,
	} as MarketplaceItem;
}

// ---------- Reset ----------

beforeEach(() => {
	vi.clearAllMocks();
	mockFindTemplatesByTenant.mockResolvedValue([]);
	mockCreateTemplate.mockResolvedValue({ id: '100' });
	mockAddTemplateItem.mockResolvedValue({ id: '1' });
});

// ==========================================================
// previewChecklistImport
// ==========================================================

describe('previewChecklistImport', () => {
	it('preset が見つからない場合 null を返す', async () => {
		mockGetMarketplaceItem.mockReturnValue(null);

		const result = await previewChecklistImport('unknown', CHILD_ID, TENANT);

		expect(result).toBeNull();
	});

	it('既存テンプレートなし → alreadyImported=false / item 数集計', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockFindTemplatesByTenant.mockResolvedValue([]);

		const result = await previewChecklistImport('event-pool', CHILD_ID, TENANT);

		expect(result).not.toBeNull();
		expect(result?.presetId).toBe('event-pool');
		expect(result?.presetName).toBe('プールの もちもの');
		expect(result?.presetIcon).toBe('🏊');
		expect(result?.itemCount).toBe(3);
		expect(result?.alreadyImported).toBe(false);
		expect(result?.existingTemplateName).toBeUndefined();
	});

	it('同 sourcePresetId のテンプレートが既存 → alreadyImported=true', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockFindTemplatesByTenant.mockResolvedValue([
			{ id: '7', name: 'プールの もちもの', sourcePresetId: 'event-pool' },
			{ id: '8', name: '別のテンプレ', sourcePresetId: null },
		]);

		const result = await previewChecklistImport('event-pool', CHILD_ID, TENANT);

		expect(result?.alreadyImported).toBe(true);
		expect(result?.existingTemplateName).toBe('プールの もちもの');
	});

	it('他の preset 由来テンプレートが既存 → alreadyImported=false', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockFindTemplatesByTenant.mockResolvedValue([
			{ id: '7', name: '別 preset', sourcePresetId: 'event-school-start' },
		]);

		const result = await previewChecklistImport('event-pool', CHILD_ID, TENANT);

		expect(result?.alreadyImported).toBe(false);
	});

	it('findTemplatesByTenant に includeInactive=true が渡される (#2362 PR-5: tenant scope 判定)', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());

		await previewChecklistImport('event-pool', CHILD_ID, TENANT);

		// family master 化後は tenant scope で全 template を取得する
		expect(mockFindTemplatesByTenant).toHaveBeenCalledWith(TENANT, true);
	});
});

// ==========================================================
// importChecklistTemplate
// ==========================================================

describe('importChecklistTemplate', () => {
	it('preset が見つからない場合 throw', async () => {
		mockGetMarketplaceItem.mockReturnValue(null);

		await expect(importChecklistTemplate('unknown', CHILD_ID, TENANT)).rejects.toThrow(
			/見つかりません/,
		);
	});

	it('新規取込: template + items が全て作成される', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockFindTemplatesByTenant.mockResolvedValue([]);

		const result = await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(0);
		expect(result.importedItems).toBe(3);
		expect(result.errors).toEqual([]);
		expect(result.templateId).toBe('100');

		expect(mockCreateTemplate).toHaveBeenCalledTimes(1);
		// #2362 PR-5 (ADR-0055): family master 化に伴い childId → childIds 経由
		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({
				childIds: [CHILD_ID],
				name: 'プールの もちもの',
				icon: '🏊',
				timeSlot: 'anytime', // daily → anytime
				sourcePresetId: 'event-pool',
			}),
			TENANT,
		);
		expect(mockAddTemplateItem).toHaveBeenCalledTimes(3);
	});

	it('重複検出: 同 sourcePresetId が既存 → 何もせずスキップ', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockFindTemplatesByTenant.mockResolvedValue([
			{ id: '99', name: 'プールの もちもの', sourcePresetId: 'event-pool' },
		]);

		const result = await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(result.imported).toBe(0);
		expect(result.skipped).toBe(1);
		expect(result.importedItems).toBe(0);
		expect(mockCreateTemplate).not.toHaveBeenCalled();
		expect(mockAddTemplateItem).not.toHaveBeenCalled();
	});

	it('item の追加順は order 昇順', async () => {
		mockGetMarketplaceItem.mockReturnValue(
			makePresetItem({
				payload: {
					timing: 'daily',
					items: [
						{ label: '3つ目', icon: '🅒', order: 3 },
						{ label: '1つ目', icon: '🅐', order: 1 },
						{ label: '2つ目', icon: '🅑', order: 2 },
					],
				},
			} as Partial<MarketplaceItem>),
		);

		await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(mockAddTemplateItem).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ name: '1つ目', sortOrder: 1 }),
			TENANT,
		);
		expect(mockAddTemplateItem).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ name: '2つ目', sortOrder: 2 }),
			TENANT,
		);
		expect(mockAddTemplateItem).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({ name: '3つ目', sortOrder: 3 }),
			TENANT,
		);
	});

	it('addTemplateItem が一部失敗してもエラー記録のみで処理継続', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		mockAddTemplateItem
			.mockResolvedValueOnce({ id: '1' })
			.mockRejectedValueOnce(new Error('DB busy'))
			.mockResolvedValueOnce({ id: '3' });

		const result = await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(result.imported).toBe(1);
		expect(result.importedItems).toBe(2);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toContain('DB busy');
		// #2830 AC4: checklist は per-item try/catch のため failed = errors.length (1)。
		expect(result.failed).toBe(1);
	});

	it('#2830 負例: 全 item 成功 -> failed=0', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());
		const result = await importChecklistTemplate('event-pool', CHILD_ID, TENANT);
		expect(result.imported).toBe(1);
		expect(result.failed).toBe(0);
		expect(result.errors).toEqual([]);
	});

	it('timing=morning → timeSlot=morning にマップ', async () => {
		mockGetMarketplaceItem.mockReturnValue(
			makePresetItem({
				payload: {
					timing: 'morning',
					items: [{ label: 'はみがき', icon: '🪥', order: 1 }],
				},
			} as Partial<MarketplaceItem>),
		);

		await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({ timeSlot: 'morning' }),
			TENANT,
		);
	});

	it('timing=evening → timeSlot=evening にマップ', async () => {
		mockGetMarketplaceItem.mockReturnValue(
			makePresetItem({
				payload: {
					timing: 'evening',
					items: [{ label: 'パジャマ', icon: '🛌', order: 1 }],
				},
			} as Partial<MarketplaceItem>),
		);

		await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({ timeSlot: 'evening' }),
			TENANT,
		);
	});

	it('timing=weekend/weekly は anytime にマップ', async () => {
		mockGetMarketplaceItem.mockReturnValue(
			makePresetItem({
				payload: {
					timing: 'weekend',
					items: [{ label: 'お出かけセット', icon: '👜', order: 1 }],
				},
			} as Partial<MarketplaceItem>),
		);

		await importChecklistTemplate('event-pool', CHILD_ID, TENANT);

		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({ timeSlot: 'anytime' }),
			TENANT,
		);
	});

	it('options.timeSlot で上書きできる', async () => {
		mockGetMarketplaceItem.mockReturnValue(makePresetItem());

		await importChecklistTemplate('event-pool', CHILD_ID, TENANT, {
			timeSlot: 'morning',
		});

		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({ timeSlot: 'morning' }),
			TENANT,
		);
	});
});

// ==========================================================
// #3079: payload-driven 復元 (previewChecklistImportFromPayload / importChecklistTemplateFromPayload)
// ==========================================================

const RESTORE_PAYLOAD = {
	timing: 'morning' as const,
	items: [
		{ label: 'ハンカチ', icon: '🧻', order: 0 },
		{ label: 'ティッシュ', icon: '🤧', order: 1 },
	],
};

describe('previewChecklistImportFromPayload (#3079)', () => {
	it('同名テンプレートなし → alreadyImported=false / item 数集計', async () => {
		mockFindTemplatesByTenant.mockResolvedValue([]);

		const result = await previewChecklistImportFromPayload(RESTORE_PAYLOAD, 'もちもの', TENANT);

		expect(result.alreadyImported).toBe(false);
		expect(result.itemCount).toBe(2);
		expect(result.existingTemplateName).toBeUndefined();
	});

	it('同名テンプレートが既存 → alreadyImported=true (name scope 重複判定)', async () => {
		mockFindTemplatesByTenant.mockResolvedValue([
			{ id: '9', name: 'もちもの', sourcePresetId: null },
		]);

		const result = await previewChecklistImportFromPayload(RESTORE_PAYLOAD, 'もちもの', TENANT);

		expect(result.alreadyImported).toBe(true);
		expect(result.existingTemplateName).toBe('もちもの');
	});
});

describe('importChecklistTemplateFromPayload (#3079)', () => {
	it('新規復元 → template 作成 + items 投入 (sourcePresetId=null)', async () => {
		mockFindTemplatesByTenant.mockResolvedValue([]);

		const result = await importChecklistTemplateFromPayload(
			RESTORE_PAYLOAD,
			'もちもの',
			'📋',
			TENANT,
		);

		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(0);
		expect(result.importedItems).toBe(2);
		expect(result.failed).toBe(0);
		expect(mockCreateTemplate).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'もちもの', icon: '📋', sourcePresetId: null }),
			TENANT,
		);
		expect(mockAddTemplateItem).toHaveBeenCalledTimes(2);
	});

	it('同名テンプレート既存 → preset 全体スキップ (imported=0 / skipped=1)', async () => {
		mockFindTemplatesByTenant.mockResolvedValue([
			{ id: '9', name: 'もちもの', sourcePresetId: null },
		]);

		const result = await importChecklistTemplateFromPayload(
			RESTORE_PAYLOAD,
			'もちもの',
			'📋',
			TENANT,
		);

		expect(result.imported).toBe(0);
		expect(result.skipped).toBe(1);
		expect(mockCreateTemplate).not.toHaveBeenCalled();
	});

	it('items は order 昇順で追加される', async () => {
		mockFindTemplatesByTenant.mockResolvedValue([]);
		const unordered = {
			timing: 'daily' as const,
			items: [
				{ label: 'B', icon: '🅱️', order: 2 },
				{ label: 'A', icon: '🅰️', order: 0 },
			],
		};

		await importChecklistTemplateFromPayload(unordered, '順序テスト', '📋', TENANT);

		const firstCallName = mockAddTemplateItem.mock.calls[0]?.[0]?.name;
		expect(firstCallName).toBe('A');
	});
});
