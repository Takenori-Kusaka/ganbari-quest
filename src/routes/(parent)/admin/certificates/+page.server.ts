import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { getCertificatesForChild } from '#lib/server/services/certificate-service.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import { isPaidTier, resolveFullPlanTier } from '#lib/server/services/plan-limit-service.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const tenantId = requireTenantId(locals);
	const children = await getAllChildren(tenantId);

	const [childrenWithCerts, isPremium] = await Promise.all([
		Promise.all(
			children.map(async (child) => {
				const certificates = await getCertificatesForChild(child.id, tenantId);
				return {
					id: child.id,
					nickname: child.nickname,
					certificates,
				};
			}),
		),
		resolveFullPlanTier(
			tenantId,
			locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
			locals.context?.plan,
		).then(isPaidTier),
	]);

	return { children: childrenWithCerts, isPremium };
};
