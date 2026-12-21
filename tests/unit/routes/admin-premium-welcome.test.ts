// tests/unit/routes/admin-premium-welcome.test.ts
// #778: PremiumWelcome モーダル表示判定と dismiss アクションのユニットテスト
//
// 検証対象:
//   - load 関数が showPremiumWelcome を planTier × premium_welcome_shown 設定で正しく算出すること
//   - dismissPremiumWelcome アクションが premium_welcome_shown を 'true' に書き込むこと
//
// E2E ではなくユニットテストで担保する理由:
//   ローカル auth モードの E2E は常に plan=family に固定されるため、free / standard /
//   family の分岐を網羅できない。表示判定ロジックは load 内部の純粋な分岐なので、
//   plan-limit-service と settings-repo をモックすればロジック単位で検証可能。

import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- モック ---
const mockRequireTenantId = vi.fn();
const mockGetAllChildren = vi.fn();
const mockGetOnboardingProgress = vi.fn();
const mockGetPointBalance = vi.fn();
const mockGetChildStatus = vi.fn();
const mockGetAllChildrenSimpleSummary = vi.fn();
const mockGetSettings = vi.fn();
const mockSetSetting = vi.fn();
// #3148: 承認待ち件数取得 (失敗時の banner 状態検証用)
const mockCountPendingRedemptionsForParent = vi.fn();
// #2295 (EPIC #2294 ①): mockFindActiveEvents / mockGetMemoryTicketStatus 削除済 (2026-05-19)

vi.mock('#lib/server/auth/factory.ts', () => ({
	requireTenantId: mockRequireTenantId,
}));

vi.mock('#lib/server/services/child-service.ts', () => ({
	getAllChildren: mockGetAllChildren,
}));

vi.mock('#lib/server/services/onboarding-service.ts', () => ({
	getOnboardingProgress: mockGetOnboardingProgress,
	dismissOnboarding: vi.fn(),
}));

vi.mock('#lib/server/services/point-service.ts', () => ({
	getPointBalance: mockGetPointBalance,
}));

vi.mock('#lib/server/services/status-service.ts', () => ({
	getChildStatus: mockGetChildStatus,
}));

vi.mock('#lib/server/services/report-service.ts', () => ({
	getAllChildrenSimpleSummary: mockGetAllChildrenSimpleSummary,
}));

vi.mock('#lib/server/db/settings-repo.ts', () => ({
	getSettings: mockGetSettings,
	setSetting: mockSetSetting,
}));

// #2295 (EPIC #2294 ①): season-event-repo / seasonal-content-service モック削除済 (2026-05-19)

vi.mock('#lib/server/services/plan-limit-service.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/services/plan-limit-service.ts')>(
		'#lib/server/services/plan-limit-service.ts',
	);
	return {
		...actual,
		// isPaidTier は実物の純関数を使う（trial 中も有料扱いされることを保証）
	};
});

