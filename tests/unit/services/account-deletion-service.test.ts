// tests/unit/services/account-deletion-service.test.ts
// アカウント削除サービスのユニットテスト (#458)

import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- Top-level mocks ---

const mockAuthRepo = {
	findTenantById: vi.fn(),
	findTenantMembers: vi.fn(),
	findMembership: vi.fn(),
	findUserById: vi.fn(),
	findTenantInvites: vi.fn(),
	deleteMembership: vi.fn(),
	createMembership: vi.fn(),
	updateTenantOwner: vi.fn(),
	updateInviteStatus: vi.fn(),
	deleteUser: vi.fn(),
	deleteTenant: vi.fn(),
};

const mockChildRepo = {
	findAllChildren: vi.fn(),
	findChildByUserId: vi.fn(),
	deleteChild: vi.fn(),
	updateChild: vi.fn(),
};

const mockActivityRepo = {
	findActivities: vi.fn().mockResolvedValue([]),
	deleteActivity: vi.fn(),
};

const mockViewerTokenRepo = {
	findByTenant: vi.fn().mockResolvedValue([]),
	deleteById: vi.fn(),
};

const mockCloudExportRepo = {
	findByTenant: vi.fn().mockResolvedValue([]),
	deleteById: vi.fn(),
};

const mockPushSubscriptionRepo = {
	findByTenant: vi.fn().mockResolvedValue([]),
	deleteByEndpoint: vi.fn(),
};

const mockVoiceRepo = {
	deleteByChild: vi.fn(),
};

// #4327: 判定材料 (settings) の削除は fullTenantDeletion の**最終ステップ**に移り、
// 失敗を握り潰さず throw するようになったため、本 test でも実体を持たせる。
const mockSettingsRepo = {
	deleteByTenantId: vi.fn(),
	// #4338: 判定 3 キー以外の先行削除 (deferSettings 経路)
	deleteByTenantIdExcept: vi.fn(),
};

vi.mock('#lib/server/db/factory.ts', () => ({
	getRepos: () => ({
		auth: mockAuthRepo,
		child: mockChildRepo,
		activity: mockActivityRepo,
		viewerToken: mockViewerTokenRepo,
		cloudExport: mockCloudExportRepo,
		pushSubscription: mockPushSubscriptionRepo,
		voice: mockVoiceRepo,
		settings: mockSettingsRepo,
	}),
}));

vi.mock('#lib/server/logger.ts', () => ({
	logger: {
		info: vi.fn(),
		error: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
	},
}));

// #4724: 退会は **全バージョンごと物理削除**する `purgeByPrefix` を使う。
// `deleteByPrefix` (= delete marker を立てるだけ) に戻ると、バージョニング有効の S3 で
// 「完全削除」の約束より 30 日長く実体が残る。下の [#4724] test が経路を固定する。
vi.mock('#lib/server/storage.ts', () => ({
	deleteByPrefix: vi.fn().mockResolvedValue(0),
	purgeByPrefix: vi.fn().mockResolvedValue(0),
}));

