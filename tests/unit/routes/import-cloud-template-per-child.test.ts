// tests/unit/routes/import-cloud-template-per-child.test.ts
// #2362 PR-3 (ADR-0055): /api/v1/import/cloud のテンプレート取込 per-child instance 化検証
//
// 検証範囲:
//   - template export v2.0.0 (activitiesByChild shape) の preview / execute フロー
//   - execute 時に targetChildIds 必須化 (ChildSelectionDialog 経由)
//   - cross-tenant child id 拒否 (CWE-639 IDOR 排除)
//   - 同名 activity の per-child dedup
//   - 旧 version 1.0.0 (family-wide shape) は拒否される
//
// 関連:
//   - cloud-export-service.buildTemplateExportData (v2.0.0 出力)
//   - ADR-0055 §3.1 (childId 必須化、cross-child access 防止)

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asCategoryId, asChildId, type ChildId } from '#lib/domain/ids.ts';

// Mocks (top-level)
const mockFetchCloudExport = vi.fn();
// #3376 adversarial: DL 消費は consumeCloudExportDownload に分離されたため spy を持つ。
const mockConsumeDownload = vi.fn();
// #3376: fetchCloudExportByPin は { record, bytes } を返すようになったため、
// テスト fixture も JSON を Uint8Array (bytes) に encode して与える。
const enc = (s: string) => new TextEncoder().encode(s);
const mockFindAllChildren = vi.fn();
const mockFindActivitiesByChild = vi.fn();
const mockInsertActivitiesBulk = vi.fn();

// #4693 (QM #4784 → PO 回答 2026-09-03 #2): quota 判定は activity-quota-import-enforcement.test.ts /
// activity-quota-restore-archive-4693.test.ts で単体検証する。ここでは取込の配線だけを見るため、
// gate は「何も archived にしない」stub にする。
const mockArchiveActivityQuotaOverflow = vi.fn();
const mockRecordActivityQuotaArchiveMarker = vi.fn(async (_t: string, _o: unknown) => {});
vi.mock('#lib/server/services/activity-quota.ts', () => ({
	archiveActivityQuotaOverflow: (...args: unknown[]) => mockArchiveActivityQuotaOverflow(...args),
	recordActivityQuotaArchiveMarker: (tenantId: string, outcome: unknown) =>
		mockRecordActivityQuotaArchiveMarker(tenantId, outcome),
}));

vi.mock('#lib/server/auth/factory.ts', () => ({
	requireRole: vi.fn(),
}));

vi.mock('#lib/server/services/cloud-export-service.ts', () => ({
	fetchCloudExportByPin: (...args: unknown[]) => mockFetchCloudExport(...args),
	consumeCloudExportDownload: (...args: unknown[]) => mockConsumeDownload(...args),
}));

vi.mock('#lib/server/services/data-service.ts', () => ({
	clearAllFamilyData: vi.fn(),
}));

vi.mock('#lib/server/services/import-service.ts', () => ({
	importFamilyData: vi.fn(),
	previewImport: vi.fn(),
	validateExportData: vi.fn(() => ({ valid: false, error: 'unused' })),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		child: { findAllChildren: mockFindAllChildren },
		childActivity: {
			findActivitiesByChild: mockFindActivitiesByChild,
			insertActivitiesBulk: mockInsertActivitiesBulk,
		},
	}),
}));

const { POST } = await import('../../../src/routes/api/v1/import/cloud/+server');

function makeRequest(body: object, mode: 'preview' | 'execute' | 'replace' = 'execute') {
	const request = new Request(`http://localhost/api/v1/import/cloud?mode=${mode}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	return {
		request,
		url: new URL(`http://localhost/api/v1/import/cloud?mode=${mode}`),
		locals: {
			context: {
				tenantId: 'tenant-test',
				role: 'owner' as const,
				licenseStatus: 'active',
			},
			identity: { type: 'cognito' as const, userId: 'u-1', email: 'a@b' },
		},
	} as unknown as Parameters<typeof POST>[0];
}

function templateV2Payload(
	buckets: Array<{ childId: ChildId; nickname?: string; names: string[] }>,
) {
	return {
		format: 'ganbari-quest-template',
		version: '2.0.0',
		exportedAt: '2026-05-24T00:00:00.000Z',
		activitiesByChild: buckets.map((b) => ({
			childId: b.childId,
			childNickname: b.nickname ?? `child-${b.childId}`,
			activities: b.names.map((name) => ({
				name,
				categoryId: asCategoryId(1),
				icon: '🏃',
				basePoints: 5,
				triggerHint: null,
				isMainQuest: 0,
				priority: 'optional' as const,
			})),
		})),
		checklistTemplates: [],
	};
}

