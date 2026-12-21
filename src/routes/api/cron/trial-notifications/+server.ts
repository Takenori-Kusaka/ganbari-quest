// POST /api/cron/trial-notifications — トライアル終了通知 cron (#737)
//
// EventBridge (Scheduled Rule) から日次で呼び出される想定。
// 認証は x-cron-secret ヘッダで行う（verifyCronAuth 共通ヘルパー）。
//
// 使い方:
//   POST /api/cron/trial-notifications
//   x-cron-secret: <CRON_SECRET>
//   Body (任意): { "tenantIds": ["tenant-1", ...] }
//
// tenantIds を省略した場合はアクティブなトライアルを持つ全テナントを対象にする。

import { json } from '@sveltejs/kit';
import { verifyCronAuth } from '#lib/server/auth/cron-auth.ts';
import { getRepos } from '#lib/server/db/factory.ts';
import { logger } from '#lib/server/logger.ts';
import { processTrialNotifications } from '#lib/server/services/trial-notification-service.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const authError = verifyCronAuth(request);
	if (authError) return authError;

	logger.info('[trial-notifications] endpoint started', {
		service: 'trial-notifications',
	});

	try {
		const body = (await request.json().catch(() => ({}))) as {
			tenantIds?: string[];
		};

		let tenantIds: string[] = body.tenantIds ?? [];

		// tenantIds が指定されなかった場合、アクティブなトライアルを持つテナントを取得
		if (tenantIds.length === 0) {
			const repos = getRepos();
			const activeTrials = await repos.trialHistory.findActiveTrials();
			tenantIds = activeTrials.map((t: { tenantId: string }) => t.tenantId);
		}

		const result = await processTrialNotifications(tenantIds);

		logger.info('[trial-notifications] endpoint completed', {
			service: 'trial-notifications',
			context: { ...result, totalTenants: tenantIds.length },
		});

		return json({
			ok: true,
			totalTenants: tenantIds.length,
			...result,
		});
	} catch (e) {
		logger.error('[trial-notifications] cron failed', {
			service: 'trial-notifications',
			error: e instanceof Error ? e.message : String(e),
			stack: e instanceof Error ? e.stack : undefined,
		});
		// #4867 adversarial: cron の response body は `infra/lambda/cron-dispatcher` が
		// 先頭 200 文字を `console.log` するので、生の message を返すと **CloudWatch に出る**
		// (log group が app 側から dispatcher 側へ移るだけ)。ADR-0062 §2 の
		// 「`err.message` をそのままレスポンスに載せない」もこれを禁じている。
		// 原因は上の logger.error に残し、レスポンスは固定文言にする
		// (この endpoint の呼び手は cron dispatcher だけで人間向け UI は無い)。
		return json({ ok: false, error: 'trial notifications failed' }, { status: 500 });
	}
};