vi.mock('./child-service', () => ({
	deleteChildFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('#lib/server/services/child-service.ts', () => ({
	deleteChildFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('#lib/server/services/discord-notify-service.ts', () => ({
	notifyDeletionComplete: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('#lib/server/services/email-service.ts', () => ({
	sendDeletionCompleteEmail: vi.fn().mockResolvedValue(true),
	sendMemberRemovedEmail: vi.fn().mockResolvedValue(true),
}));

// #741: Stripe subscription cancellation must run before DB deletion
// vi.hoisted is required because vi.mock factories are hoisted before top-level vars
const { mockCancelSubscription } = vi.hoisted(() => ({
	mockCancelSubscription: vi.fn().mockResolvedValue({ status: 'not_subscribed' }),
}));
vi.mock('./stripe-service', () => ({
	cancelSubscription: mockCancelSubscription,
}));
vi.mock('#lib/server/services/stripe-service.ts', () => ({
	cancelSubscription: mockCancelSubscription,
}));

// Mock Cognito client
vi.mock('@aws-sdk/client-cognito-identity-provider', () => {
	const mockSend = vi.fn().mockResolvedValue({});
	return {
		CognitoIdentityProviderClient: class {
			send = mockSend;
		},
		AdminDeleteUserCommand: class {
			constructor(public input: unknown) {}
		},
	};
});

// --- Imports (after mocks) ---

import {
	deleteChildAccount,
	deleteMemberAccount,
	deleteOwnerFullDelete,
	deleteOwnerOnlyAccount,
	getOwnerDeletionInfo,
	transferOwnershipAndLeave,
} from '#lib/server/services/account-deletion-service.ts';
import { sendDeletionCompleteEmail } from '#lib/server/services/email-service.ts';

/** #4338: 削除記録ログの文脈 (経路 + プラン)。本 test の関心外なので固定値。 */
const AUDIT = { route: 'grace-expiry', planTier: 'standard' } as const;
const TENANT_ID = 't-test-123';
const OWNER_ID = 'u-owner-123';
const PARENT_ID = 'u-parent-456';
const CHILD_USER_ID = 'u-child-789';

import { purgeByPrefix } from '#lib/server/storage.ts';

describe('account-deletion-service', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Reset env
		process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
		process.env.AWS_REGION = 'us-east-1';
		// #741: default — no subscription to cancel
		mockCancelSubscription.mockResolvedValue({ status: 'not_subscribed' });
	});

	describe('getOwnerDeletionInfo', () => {
		it('唯一のメンバーの場合 isOnlyMember = true', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);

			const info = await getOwnerDeletionInfo(TENANT_ID, OWNER_ID);

			expect(info.isOnlyMember).toBe(true);
			expect(info.otherMembers).toHaveLength(0);
		});

		it('他メンバーがいる場合 isOnlyMember = false', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
				{ userId: PARENT_ID, tenantId: TENANT_ID, role: 'parent' },
			]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: PARENT_ID,
				email: 'parent@example.com',
				displayName: 'Parent',
			});

			const info = await getOwnerDeletionInfo(TENANT_ID, OWNER_ID);

			expect(info.isOnlyMember).toBe(false);
			expect(info.otherMembers).toHaveLength(1);
			expect(info.otherMembers[0]?.userId).toBe(PARENT_ID);
			expect(info.otherMembers[0]?.email).toBe('parent@example.com');
		});
	});

	describe('Pattern 1: deleteOwnerOnlyAccount', () => {
		it('唯一のメンバーなら全データ削除', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});

			const result = await deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT);

			expect(result.success).toBe(true);
			expect(result.pattern).toBe('owner-only');
			expect(mockAuthRepo.deleteTenant).toHaveBeenCalledWith(TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(OWNER_ID);

			// #3588 ②: DSQL cutover 安全性 — membership (tenant scope) を global user 削除より先に
			// 掃除する (FK 非対応ゆえ dangling user_id 窓を作らない)。
			const deleteMembershipOrder =
				mockAuthRepo.deleteMembership.mock.invocationCallOrder[0] ?? Infinity;
			const deleteUserOrder = mockAuthRepo.deleteUser.mock.invocationCallOrder[0] ?? -Infinity;
			expect(deleteMembershipOrder).toBeLessThan(deleteUserOrder);
		});

		/**
		 * #4767 QM must: **S3 の部分失敗で退会フローを壊さない**。
		 *
		 * `purgeByPrefix` は cloud export 専用ではなく退会の 2 経路も呼ぶ。呼び出しは try/catch で
		 * 包まれておらず、直前に「削除記録の書き込み」と「サブスク解約」を終えているため、
		 * per-key の S3 エラーで throw すると**不可逆な退会が途中で壊れる** (実体は残り、DB は消えず、
		 * 顧客は解約済み)。fail-closed は `failOnPartialError` を渡す呼び出し (クラウド共有の削除)
		 * だけに閉じる — ここが opt-out されていないことを退会経路の完走で固定する。
		 */
		it('#4767: S3 が per-key エラーを返しても退会は完走する (strict を opt-in にした回帰固定)', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});
			// tolerant な既定では「消せた分の件数」が返る (throw しない)。
			// 3 件中 1 件が AccessDenied で残ったケースを模す。
			vi.mocked(purgeByPrefix).mockResolvedValueOnce(2);

			const result = await deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT);

			// 退会は完走する (途中で壊れない)
			expect(result.success).toBe(true);
			expect(mockAuthRepo.deleteTenant).toHaveBeenCalledWith(TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(OWNER_ID);
			// 退会経路は strict を渡さない (渡すと throw して上記が壊れる)
			expect(vi.mocked(purgeByPrefix)).toHaveBeenCalledWith(`tenants/${TENANT_ID}/`);
		});

		it('他メンバーがいる場合はエラー', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
				{ userId: PARENT_ID, tenantId: TENANT_ID, role: 'parent' },
			]);

			await expect(deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT)).rejects.toThrow(
				'他のメンバーが存在します',
			);
		});

		// #4507: 旧実装では削除完了メールが production 呼び出しゼロの dead code で、
		// 無料プランの退会 (猶予 0 日 = 即時物理削除) は通知 0 通でデータが消えていた。
		it('#4507: 削除完了をオーナーへ通知する', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});

			await deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT);

			expect(sendDeletionCompleteEmail).toHaveBeenCalledWith('owner@example.com');
			// 宛先は削除前に控える必要がある (削除後は users 行ごと消えて引けない)
			const resolveOrder = mockAuthRepo.findUserById.mock.invocationCallOrder[0] ?? Infinity;
			const deleteUserOrder = mockAuthRepo.deleteUser.mock.invocationCallOrder[0] ?? -Infinity;
			expect(resolveOrder).toBeLessThan(deleteUserOrder);
		});

		it('#4507: 通知の宛先が引けなくても削除は完了する', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue(null);

			const result = await deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT);

			expect(result.success).toBe(true);
			expect(sendDeletionCompleteEmail).not.toHaveBeenCalled();
		});

		// #741: Stripe subscription cancellation integration
		it('#741: DB 削除前に Stripe Subscription がキャンセルされる', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});
			mockCancelSubscription.mockResolvedValue({
				status: 'cancelled',
				subscriptionId: 'sub_test_123',
			});

			await deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT);

			expect(mockCancelSubscription).toHaveBeenCalledWith(TENANT_ID);
			// Cancel must have been called before deleteTenant
			const cancelOrder = mockCancelSubscription.mock.invocationCallOrder[0] ?? Infinity;
			const deleteTenantOrder = mockAuthRepo.deleteTenant.mock.invocationCallOrder[0] ?? -Infinity;
			expect(cancelOrder).toBeLessThan(deleteTenantOrder);
		});

		it('#741: Stripe キャンセル失敗時は DB 削除を行わない', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});
			mockCancelSubscription.mockRejectedValue(new Error('Stripe API down'));

			await expect(deleteOwnerOnlyAccount(TENANT_ID, OWNER_ID, AUDIT)).rejects.toThrow(
				'Stripe API down',
			);

			// DB は触られていない
			expect(mockAuthRepo.deleteTenant).not.toHaveBeenCalled();
			expect(mockAuthRepo.deleteUser).not.toHaveBeenCalled();
		});
	});

	describe('Pattern 2a: transferOwnershipAndLeave', () => {
		it('権限移譲 + Owner 離脱', async () => {
			mockAuthRepo.findMembership.mockResolvedValue({
				userId: PARENT_ID,
				tenantId: TENANT_ID,
				role: 'parent',
			});
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});

			const result = await transferOwnershipAndLeave(TENANT_ID, OWNER_ID, PARENT_ID);

			expect(result.success).toBe(true);
			expect(result.pattern).toBe('owner-with-transfer');
			expect(mockAuthRepo.updateTenantOwner).toHaveBeenCalledWith(TENANT_ID, PARENT_ID);
			expect(mockAuthRepo.createMembership).toHaveBeenCalledWith({
				userId: PARENT_ID,
				tenantId: TENANT_ID,
				role: 'owner',
			});
			expect(mockAuthRepo.deleteMembership).toHaveBeenCalledWith(OWNER_ID, TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(OWNER_ID);
		});

		it('移譲先が存在しない場合はエラー', async () => {
			mockAuthRepo.findMembership.mockResolvedValue(undefined);

			await expect(transferOwnershipAndLeave(TENANT_ID, OWNER_ID, 'nonexistent')).rejects.toThrow(
				'移譲先のメンバーが見つかりません',
			);
		});

		it('子供アカウントにはオーナー権限を移譲できない', async () => {
			mockAuthRepo.findMembership.mockResolvedValue({
				userId: CHILD_USER_ID,
				tenantId: TENANT_ID,
				role: 'child',
			});

			await expect(transferOwnershipAndLeave(TENANT_ID, OWNER_ID, CHILD_USER_ID)).rejects.toThrow(
				'子供アカウントにはオーナー権限を移譲できません',
			);
		});

		// #741: 移譲は新オーナーが subscription を引き継ぐため Stripe キャンセルしない
		it('#741: 移譲パターンでは Stripe Subscription をキャンセルしない', async () => {
			mockAuthRepo.findMembership.mockResolvedValue({
				userId: PARENT_ID,
				tenantId: TENANT_ID,
				role: 'parent',
			});
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: OWNER_ID,
				email: 'owner@example.com',
			});

			await transferOwnershipAndLeave(TENANT_ID, OWNER_ID, PARENT_ID);

			expect(mockCancelSubscription).not.toHaveBeenCalled();
		});
	});

	describe('Pattern 2b: deleteOwnerFullDelete', () => {
		it('Owner 全削除（他メンバー所属解除）', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
				{ userId: PARENT_ID, tenantId: TENANT_ID, role: 'parent' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findTenantById.mockResolvedValue({
				tenantId: TENANT_ID,
				name: 'テスト家族',
			});
			mockAuthRepo.findUserById.mockImplementation(async (userId: string) => {
				if (userId === OWNER_ID) return { userId: OWNER_ID, email: 'owner@example.com' };
				if (userId === PARENT_ID) return { userId: PARENT_ID, email: 'parent@example.com' };
				return undefined;
			});

			const result = await deleteOwnerFullDelete(TENANT_ID, OWNER_ID, AUDIT);

			expect(result.success).toBe(true);
			expect(result.pattern).toBe('owner-full-delete');
			expect(result.unaffiliatedMembers).toContain(PARENT_ID);
			expect(mockAuthRepo.deleteTenant).toHaveBeenCalledWith(TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(OWNER_ID);
		});

		// #741: Stripe subscription cancellation integration
		it('#741: Stripe キャンセル失敗時は DB 削除を行わない', async () => {
			mockAuthRepo.findTenantMembers.mockResolvedValue([
				{ userId: OWNER_ID, tenantId: TENANT_ID, role: 'owner' },
				{ userId: PARENT_ID, tenantId: TENANT_ID, role: 'parent' },
			]);
			mockChildRepo.findAllChildren.mockResolvedValue([]);
			mockAuthRepo.findTenantInvites.mockResolvedValue([]);
			mockAuthRepo.findTenantById.mockResolvedValue({
				tenantId: TENANT_ID,
				name: 'テスト家族',
			});
			mockAuthRepo.findUserById.mockImplementation(async (userId: string) => {
				if (userId === OWNER_ID) return { userId: OWNER_ID, email: 'owner@example.com' };
				if (userId === PARENT_ID) return { userId: PARENT_ID, email: 'parent@example.com' };
				return undefined;
			});
			mockCancelSubscription.mockRejectedValue(new Error('Stripe timeout'));

			await expect(deleteOwnerFullDelete(TENANT_ID, OWNER_ID, AUDIT)).rejects.toThrow(
				'Stripe timeout',
			);

			// DB は触られていない
			expect(mockAuthRepo.deleteTenant).not.toHaveBeenCalled();
			expect(mockAuthRepo.deleteUser).not.toHaveBeenCalled();
		});
	});

	describe('Pattern 3: deleteChildAccount', () => {
		it('子供アカウント削除', async () => {
			mockChildRepo.findChildByUserId.mockResolvedValue({
				id: '1',
				nickname: 'たろう',
				userId: CHILD_USER_ID,
			});
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: CHILD_USER_ID,
				email: 'child@example.com',
			});

			const result = await deleteChildAccount(TENANT_ID, CHILD_USER_ID);

			expect(result.success).toBe(true);
			expect(result.pattern).toBe('child');
			expect(mockChildRepo.updateChild).toHaveBeenCalledWith('1', { userId: null }, TENANT_ID);
			expect(mockAuthRepo.deleteMembership).toHaveBeenCalledWith(CHILD_USER_ID, TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(CHILD_USER_ID);
		});

		it('子供レコードがない場合もアカウントは削除', async () => {
			mockChildRepo.findChildByUserId.mockResolvedValue(undefined);
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: CHILD_USER_ID,
				email: 'child@example.com',
			});

			const result = await deleteChildAccount(TENANT_ID, CHILD_USER_ID);

			expect(result.success).toBe(true);
			expect(mockChildRepo.updateChild).not.toHaveBeenCalled();
			expect(mockAuthRepo.deleteMembership).toHaveBeenCalledWith(CHILD_USER_ID, TENANT_ID);
		});
	});

	describe('Pattern 4: deleteMemberAccount', () => {
		it('メンバーアカウント削除', async () => {
			mockAuthRepo.findUserById.mockResolvedValue({
				userId: PARENT_ID,
				email: 'parent@example.com',
			});

			const result = await deleteMemberAccount(TENANT_ID, PARENT_ID);

			expect(result.success).toBe(true);
			expect(result.pattern).toBe('member');
			expect(mockAuthRepo.deleteMembership).toHaveBeenCalledWith(PARENT_ID, TENANT_ID);
			expect(mockAuthRepo.deleteUser).toHaveBeenCalledWith(PARENT_ID);
		});
	});
});
