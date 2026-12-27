// tests/unit/routes/admin-rewards-actions.test.ts
// #728: /admin/rewards のプランゲート — grant / addPreset 403 + load の isPremium
// #4928: プリセット取込 (importPresetToChildren / ?import= 着地) は全プラン可
// #4992: 編集 (update) / 兄弟コピー / バックアップ復元も無料は 403 (料金表の「作成・編集はスタンダード以上」のサーバー側)
// PR #2474 (#2362 PR-4, ADR-0055 + CWE-598): importPresetToChildren / copyFromChild の
// tenant 配下 child guard (CWE-598 IDOR 防御) を追加検証 (must-1)。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asChildId } from '#lib/domain/ids.ts';

// --- モック ---
const mockRequireTenantId = vi.fn();
const mockResolveFullPlanTier = vi.fn();
const mockGetAllChildren = vi.fn();
const mockGetRewardTemplates = vi.fn();
const mockGetChildSpecialRewards = vi.fn();
const mockGrantSpecialReward = vi.fn();
const mockSaveRewardTemplates = vi.fn();
const mockDispatchImport = vi.fn();
const mockCopyChildRewardsToSibling = vi.fn();
const mockCopyChildRewardsToSiblings = vi.fn();
const mockGetMarketplaceItem = vi.fn();
const mockUpdateReward = vi.fn();

// #4723: モード判定の実体は auth-mode.ts (factory は re-export)。plan-limit-service など
// 直接 auth-mode を import する側にも同じ値が見えるよう、両方を差し替える。
vi.mock('#lib/server/auth/auth-mode.ts', () => ({
	getAuthMode: vi.fn(() => 'cognito'),
	// #4866 系: admin の form action は `withParentGate` を通るため、auth-mode が
	// 親 PIN gate の有効化条件にも使われる。本 test が測るのは**プラン上限**であって
	// PIN gate ではないので、`dev:cognito` 相当 (gate 無効) の fixture に揃える。
	// PIN gate 自体の範囲は tests/unit/auth/parent-gate-scope.test.ts が測る。
	isCognitoDevMode: vi.fn(() => true),
}));

vi.mock('#lib/server/auth/factory.ts', () => ({
	requireTenantId: mockRequireTenantId,
	getAuthMode: vi.fn(() => 'cognito'),
}));

vi.mock('#lib/server/services/plan-limit-service.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/services/plan-limit-service.ts')>(
		'#lib/server/services/plan-limit-service.ts',
	);
	return {
		...actual,
		resolveFullPlanTier: mockResolveFullPlanTier,
	};
});

vi.mock('#lib/server/services/child-service.ts', () => ({
	getAllChildren: mockGetAllChildren,
}));

vi.mock('#lib/server/services/special-reward-service.ts', () => ({
	getChildSpecialRewards: mockGetChildSpecialRewards,
	getRewardTemplates: mockGetRewardTemplates,
	addReward: mockGrantSpecialReward,
	grantSpecialReward: mockGrantSpecialReward,
	saveRewardTemplates: mockSaveRewardTemplates,
	updateReward: mockUpdateReward,
}));

vi.mock('#lib/marketplace/index.ts', () => ({
	dispatchImport: mockDispatchImport,
}));

vi.mock('#lib/data/marketplace/index.ts', () => ({
	getMarketplaceIndex: vi.fn(() => []),
	getMarketplaceItem: mockGetMarketplaceItem,
}));

vi.mock('#lib/server/services/child-reward-copy-service.ts', () => ({
	copyChildRewardsToSibling: mockCopyChildRewardsToSibling,
	copyChildRewardsToSiblings: mockCopyChildRewardsToSiblings,
}));