vi.mock('#lib/server/logger.ts', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('#lib/server/services/reward-redemption-service.ts', () => ({
	countPendingRedemptionsForParent: mockCountPendingRedemptionsForParent,
}));

const mod = await import('../../../src/routes/(parent)/admin/+page.server');
const load = mod.load as unknown as (event: {
	locals: App.Locals;
	parent: () => Promise<{ planTier: 'free' | 'standard' | 'family' }>;
}) => Promise<{
	showPremiumWelcome: boolean;
	children: unknown[];
	monthlySummaries: unknown;
	currentMonth: string;
	onboarding: unknown;
	pendingRedemptionCount: number;
	pendingRedemptionCountFailed: boolean;
}>;

const dismissAction = mod.actions.dismissPremiumWelcome as unknown as (event: {
	locals: App.Locals;
}) => Promise<{ dismissed?: boolean; status?: number; data?: { error?: string } }>;

function makeLocals(): App.Locals {
	return {
		context: {
			tenantId: 'tenant-1',
			licenseStatus: 'active',
			plan: 'family-monthly',
		},
	} as unknown as App.Locals;
}

function makeParent(tier: 'free' | 'standard' | 'family') {
	return async () => ({ planTier: tier });
}

describe('/admin page.server — PremiumWelcome 表示制御 (#778)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequireTenantId.mockReturnValue('tenant-1');
		mockGetAllChildren.mockResolvedValue([]);
		mockGetOnboardingProgress.mockResolvedValue({ completed: true });
		mockGetPointBalance.mockResolvedValue({ balance: 0 });
		mockGetChildStatus.mockResolvedValue({ level: 1, levelTitle: '' });
		mockGetAllChildrenSimpleSummary.mockResolvedValue(new Map());
		// #2295: mockFindActiveEvents / mockGetMemoryTicketStatus 削除済
		// デフォルトでは premium_welcome_shown は未設定（初回想定）
		mockGetSettings.mockResolvedValue({});
		// #3148: 承認待ち件数はデフォルト成功で 0 件
		mockCountPendingRedemptionsForParent.mockResolvedValue(0);
	});

	// #3148: 承認待ち件数の取得失敗を silent 非表示にしない (failure-0 と true-0 の区別)
	describe('load: pendingRedemptionCount 取得失敗の区別 (#3148)', () => {
		it('取得成功 (3 件) → count=3 / failed=false', async () => {
			mockCountPendingRedemptionsForParent.mockResolvedValue(3);
			const result = await load({ locals: makeLocals(), parent: makeParent('family') });
			expect(result.pendingRedemptionCount).toBe(3);
			expect(result.pendingRedemptionCountFailed).toBe(false);
		});

		it('取得成功 (0 件 = 承認待ちなし) → count=0 / failed=false (true-0)', async () => {
			mockCountPendingRedemptionsForParent.mockResolvedValue(0);
			const result = await load({ locals: makeLocals(), parent: makeParent('family') });
			expect(result.pendingRedemptionCount).toBe(0);
			expect(result.pendingRedemptionCountFailed).toBe(false);
		});

		it('取得失敗 (例外) → count=0 / failed=true (failure-0 を UI が区別できる)', async () => {
			mockCountPendingRedemptionsForParent.mockRejectedValue(new Error('Scan timeout'));
			const result = await load({ locals: makeLocals(), parent: makeParent('family') });
			expect(result.pendingRedemptionCount).toBe(0);
			expect(result.pendingRedemptionCountFailed).toBe(true);
		});
	});

	describe('load: showPremiumWelcome', () => {
		it('free プランでは showPremiumWelcome=false（getSettings も呼ばれない）', async () => {
			const result = await load({
				locals: makeLocals(),
				parent: makeParent('free'),
			});

			expect(result.showPremiumWelcome).toBe(false);
			// premium_welcome_shown のフェッチも発生しない（無料プランは判定不要）
			const premiumLookup = mockGetSettings.mock.calls.some(
				([keys]) => Array.isArray(keys) && keys.includes('premium_welcome_shown'),
			);
			expect(premiumLookup).toBe(false);
		});

		it('standard プラン × 未表示（settings なし） では showPremiumWelcome=true', async () => {
			mockGetSettings.mockImplementation(async (keys: string[]) => {
				if (keys.includes('premium_welcome_shown')) return {};
				return {};
			});

			const result = await load({
				locals: makeLocals(),
				parent: makeParent('standard'),
			});

			expect(result.showPremiumWelcome).toBe(true);
			expect(mockGetSettings).toHaveBeenCalledWith(['premium_welcome_shown'], 'tenant-1');
		});

		it('family プラン × 未表示 では showPremiumWelcome=true', async () => {
			mockGetSettings.mockImplementation(async (keys: string[]) => {
				if (keys.includes('premium_welcome_shown')) return {};
				return {};
			});

			const result = await load({
				locals: makeLocals(),
				parent: makeParent('family'),
			});

			expect(result.showPremiumWelcome).toBe(true);
		});

		it('standard プラン × 既に表示済（true） では showPremiumWelcome=false', async () => {
			mockGetSettings.mockImplementation(async (keys: string[]) => {
				if (keys.includes('premium_welcome_shown')) {
					return { premium_welcome_shown: 'true' };
				}
				return {};
			});

			const result = await load({
				locals: makeLocals(),
				parent: makeParent('standard'),
			});

			expect(result.showPremiumWelcome).toBe(false);
		});

		it('family プラン × 既に表示済（true） では showPremiumWelcome=false', async () => {
			mockGetSettings.mockImplementation(async (keys: string[]) => {
				if (keys.includes('premium_welcome_shown')) {
					return { premium_welcome_shown: 'true' };
				}
				return {};
			});

			const result = await load({
				locals: makeLocals(),
				parent: makeParent('family'),
			});

			expect(result.showPremiumWelcome).toBe(false);
		});

		it('standard プラン × 設定値 "false" でも showPremiumWelcome=true（"true" のみが既読フラグ）', async () => {
			mockGetSettings.mockImplementation(async (keys: string[]) => {
				if (keys.includes('premium_welcome_shown')) {
					return { premium_welcome_shown: 'false' };
				}
				return {};
			});

			const result = await load({
				locals: makeLocals(),
				parent: makeParent('standard'),
			});

			// '!== "true"' 判定なので、'false' でも未読扱い → モーダル表示
			expect(result.showPremiumWelcome).toBe(true);
		});
	});

	describe('dismissPremiumWelcome action', () => {
		it('premium_welcome_shown を "true" に書き込み { dismissed: true } を返す', async () => {
			mockSetSetting.mockResolvedValue(undefined);

			const result = await dismissAction({ locals: makeLocals() });

			expect(mockSetSetting).toHaveBeenCalledWith('premium_welcome_shown', 'true', 'tenant-1');
			expect(result.dismissed).toBe(true);
		});

		it('setSetting が失敗したら 500 を返し dismissed フラグは付かない', async () => {
			mockSetSetting.mockRejectedValue(new Error('DB エラー'));

			const result = await dismissAction({ locals: makeLocals() });

			expect(result.status).toBe(500);
			expect(result.data?.error).toBe('歓迎画面の非表示に失敗しました');
			expect(result.dismissed).toBeUndefined();
		});
	});
});
