// 営業レポート: 前日 (JST) の件数だけを出し、顧客を特定できる値を載せないこと。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OPS_LABELS } from '../../../src/lib/domain/labels';
import {
	formatSalesReportText,
	getSalesReport,
	hasSalesActivity,
} from '../../../src/lib/server/services/sales-report-service';

const repos = vi.hoisted(() => ({
	auth: { listAllTenants: vi.fn() },
	trialHistory: { findActiveTrials: vi.fn() },
	cancellationReason: { aggregateRecent: vi.fn() },
}));
vi.mock('#lib/server/db/factory.ts', () => ({ getRepos: () => repos }));
vi.mock('#lib/server/stripe/client.ts', () => ({
	isStripeEnabled: () => false,
	getStripeClient: vi.fn(),
}));

const tenant = (id: string, createdAt: string) => ({
	tenantId: id,
	name: '秘密の家族名',
	ownerId: 'owner-secret',
	status: 'active',
	createdAt,
	updatedAt: createdAt,
});

describe('sales-report-service', () => {
	beforeEach(() => {
		repos.auth.listAllTenants.mockResolvedValue([
			tenant('tenant-secret-1', '2026-12-25T14:59:59.000Z'), // JST 12/25 23:59
			tenant('tenant-secret-2', '2026-12-25T15:00:00.000Z'), // JST 12/26 00:00
			tenant('tenant-secret-3', '2026-12-26T14:59:59.000Z'), // JST 12/26 23:59
			tenant('tenant-secret-4', '2026-12-26T15:00:00.000Z'), // JST 12/27 00:00
		]);
		repos.trialHistory.findActiveTrials.mockResolvedValue([
			{ tenantId: 'tenant-secret-2', startDate: '2026-12-26' },
			{ tenantId: 'tenant-secret-1', startDate: '2026-12-25' },
		]);
		repos.cancellationReason.aggregateRecent.mockResolvedValue({ total: 0, breakdown: [] });
	});

	it('JST の暦日で新規登録と無料体験の開始を数える', async () => {
		const report = await getSalesReport('2026-12-26');
		expect(report.newTenants).toBe(2);
		expect(report.trialsStarted).toBe(1);
		expect(hasSalesActivity(report)).toBe(true);
	});

	it('動きが無い日は送信対象にしない', async () => {
		expect(hasSalesActivity(await getSalesReport('2026-12-20'))).toBe(false);
	});

	it('本文は件数だけで、顧客を特定できる値を含まない', async () => {
		const text = formatSalesReportText(await getSalesReport('2026-12-26'));
		expect(text).toContain(OPS_LABELS.salesReportNewTenants(2));
		expect(text).toContain(OPS_LABELS.salesReportTrialsStarted(1));
		expect(text).not.toMatch(/secret|秘密の家族名/);
	});
});