// #4682: load は一覧 API ではなく COUNT / DISTINCT を呼ぶ (limit を集計に流用しない)。
vi.mock('#lib/server/services/reward-redemption-service.ts', () => ({
	countPendingRedemptionsForParent: vi.fn(async () => 0),
	getPendingRewardIdsForParent: vi.fn(async () => []),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const mod = await import('../../../src/routes/(parent)/admin/rewards/+page.server');
// SvelteKit の Actions 型は optional を含むため、テスト用に non-null 化
const load = mod.load as unknown as (event: { locals: App.Locals; url: URL }) => Promise<{
	isPremium: boolean;
	planTier: string;
	children: unknown[];
	templates: unknown[];
	importPresetId: string | null;
}>;
type PlanLimitErrorShape = {
	code: 'PLAN_LIMIT_EXCEEDED';
	message: string;
	currentTier: 'free' | 'standard' | 'family';
	requiredTier: 'standard' | 'family';
	upgradeUrl: '/admin/subscription';
};
// #2268: grant → add リネーム
const grantAction = mod.actions.add as unknown as (event: {
	request: Request;
	locals: App.Locals;
}) => Promise<{
	status?: number;
	data?: { error: PlanLimitErrorShape | string };
	granted?: boolean;
}>;
const addPresetAction = mod.actions.addPreset as unknown as (event: {
	request: Request;
	locals: App.Locals;
}) => Promise<{
	status?: number;
	data?: { error: PlanLimitErrorShape | string };
	presetAdded?: boolean;
}>;

// PR #2474 must-1: importPresetToChildren / copyFromChild の CWE-598 guard 検証用
type ActionResult = {
	status?: number;
	data?: { error?: PlanLimitErrorShape | string; [k: string]: unknown };
	[k: string]: unknown;
};
const importPresetToChildrenAction = mod.actions.importPresetToChildren as unknown as (event: {
	request: Request;
	locals: App.Locals;
}) => Promise<ActionResult>;
const copyFromChildAction = mod.actions.copyFromChild as unknown as (event: {
	request: Request;
	locals: App.Locals;
}) => Promise<ActionResult>;
const importMarketplaceRewardSetAction = mod.actions
	.importMarketplaceRewardSet as unknown as (event: {
	request: Request;
	locals: App.Locals;
}) => Promise<ActionResult>;

function makeLocals(opts: { licenseStatus?: string; plan?: string; tenantId?: string } = {}) {
	return {
		context: {
			tenantId: opts.tenantId ?? 'tenant-1',
			licenseStatus: opts.licenseStatus ?? 'none',
			plan: opts.plan,
		},
	} as unknown as App.Locals;
}

function makeFormRequest(fields: Record<string, string | number>): Request {
	const form = new FormData();
	for (const [k, v] of Object.entries(fields)) {
		form.append(k, String(v));
	}
	return new Request('http://localhost/admin/rewards', { method: 'POST', body: form });
}

describe('/admin/rewards page.server', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequireTenantId.mockReturnValue('tenant-1');
		mockGetAllChildren.mockResolvedValue([]);
		mockGetRewardTemplates.mockResolvedValue([]);
		mockGetChildSpecialRewards.mockResolvedValue({ rewards: [], totalPoints: 0 });
	});

	describe('load', () => {
		it('無料プランでは isPremium: false を返す', async () => {
			mockResolveFullPlanTier.mockResolvedValue('free');
			const result = await load({
				locals: makeLocals({ licenseStatus: 'none' }),
				url: new URL('http://localhost/admin/rewards'),
			});
			expect(result.isPremium).toBe(false);
			expect(result.planTier).toBe('free');
		});

		it('スタンダードプランでは isPremium: true を返す', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			const result = await load({
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
				url: new URL('http://localhost/admin/rewards'),
			});
			expect(result.isPremium).toBe(true);
			expect(result.planTier).toBe('standard');
		});

		it('ファミリープランでは isPremium: true を返す', async () => {
			mockResolveFullPlanTier.mockResolvedValue('family');
			const result = await load({
				locals: makeLocals({ licenseStatus: 'active', plan: 'family_monthly' }),
				url: new URL('http://localhost/admin/rewards'),
			});
			expect(result.isPremium).toBe(true);
			expect(result.planTier).toBe('family');
		});

		// #4928: プリセットの取込は全プラン可 (初期セットアップと同じ)。無料プランでも
		// ?import= 付きで着地したら子供選択 dialog 用の presetId を返す。
		it.each([
			['free', { licenseStatus: 'none' as const }],
			['standard', { licenseStatus: 'active' as const, plan: 'standard_monthly' }],
		])('%s プランで ?import= 付き着地 → dialog 用の presetId を返す', async (tier, ctx) => {
			mockResolveFullPlanTier.mockResolvedValue(tier);
			mockGetMarketplaceItem.mockImplementation((type: string, id: string) =>
				type === 'reward-set' && id === 'kinder-rewards' ? { itemId: id, payload: {} } : null,
			);
			const result = await load({
				locals: makeLocals(ctx),
				url: new URL('http://localhost/admin/rewards?import=kinder-rewards'),
			});
			expect(result.importPresetId).toBe('kinder-rewards');
			expect(result).not.toHaveProperty('importPresetLocked');
		});
	});

	describe('grant action', () => {
		it('無料プランでは 403 を返し grantSpecialReward を呼ばない（PlanLimitError 形式 #787）', async () => {
			mockResolveFullPlanTier.mockResolvedValue('free');
			const result = await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'ごほうび',
					points: 100,
					icon: '🎁',
				}),
				locals: makeLocals({ licenseStatus: 'none' }),
			});

			expect(result.status).toBe(403);
			const err = result.data?.error as PlanLimitErrorShape;
			expect(err).toMatchObject({
				code: 'PLAN_LIMIT_EXCEEDED',
				currentTier: 'free',
				requiredTier: 'standard',
				upgradeUrl: '/admin/subscription',
			});
			// #4928: 取込は無料でも使えるので「ごほうび管理」全体を有料と言わない。有料の操作だけを名指す
			expect(err.message).toContain('オリジナル');
			expect(err.message).not.toContain('ごほうび管理は');
			expect(mockGrantSpecialReward).not.toHaveBeenCalled();
		});

		it('スタンダードプランでは grantSpecialReward を実行', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGrantSpecialReward.mockResolvedValue({ id: '1', title: 'ごほうび', points: 100 });

			const result = await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'ごほうび',
					points: 100,
					icon: '🎁',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockGrantSpecialReward).toHaveBeenCalledTimes(1);
			expect(result.granted).toBe(true);
		});

		it('ファミリープランでも grantSpecialReward を実行', async () => {
			mockResolveFullPlanTier.mockResolvedValue('family');
			mockGrantSpecialReward.mockResolvedValue({ id: '2', title: 'おてつだい', points: 50 });

			const result = await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'おてつだい',
					points: 50,
					icon: '🧹',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'family_monthly' }),
			});

			expect(mockGrantSpecialReward).toHaveBeenCalledTimes(1);
			expect(result.granted).toBe(true);
		});

		// #3147: shop_category 列をフォームから addReward へ受け渡す
		it('親が選んだ shopCategory (privilege) を addReward に渡す', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGrantSpecialReward.mockResolvedValue({ id: '3', title: 'ゲーム30分', points: 100 });

			await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'ゲーム30分',
					points: 100,
					icon: '🎮',
					shopCategory: 'privilege',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockGrantSpecialReward).toHaveBeenCalledTimes(1);
			const arg = mockGrantSpecialReward.mock.calls[0]?.[0];
			expect(arg.shopCategory).toBe('privilege');
		});

		it('shopCategory 未選択 (空) は null として addReward に渡す (表示側 fallback)', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGrantSpecialReward.mockResolvedValue({ id: '4', title: 'おやつ', points: 30 });

			await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'おやつ',
					points: 30,
					icon: '🍪',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			const arg = mockGrantSpecialReward.mock.calls[0]?.[0];
			expect(arg.shopCategory).toBeNull();
		});

		it('shopCategory に不正値が来た場合は null に正規化する', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGrantSpecialReward.mockResolvedValue({ id: '5', title: 'ふせい', points: 10 });

			await grantAction({
				request: makeFormRequest({
					childId: asChildId(1),
					title: 'ふせい',
					points: 10,
					icon: '🎁',
					shopCategory: 'not-a-real-category',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			const arg = mockGrantSpecialReward.mock.calls[0]?.[0];
			expect(arg.shopCategory).toBeNull();
		});
	});

	describe('addPreset action', () => {
		it('無料プランでは 403 を返し saveRewardTemplates を呼ばない（PlanLimitError 形式 #787）', async () => {
			mockResolveFullPlanTier.mockResolvedValue('free');

			const result = await addPresetAction({
				request: makeFormRequest({
					title: 'プリセット',
					points: 100,
					icon: '🎁',
					category: 'とくべつ',
				}),
				locals: makeLocals({ licenseStatus: 'none' }),
			});

			expect(result.status).toBe(403);
			const err = result.data?.error as PlanLimitErrorShape;
			expect(err).toMatchObject({
				code: 'PLAN_LIMIT_EXCEEDED',
				currentTier: 'free',
				requiredTier: 'standard',
			});
			expect(mockSaveRewardTemplates).not.toHaveBeenCalled();
		});

		it('スタンダードプランでは saveRewardTemplates を実行', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGetRewardTemplates.mockResolvedValue([]);

			const result = await addPresetAction({
				request: makeFormRequest({
					title: 'プリセット',
					points: 100,
					icon: '🎁',
					category: 'とくべつ',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockSaveRewardTemplates).toHaveBeenCalledTimes(1);
			expect(result.presetAdded).toBe(true);
		});
	});

	// PR #2474 (#2362 PR-4, ADR-0055 + CWE-598) — must-1 IDOR guard
	describe('importPresetToChildren action — CWE-598 tenant child guard (PR #2474 must-1)', () => {
		beforeEach(() => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockGetMarketplaceItem.mockReturnValue({
				name: 'テスト報酬セット',
				payload: { rewards: [{ title: 'r1', points: 10, icon: '🎁' }] },
			});
			mockDispatchImport.mockResolvedValue({
				packName: 'テスト報酬セット',
				imported: 1,
				skipped: 0,
				total: 1,
				errors: [],
			});
		});

		it('childIds が tenant 配下 child の場合は dispatchImport を実行', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			const result = await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: '100,200',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockDispatchImport).toHaveBeenCalledTimes(1);
			expect(result.status).toBeUndefined();
			expect(result.perChildImport).toBe(true);
		});

		it('childIds=all は tenant 配下 child 全件を fan-out target にする', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: 'all',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockDispatchImport).toHaveBeenCalledTimes(1);
			const callArg = mockDispatchImport.mock.calls[0]?.[0];
			expect(callArg.ctx.childIds).toEqual(['100', '200']);
		});

		it('childIds に tenant 外 ID が混入すると 403 + dispatchImport を呼ばない (IDOR 防御)', async () => {
			// tenant 配下 = 100, 200 のみ
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			// 攻撃 input: 自分の child (100) に他 tenant の child (999) を混ぜる
			const result = await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: '100,999',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(result.status).toBe(403);
			expect(mockDispatchImport).not.toHaveBeenCalled();
		});

		it('childIds=99999 のみ (tenant 外) でも 403 reject', async () => {
			mockGetAllChildren.mockResolvedValue([{ id: '100', nickname: 'a', age: 5 }]);

			const result = await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: '99999',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(result.status).toBe(403);
			expect(mockDispatchImport).not.toHaveBeenCalled();
		});

		// #4928: プリセット取込は全プラン可。無料プランでも取り込め、CWE-598 guard は同じく効く。
		it('無料プランでもプリセットを取り込める (プランゲートで拒否しない)', async () => {
			mockResolveFullPlanTier.mockResolvedValue('free');
			mockGetAllChildren.mockResolvedValue([{ id: '100', nickname: 'a', age: 5 }]);

			const result = await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: '100',
				}),
				locals: makeLocals({ licenseStatus: 'none' }),
			});

			expect(result.status).toBeUndefined();
			expect(mockDispatchImport).toHaveBeenCalledTimes(1);
		});

		it('無料プランでも tenant 外の childIds は 403 (IDOR 防御はプランと無関係に効く)', async () => {
			mockResolveFullPlanTier.mockResolvedValue('free');
			mockGetAllChildren.mockResolvedValue([{ id: '100', nickname: 'a', age: 5 }]);

			const result = await importPresetToChildrenAction({
				request: makeFormRequest({
					presetId: 'kinder-rewards',
					childIds: '99999',
				}),
				locals: makeLocals({ licenseStatus: 'none' }),
			});

			expect(result.status).toBe(403);
			expect(mockDispatchImport).not.toHaveBeenCalled();
		});
	});

	// #4928: プランゲートを外したことで無料テナントも直接 POST できるようになるため、
	// importPresetToChildren と同じ tenant child guard を掛ける (旧実装は childId を検証せずに
	// dispatchImport へ渡しており、自テナント内に他テナントの childId を持つ孤児行を作れた)。
	describe('importMarketplaceRewardSet action — tenant child guard (#4928)', () => {
		beforeEach(() => {
			mockGetMarketplaceItem.mockReturnValue({
				name: 'テスト報酬セット',
				payload: { rewards: [{ title: 'r1', points: 10, icon: '🎁' }] },
			});
			mockDispatchImport.mockResolvedValue({
				packName: 'テスト報酬セット',
				imported: 1,
				skipped: 0,
				total: 1,
				errors: [],
				failed: 0,
			});
			mockGetAllChildren.mockResolvedValue([{ id: '100', nickname: 'a', age: 5 }]);
		});

		it.each([
			['free', { licenseStatus: 'none' }],
			['standard', { licenseStatus: 'active', plan: 'standard_monthly' }],
		] as const)('%s プラン: tenant 配下の childId なら取り込む', async (tier, localsOpts) => {
			mockResolveFullPlanTier.mockResolvedValue(tier);

			const result = await importMarketplaceRewardSetAction({
				request: makeFormRequest({ presetId: 'kinder-rewards', childId: '100' }),
				locals: makeLocals(localsOpts),
			});

			expect(result.status).toBeUndefined();
			expect(mockDispatchImport).toHaveBeenCalledTimes(1);
			expect(mockDispatchImport.mock.calls[0]?.[0].ctx.childId).toBe('100');
		});

		it.each([
			['free', { licenseStatus: 'none' }],
			['standard', { licenseStatus: 'active', plan: 'standard_monthly' }],
		] as const)('%s プラン: tenant 外の childId は 403 + dispatchImport を呼ばない (IDOR 防御)', async (tier, localsOpts) => {
			mockResolveFullPlanTier.mockResolvedValue(tier);

			const result = await importMarketplaceRewardSetAction({
				request: makeFormRequest({ presetId: 'kinder-rewards', childId: '99999' }),
				locals: makeLocals(localsOpts),
			});

			expect(result.status).toBe(403);
			expect(mockDispatchImport).not.toHaveBeenCalled();
		});
	});

	describe('copyFromChild action — CWE-598 tenant child guard (PR #2474 must-1)', () => {
		beforeEach(() => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockCopyChildRewardsToSibling.mockResolvedValue(3);
			mockCopyChildRewardsToSiblings.mockResolvedValue({ totalCopied: 3, errors: [] });
		});

		it('source / target が tenant 配下 child の場合は copy を実行', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			const result = await copyFromChildAction({
				request: makeFormRequest({
					sourceChildId: '100',
					targetChildId: '200',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(mockCopyChildRewardsToSibling).toHaveBeenCalledTimes(1);
			expect(result.copyResult).toBe(true);
		});

		it('source が tenant 外なら 403 + copy を呼ばない (IDOR 防御)', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			const result = await copyFromChildAction({
				request: makeFormRequest({
					sourceChildId: '999',
					targetChildId: '200',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(result.status).toBe(403);
			expect(mockCopyChildRewardsToSibling).not.toHaveBeenCalled();
		});

		it('target が tenant 外なら 403 + copy を呼ばない (IDOR 防御)', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
			]);

			const result = await copyFromChildAction({
				request: makeFormRequest({
					sourceChildId: '100',
					targetChildId: '999',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(result.status).toBe(403);
			expect(mockCopyChildRewardsToSibling).not.toHaveBeenCalled();
		});

		it('targetChildIds (CSV) のうち 1 件でも tenant 外なら 403 + copy を呼ばない', async () => {
			mockGetAllChildren.mockResolvedValue([
				{ id: '100', nickname: 'a', age: 5 },
				{ id: '200', nickname: 'b', age: 7 },
				{ id: '300', nickname: 'c', age: 9 },
			]);

			// 200 (valid) + 999 (foreign) の混在
			const result = await copyFromChildAction({
				request: makeFormRequest({
					sourceChildId: '100',
					targetChildIds: '200,999',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard_monthly' }),
			});

			expect(result.status).toBe(403);
			expect(mockCopyChildRewardsToSibling).not.toHaveBeenCalled();
			expect(mockCopyChildRewardsToSiblings).not.toHaveBeenCalled();
		});
	});

	// #4992: 料金表とボタン横の案内は「作成・編集（ポイントの調整を含む）はスタンダード以上」と約束する。
	// その約束をサーバーで守っているのはこの 4 action のゲート。UI のテストだけでは、ゲートを消しても緑のまま。
	describe('有料の編集系 action — 無料プランは 403 (#4992)', () => {
		const PAID_EDIT_ACTIONS = ['update', 'copyFromChild', 'restorePreview', 'restoreFile'] as const;

		it.each(
			PAID_EDIT_ACTIONS,
		)('%s: 無料プランでは 403 (PlanLimitError) を返し、書き込みを呼ばない', async (name) => {
			mockResolveFullPlanTier.mockResolvedValue('free');
			const action = mod.actions[name] as unknown as (event: {
				request: Request;
				locals: App.Locals;
			}) => Promise<ActionResult>;
			const result = await action({
				request: makeFormRequest({
					rewardId: 1,
					childId: asChildId(1),
					sourceChildId: asChildId(1),
					targetChildIds: '2',
					title: '編集後のごほうび',
					points: 999,
					icon: '🎁',
				}),
				locals: makeLocals({ licenseStatus: 'none' }),
			});

			expect(result.status).toBe(403);
			expect(result.data?.error as PlanLimitErrorShape).toMatchObject({
				code: 'PLAN_LIMIT_EXCEEDED',
				currentTier: 'free',
				requiredTier: 'standard',
				upgradeUrl: '/admin/subscription',
			});
			expect(mockUpdateReward).not.toHaveBeenCalled();
			expect(mockCopyChildRewardsToSibling).not.toHaveBeenCalled();
			expect(mockCopyChildRewardsToSiblings).not.toHaveBeenCalled();
			expect(mockDispatchImport).not.toHaveBeenCalled();
		});

		it('update: スタンダードでは updateReward まで進む (ゲートが有料プランを止めていない)', async () => {
			mockResolveFullPlanTier.mockResolvedValue('standard');
			mockUpdateReward.mockResolvedValue({ id: 1 });
			const updateAction = mod.actions.update as unknown as (event: {
				request: Request;
				locals: App.Locals;
			}) => Promise<ActionResult>;
			const result = await updateAction({
				request: makeFormRequest({
					rewardId: 1,
					childId: asChildId(1),
					title: '編集後のごほうび',
					points: 50,
					icon: '🎁',
				}),
				locals: makeLocals({ licenseStatus: 'active', plan: 'standard' }),
			});

			expect(result.status).toBeUndefined();
			expect(mockUpdateReward).toHaveBeenCalledTimes(1);
		});
	});
});