describe('POST /api/v1/import/cloud — テンプレート per-child instance (#2362 PR-3 / ADR-0055)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockFindAllChildren.mockResolvedValue([
			{ id: '10', nickname: 'たろう' },
			{ id: '20', nickname: 'はなこ' },
		]);
		mockFindActivitiesByChild.mockResolvedValue([]);
		mockInsertActivitiesBulk.mockImplementation(async (inputs: Array<{ name: string }>) =>
			inputs.map((i, idx) => ({ id: `1000${idx}`, name: i.name })),
		);
		// 既定は「1 行も保管しない」= 上限に触れないケース。archived を出すケースは個別に上書きする。
		mockArchiveActivityQuotaOverflow.mockImplementation(async () => ({
			total: 0,
			activated: 0,
			archived: 0,
			reason: null,
			message: '',
			upgradeUrl: null,
		}));
	});

	describe('preview mode', () => {
		it('preview は targetChildIds 不要、activitiesByChild 集計を返す', async () => {
			const payload = templateV2Payload([
				{ childId: asChildId(99), nickname: 'export-source-A', names: ['はしる', 'よむ'] },
				{ childId: asChildId(88), nickname: 'export-source-B', names: ['はみがき'] },
			]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123' }, 'preview'));
			const json = (await res.json()) as {
				ok: boolean;
				preview: {
					activities: number;
					activitiesByChild: Array<{ childId: ChildId; activityCount: number }>;
				};
			};

			expect(res.status).toBe(200);
			expect(json.ok).toBe(true);
			expect(json.preview.activities).toBe(3);
			expect(json.preview.activitiesByChild).toHaveLength(2);
			expect(json.preview.activitiesByChild[0]).toMatchObject({
				childId: asChildId(99),
				activityCount: 2,
			});
			expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
			// #3376 adversarial: preview は DL を消費しない
			expect(mockConsumeDownload).not.toHaveBeenCalled();
		});
	});

	describe('execute mode', () => {
		it('execute は targetChildIds 必須 (未指定で VALIDATION_ERROR)', async () => {
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(templateV2Payload([{ childId: asChildId(99), names: ['a'] }]))),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123' }, 'execute'));
			expect(res.status).toBe(400);
			const json = (await res.json()) as { error?: { message?: string } };
			expect(json.error?.message).toContain('お子さま');
			expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
		});

		it('execute は cross-tenant child id を拒否する (CWE-639)', async () => {
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(templateV2Payload([{ childId: asChildId(99), names: ['a'] }]))),
			});

			const res = await POST(
				makeRequest({ pinCode: 'ABC123', targetChildIds: ['10', '999'] }, 'execute'),
			);
			expect(res.status).toBe(400);
			const json = (await res.json()) as { error?: { message?: string } };
			expect(json.error?.message).toContain('999');
			expect(mockInsertActivitiesBulk).not.toHaveBeenCalled();
			// #3376 adversarial: validation 失敗 (cross-tenant 拒否) では DL を消費しない
			expect(mockConsumeDownload).not.toHaveBeenCalled();
		});

		it('execute は ChildSelectionDialog で選ばれた child 全員に bulk insert する', async () => {
			const payload = templateV2Payload([
				{ childId: asChildId(99), names: ['はしる', 'よむ'] },
				{ childId: asChildId(88), names: ['はみがき'] },
			]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});

			const res = await POST(
				makeRequest({ pinCode: 'ABC123', targetChildIds: ['10', '20'] }, 'execute'),
			);

			expect(res.status).toBe(200);
			const json = (await res.json()) as {
				ok: boolean;
				result: { activitiesCreated: number; targetChildIds: number[] };
			};
			expect(json.ok).toBe(true);
			expect(json.result.targetChildIds).toEqual(['10', '20']);
			// 各 child に 3 件 (dedup 後) ずつ → 計 6 件
			expect(json.result.activitiesCreated).toBe(6);
			expect(mockInsertActivitiesBulk).toHaveBeenCalledTimes(2);
			// #3376 adversarial: validate 成功後の execute でちょうど 1 回だけ DL を消費
			expect(mockConsumeDownload).toHaveBeenCalledTimes(1);
		});

		// #4693 PO 回答 (2026-09-03) #2: 上限超過分は捨てずに archived で取り込み、結果に
		// 「入った数 / 保管した数 / 理由 / 次の行動」を返す。旧 `blocked`
		// (= 外した数だけ) では「入った数」が分からず「復元しました」に畳み込まれていた。
		it('プラン上限で保管した分は activityQuota として返る (blocked ではない、#4693)', async () => {
			mockArchiveActivityQuotaOverflow.mockImplementationOnce(async () => ({
				total: 119,
				activated: 3,
				archived: 116,
				reason: 'plan_limit' as const,
				message: 'オリジナル活動は 3 個までです（プリセットからの取込は無制限です）',
				upgradeUrl: '/admin/subscription',
			}));
			const payload = templateV2Payload([{ childId: asChildId(99), names: ['はしる'] }]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123', targetChildIds: ['10'] }, 'execute'));

			expect(res.status).toBe(200);
			const json = (await res.json()) as {
				result: {
					blocked?: unknown;
					activityQuota?: {
						total: number;
						activated: number;
						archived: number;
						reason: string;
						upgradeUrl: string | null;
					};
				};
			};
			expect(json.result.activityQuota).toMatchObject({
				total: 119,
				activated: 3,
				archived: 116,
				reason: 'plan_limit',
				upgradeUrl: '/admin/subscription',
			});
			expect(json.result.blocked).toBeUndefined();
			// 保管した行も **書かれている** (捨てていない)
			expect(mockInsertActivitiesBulk).toHaveBeenCalled();
		});

		it('上限に触れていなければ activityQuota は返さない (成功表示を汚さない)', async () => {
			const payload = templateV2Payload([{ childId: asChildId(99), names: ['はしる'] }]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123', targetChildIds: ['10'] }, 'execute'));

			const json = (await res.json()) as { result: { activityQuota?: unknown } };
			expect(json.result.activityQuota).toBeUndefined();
		});

		it('#3405-2: bulk insert が失敗したら DL を消費しない (consume-on-success)', async () => {
			// 旧実装は取込前に DL を消費していたため、bulk insert 途中失敗で「未取込 + DL 回数消費」が
			// 両立して quota を無駄に失っていた。consume を取込成功後に移動した回帰を固定する。
			const payload = templateV2Payload([{ childId: asChildId(99), names: ['はしる'] }]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});
			mockInsertActivitiesBulk.mockRejectedValueOnce(new Error('DB write failed'));

			const res = await POST(makeRequest({ pinCode: 'ABC123', targetChildIds: ['10'] }, 'execute'));

			expect(res.status).toBe(500);
			// 取込が失敗しているので DL は消費されない (quota 温存)
			expect(mockConsumeDownload).not.toHaveBeenCalled();
		});

		it('execute は per-child 既存名と衝突する activity をスキップする', async () => {
			const payload = templateV2Payload([
				{ childId: asChildId(99), names: ['はしる', 'よむ', 'はみがき'] },
			]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});
			// child=10 には既に「はしる」がある
			mockFindActivitiesByChild.mockImplementation(async (childId: ChildId) =>
				childId === '10' ? [{ name: 'はしる' }] : [],
			);

			const res = await POST(
				makeRequest({ pinCode: 'ABC123', targetChildIds: ['10', '20'] }, 'execute'),
			);

			expect(res.status).toBe(200);
			const json = (await res.json()) as { result: { activitiesCreated: number } };
			// child=10 に 2 件 (はしる スキップ) + child=20 に 3 件 = 5 件
			expect(json.result.activitiesCreated).toBe(5);
		});

		it('execute は複数 child bucket を同名 dedup してから配信する', async () => {
			// 「はしる」が 2 bucket 両方に出現 → dedup 後 1 件として扱う
			const payload = templateV2Payload([
				{ childId: asChildId(99), names: ['はしる', 'よむ'] },
				{ childId: asChildId(88), names: ['はしる', 'はみがき'] },
			]);
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(JSON.stringify(payload)),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123', targetChildIds: ['10'] }, 'execute'));

			const json = (await res.json()) as { result: { activitiesCreated: number } };
			// dedup 後 3 種類 → child 1 人分なので 3 件
			expect(json.result.activitiesCreated).toBe(3);
			const insertCall = mockInsertActivitiesBulk.mock.calls[0]?.[0] as Array<{ name: string }>;
			const names = insertCall.map((i) => i.name).sort();
			expect(names).toEqual(['はしる', 'はみがき', 'よむ']);
		});
	});

	describe('version compatibility', () => {
		it('旧 version 1.0.0 (family-wide shape) は拒否される', async () => {
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(
					JSON.stringify({
						format: 'ganbari-quest-template',
						version: '1.0.0',
						activities: [{ name: 'old' }],
						checklistTemplates: [],
					}),
				),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123' }, 'preview'));
			expect(res.status).toBe(400);
			const json = (await res.json()) as { error?: { message?: string } };
			expect(json.error?.message).toContain('バージョン');
		});

		it('format 不正は拒否される', async () => {
			mockFetchCloudExport.mockResolvedValue({
				record: { exportType: 'template', description: 'テスト' },
				bytes: enc(
					JSON.stringify({
						format: 'unknown',
						version: '2.0.0',
						activitiesByChild: [],
						checklistTemplates: [],
					}),
				),
			});

			const res = await POST(makeRequest({ pinCode: 'ABC123' }, 'preview'));
			expect(res.status).toBe(400);
			const json = (await res.json()) as { error?: { message?: string } };
			expect(json.error?.message).toContain('形式');
		});
	});
});
