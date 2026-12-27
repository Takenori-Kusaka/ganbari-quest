// Demo IAuthRepo implementation
// ADR-0048 §決定 §2: stateless Fake (read) + Stub (write) hybrid.
// Demo Lambda は AnonymousAuthProvider 経由で認証なし、ユーザ / テナント情報は dummy のみ返す。

import { SUBSCRIPTION_PLAN } from '#lib/domain/constants/subscription-plan.ts';
import { SUBSCRIPTION_STATUS } from '#lib/domain/constants/subscription-status.ts';
import type {
	AuthUser,
	ConsentRecord,
	CreateInviteInput,
	CreateMembershipInput,
	CreateTenantInput,
	CreateUserInput,
	Invite,
	Membership,
	RecordConsentInput,
	Tenant,
} from '#lib/server/auth/entities.ts';
import type { IAuthRepo } from '../interfaces/auth-repo.interface';

const DEMO_TENANT_ID = 'demo';
const DEMO_NOW = '2026-03-27T09:00:00.000Z';

// ---------- User ----------

export async function findUserByEmail(_email: string): Promise<AuthUser | undefined> {
	return undefined;
}

export async function findUserById(_userId: string): Promise<AuthUser | undefined> {
	return undefined;
}

export async function createUser(input: CreateUserInput): Promise<AuthUser> {
	return {
		userId: 'demo-user',
		email: input.email,
		provider: input.provider,
		displayName: input.displayName,
		createdAt: DEMO_NOW,
		updatedAt: DEMO_NOW,
	};
}

export async function deleteUser(_userId: string): Promise<void> {
	// Stub: no-op
}

// ---------- Tenant ----------

export async function findTenantById(tenantId: string): Promise<Tenant | undefined> {
	if (tenantId !== DEMO_TENANT_ID) return undefined;
	return {
		tenantId: DEMO_TENANT_ID,
		name: 'がんばり家 (デモ)',
		ownerId: 'demo-owner',
		status: SUBSCRIPTION_STATUS.ACTIVE,
		plan: SUBSCRIPTION_PLAN.FAMILY_MONTHLY,
		// #1601: 最終活動時刻
		lastActiveAt: DEMO_NOW,
		createdAt: DEMO_NOW,
		updatedAt: DEMO_NOW,
	};
}

export async function findTenantByStripeCustomerId(
	_stripeCustomerId: string,
): Promise<Tenant | undefined> {
	return undefined;
}

export async function listAllTenants(): Promise<Tenant[]> {
	const demo = await findTenantById(DEMO_TENANT_ID);
	return demo ? [demo] : [];
}

export async function createTenant(input: CreateTenantInput): Promise<Tenant> {
	return {
		tenantId: DEMO_TENANT_ID,
		name: input.name,
		ownerId: input.ownerId,
		status: SUBSCRIPTION_STATUS.ACTIVE,
		createdAt: DEMO_NOW,
		updatedAt: DEMO_NOW,
	};
}

export async function updateTenantStatus(
	_tenantId: string,
	_status: Tenant['status'],
): Promise<void> {
	// Stub: no-op
}

// #3982: 引数型を interface から導出する。インラインで再宣言すると、`IAuthRepo` の
// method shorthand 記法によりパラメータが bivariant になり、**狭めても型エラーにならない**
// (実測: `string | null` → `string` に戻しても svelte-check 0 errors。末尾の
// `_typecheck: IAuthRepo` でも検出できない)。導出にすれば乖離自体が表現不能になる。
export async function updateTenantStripe(
	_tenantId: string,
	_data: Parameters<IAuthRepo['updateTenantStripe']>[1],
): Promise<void> {
	// Stub: no-op
}

export async function updateTenantOwner(_tenantId: string, _newOwnerId: string): Promise<void> {
	// Stub: no-op
}

export async function updateTenantLastActiveAt(
	_tenantId: string,
	_lastActiveAt: string,
): Promise<void> {
	// Stub: no-op (Lambda stateless, mutable state は持たない — ADR-0048 §決定 §2)
}

export async function deleteTenant(_tenantId: string): Promise<void> {
	// Stub: no-op
}

// ---------- Membership ----------

export async function findMembership(
	userId: string,
	tenantId: string,
): Promise<Membership | undefined> {
	if (tenantId !== DEMO_TENANT_ID) return undefined;
	return {
		userId,
		tenantId: DEMO_TENANT_ID,
		role: 'owner',
		joinedAt: DEMO_NOW,
	};
}

export async function findUserTenants(userId: string): Promise<Membership[]> {
	return [
		{
			userId,
			tenantId: DEMO_TENANT_ID,
			role: 'owner',
			joinedAt: DEMO_NOW,
		},
	];
}

export async function findTenantMembers(tenantId: string): Promise<Membership[]> {
	if (tenantId !== DEMO_TENANT_ID) return [];
	return [
		{
			userId: 'demo-owner',
			tenantId: DEMO_TENANT_ID,
			role: 'owner',
			joinedAt: DEMO_NOW,
		},
	];
}

export async function createMembership(input: CreateMembershipInput): Promise<Membership> {
	return {
		userId: input.userId,
		tenantId: input.tenantId,
		role: input.role,
		joinedAt: DEMO_NOW,
		invitedBy: input.invitedBy,
	};
}

export async function deleteMembership(_userId: string, _tenantId: string): Promise<void> {
	// Stub: no-op
}

// ---------- Invite ----------

export async function createInvite(input: CreateInviteInput): Promise<Invite> {
	const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
	return {
		inviteId: 'DEMO-INVITE-ID',
		inviteCode: 'DEMO-INVITE',
		tenantId: input.tenantId,
		invitedBy: input.invitedBy,
		role: input.role,
		childId: input.childId,
		status: 'pending',
		createdAt: DEMO_NOW,
		expiresAt,
	};
}

export async function findInviteByCode(_inviteCode: string): Promise<Invite | undefined> {
	return undefined;
}

export async function updateInviteStatus(
	_inviteId: string,
	_tenantId: string,
	_status: Invite['status'],
	_acceptedBy?: string,
): Promise<void> {
	// Stub: no-op (#3585: 管理鍵は inviteId、#3588: tenant scope 引数)
}

// #4039: 受諾は単一 txn の acceptInviteTransactional に一本化した。demo backend は invite を
// 永続しない (findInviteByCode が常に undefined) ため、受諾可能な invite は存在しない。
// service 層はここへ到達しないが、到達しても「無効な招待」として確定失敗を返す (fail-closed)。
export const acceptInviteTransactional: IAuthRepo['acceptInviteTransactional'] = async () => ({
	ok: false,
	reason: 'INVALID_OR_EXPIRED',
});

export async function findTenantInvites(_tenantId: string): Promise<Invite[]> {
	return [];
}

export async function deleteInvite(_inviteId: string, _tenantId: string): Promise<void> {
	// Stub: no-op (#3585: 管理鍵は inviteId)
}

// ---------- Consent ----------

export async function recordConsent(input: RecordConsentInput): Promise<ConsentRecord> {
	return {
		tenantId: input.tenantId,
		userId: input.userId,
		type: input.type,
		version: input.version,
		consentedAt: DEMO_NOW,
		ipAddress: input.ipAddress,
		userAgent: input.userAgent,
	};
}

export async function findLatestConsent(
	_tenantId: string,
	_type: ConsentRecord['type'],
): Promise<ConsentRecord | undefined> {
	return undefined;
}

export async function findAllConsents(_tenantId: string): Promise<ConsentRecord[]> {
	return [];
}

// Type-check: 全 method が IAuthRepo を満たすことを確認
const _typecheck: IAuthRepo = {
	findUserByEmail,
	findUserById,
	createUser,
	deleteUser,
	findTenantById,
	findTenantByStripeCustomerId,
	listAllTenants,
	createTenant,
	updateTenantStatus,
	updateTenantStripe,
	updateTenantOwner,
	updateTenantLastActiveAt,
	deleteTenant,
	findMembership,
	findUserTenants,
	findTenantMembers,
	createMembership,
	deleteMembership,
	createInvite,
	findInviteByCode,
	updateInviteStatus,
	acceptInviteTransactional,
	findTenantInvites,
	deleteInvite,
	recordConsent,
	findLatestConsent,
	findAllConsents,
};
void _typecheck;
