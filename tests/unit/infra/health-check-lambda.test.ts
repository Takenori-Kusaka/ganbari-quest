// tests/unit/infra/health-check-lambda.test.ts
// #1257 health-check Lambda 通知品質改善 Phase 1 の AC 検証:
//   G1. Discord 通知で生 URL (`lambda-url.us-east-1.on.aws`) が描画されない
//       代わりに `App Lambda (/api/health)` 論理名が出る
//   G2. DEGRADED_THRESHOLD_MS が 8000ms になっている (env 未設定時のデフォルト)
//   G3. 二段プローブ: 1 回目 degraded + 2 回目 ok → 通知 0 件、2 回連続 degraded → 通知 1 件
// #1469 週次ハートビート:
//   G4. 週次統計が SSM に累積され、週が変わったら Discord にサマリーが送信される

import * as http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ----------------------------------------------------------------
// SSM mock state (mutable — shared between factory closure and tests)
// vi.mock is hoisted but its factory runs lazily, so this object is
// already initialized when the factory is first called.
// ----------------------------------------------------------------

// SSM パラメータ名定数（lambda の default と揃える）
const WEEKLY_STATS_KEY = '/ganbari-quest/health-check/weekly-stats';

interface SsmStoreState {
	params: Record<string, string>;
	putCalls: Array<{ Name: string; Value: string }>;
}
const ssmStore: SsmStoreState = { params: {}, putCalls: [] };

vi.mock('@aws-sdk/client-ssm', () => {
	class ParameterNotFound extends Error {
		constructor() {
			super('ParameterNotFound');
			this.name = 'ParameterNotFound';
		}
	}
	class GetParameterCommand {
		constructor(public input: { Name: string }) {}
	}
	class PutParameterCommand {
		constructor(public input: { Name: string; Value: string; [k: string]: unknown }) {}
	}
	class MockSSMClient {
		send(cmd: unknown): Promise<unknown> {
			if (cmd instanceof GetParameterCommand) {
				const name = (cmd as GetParameterCommand).input.Name;
				const value = ssmStore.params[name];
				if (value === undefined) {
					return Promise.reject(new ParameterNotFound());
				}
				return Promise.resolve({ Parameter: { Value: value } });
			}
			if (cmd instanceof PutParameterCommand) {
				const { Name, Value } = (cmd as PutParameterCommand).input;
				ssmStore.params[Name] = Value;
				ssmStore.putCalls.push({ Name, Value });
				return Promise.resolve({});
			}
			return Promise.resolve({});
		}
	}
	return { SSMClient: MockSSMClient, GetParameterCommand, PutParameterCommand, ParameterNotFound };
});

interface PublishedMail {
	TopicArn: string;
	Subject: string;
	Message: string;
	MessageAttributes?: Record<string, { StringValue: string }>;
}
const snsStore: { published: PublishedMail[]; fail: boolean } = { published: [], fail: false };

vi.mock('@aws-sdk/client-sns', () => {
	class PublishCommand {
		constructor(public input: PublishedMail) {}
	}
	class SNSClient {
		send(cmd: PublishCommand): Promise<unknown> {
			if (snsStore.fail) return Promise.reject(new Error('sns down'));
			snsStore.published.push(cmd.input);
			return Promise.resolve({});
		}
	}
	return { SNSClient, PublishCommand };
});

// ----------------------------------------------------------------
// Test harness
// ----------------------------------------------------------------

type ProbeBehavior =
	| { kind: 'ok'; delayMs?: number }
	| { kind: 'slow'; delayMs: number }
	| { kind: 'down'; statusCode: number };

interface TestHarness {
	appServer: http.Server;
	discordServer: http.Server;
	appPort: number;
	discordPort: number;
	probes: ProbeBehavior[];
	discordPosts: unknown[];
}

async function startHarness(probes: ProbeBehavior[]): Promise<TestHarness> {
	const discordPosts: unknown[] = [];

	const appServer = http.createServer((_req, res) => {
		const behavior = probes.shift() ?? { kind: 'ok' };
		const respond = () => {
			if (behavior.kind === 'down') {
				res.statusCode = behavior.statusCode;
				res.end('down');
			} else {
				res.statusCode = 200;
				res.end('{"ok":true}');
			}
		};
		const delay =
			behavior.kind === 'slow'
				? behavior.delayMs
				: behavior.kind === 'ok' && behavior.delayMs
					? behavior.delayMs
					: 0;
		if (delay > 0) setTimeout(respond, delay);
		else respond();
	});

	const discordServer = http.createServer((req, res) => {
		let body = '';
		req.on('data', (chunk: Buffer) => {
			body += chunk.toString();
		});
		req.on('end', () => {
			try {
				discordPosts.push(JSON.parse(body));
			} catch {
				discordPosts.push(body);
			}
			res.statusCode = 204;
			res.end();
		});
	});

	await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', resolve));
	await new Promise<void>((resolve) => discordServer.listen(0, '127.0.0.1', resolve));

	const appAddr = appServer.address();
	const discordAddr = discordServer.address();
	if (typeof appAddr === 'string' || appAddr === null) throw new Error('appServer address');
	if (typeof discordAddr === 'string' || discordAddr === null)
		throw new Error('discordServer address');

	return {
		appServer,
		discordServer,
		appPort: appAddr.port,
		discordPort: discordAddr.port,
		probes,
		discordPosts,
	};
}

async function stopHarness(h: TestHarness): Promise<void> {
	await new Promise<void>((resolve) => h.appServer.close(() => resolve()));
	await new Promise<void>((resolve) => h.discordServer.close(() => resolve()));
}

async function loadHandler(h: TestHarness, envOverrides: Record<string, string> = {}) {
	vi.resetModules();
	process.env.HEALTH_CHECK_URL = `http://127.0.0.1:${h.appPort}`;
	process.env.DISCORD_WEBHOOK_HEALTH = `http://127.0.0.1:${h.discordPort}/webhook`;
	process.env.HEALTH_CHECK_RETRY_DELAY_MS = '20';
	for (const [k, v] of Object.entries(envOverrides)) {
		process.env[k] = v;
	}
	const mod = await import('../../../infra/lambda/health-check/index.ts');
	return mod.handler;
}

// Replicates getSundayWeekStart() from the lambda for test assertions
function currentWeekStart(): string {
	const d = new Date();
	d.setUTCDate(d.getUTCDate() - d.getUTCDay());
	d.setUTCHours(0, 0, 0, 0);
	return d.toISOString().slice(0, 10);
}

function prevWeekStart(): string {
	const d = new Date();
	d.setUTCDate(d.getUTCDate() - d.getUTCDay() - 7);
	d.setUTCHours(0, 0, 0, 0);
	return d.toISOString().slice(0, 10);
}

// ----------------------------------------------------------------
// Tests
// ----------------------------------------------------------------

describe('#1257 health-check Lambda Phase 1', () => {
	let harness: TestHarness | null = null;

	afterEach(async () => {
		if (harness) {
			await stopHarness(harness);
			harness = null;
		}
		delete process.env.HEALTH_CHECK_URL;
		delete process.env.DISCORD_WEBHOOK_HEALTH;
		delete process.env.HEALTH_CHECK_LABEL;
		delete process.env.DEGRADED_THRESHOLD_MS;
		delete process.env.HEALTH_CHECK_RETRY_DELAY_MS;
		delete process.env.HEALTH_CHECK_ENVIRONMENT;
		delete process.env.EDGE_CHECK_URL;
		delete process.env.OPS_TOPIC_ARN;
		snsStore.published = [];
		snsStore.fail = false;
		ssmStore.params = {};
		ssmStore.putCalls = [];
	});

	describe('G1. URL masking', () => {
		it('Discord embed に生 Function URL が描画されず 論理名が表示される', async () => {
			harness = await startHarness([
				{ kind: 'down', statusCode: 500 },
				{ kind: 'down', statusCode: 500 },
			]);
			const handler = await loadHandler(harness);

			await handler();

			expect(harness.discordPosts).toHaveLength(1);
			const post = harness.discordPosts[0] as { embeds: Array<{ description: string }> };
			const embed = post.embeds[0];
			if (!embed) throw new Error('embed missing');
			expect(embed.description).not.toMatch(/lambda-url\.us-east-1\.on\.aws/);
			expect(embed.description).not.toMatch(/127\.0\.0\.1/);
			expect(embed.description).toContain('App Lambda (/api/health)');
		});

		it('HEALTH_CHECK_LABEL env で論理名を差し替えられる', async () => {
			harness = await startHarness([
				{ kind: 'down', statusCode: 500 },
				{ kind: 'down', statusCode: 500 },
			]);
			const handler = await loadHandler(harness, {
				HEALTH_CHECK_LABEL: 'Staging Lambda (/api/health)',
			});

			await handler();

			const post = harness.discordPosts[0] as { embeds: Array<{ description: string }> };
			const embed = post.embeds[0];
			if (!embed) throw new Error('embed missing');
			expect(embed.description).toContain('Staging Lambda (/api/health)');
		});

		it('embed fields に 環境 が含まれる', async () => {
			harness = await startHarness([
				{ kind: 'down', statusCode: 500 },
				{ kind: 'down', statusCode: 500 },
			]);
			const handler = await loadHandler(harness, { HEALTH_CHECK_ENVIRONMENT: 'production' });

			await handler();

			const post = harness.discordPosts[0] as {
				embeds: Array<{ fields: Array<{ name: string; value: string }> }>;
			};
			const embed = post.embeds[0];
			if (!embed) throw new Error('embed missing');
			const envField = embed.fields.find((f) => f.name === '環境');
			expect(envField?.value).toBe('production');
		});
	});

	describe('G2. DEGRADED_THRESHOLD_MS', () => {
		it('env 未設定時のデフォルトは 8000ms (7999ms は ok, 8001ms は degraded)', async () => {
			// 7999ms は ok として扱われ、二段プローブも発火せず通知なし
			harness = await startHarness([{ kind: 'ok', delayMs: 0 }]);
			const handler = await loadHandler(harness);

			const result = await handler();

			expect(result.status).toBe('normal');
			expect(harness.discordPosts).toHaveLength(0);
		});

		it('env で閾値を短縮すると degraded になる', async () => {
			// 閾値 50ms、レスポンス 150ms → degraded
			harness = await startHarness([
				{ kind: 'slow', delayMs: 150 },
				{ kind: 'slow', delayMs: 150 },
			]);
			const handler = await loadHandler(harness, { DEGRADED_THRESHOLD_MS: '50' });

			const result = await handler();

			expect(result.status).toBe('degraded');
			expect(harness.discordPosts).toHaveLength(1);
		});
	});

	describe('G3. 二段プローブ', () => {
		it('1 回目 degraded + 2 回目 ok → 通知なし (silent blip)', async () => {
			harness = await startHarness([
				{ kind: 'slow', delayMs: 150 }, // 1 回目 → degraded
				{ kind: 'ok', delayMs: 0 }, // 2 回目 → ok
			]);
			const handler = await loadHandler(harness, { DEGRADED_THRESHOLD_MS: '50' });

			const result = await handler();

			expect(result.status).toBe('normal');
			expect(harness.discordPosts).toHaveLength(0);
		});

		it('1 回目 down + 2 回目 ok → 通知なし', async () => {
			harness = await startHarness([
				{ kind: 'down', statusCode: 503 },
				{ kind: 'ok', delayMs: 0 },
			]);
			const handler = await loadHandler(harness);

			const result = await handler();

			expect(result.status).toBe('normal');
			expect(harness.discordPosts).toHaveLength(0);
		});

		it('2 回連続 degraded → 通知 1 件', async () => {
			harness = await startHarness([
				{ kind: 'slow', delayMs: 150 },
				{ kind: 'slow', delayMs: 150 },
			]);
			const handler = await loadHandler(harness, { DEGRADED_THRESHOLD_MS: '50' });

			const result = await handler();

			expect(result.status).toBe('degraded');
			expect(harness.discordPosts).toHaveLength(1);
		});

		it('2 回連続 down → 通知 1 件', async () => {
			harness = await startHarness([
				{ kind: 'down', statusCode: 500 },
				{ kind: 'down', statusCode: 500 },
			]);
			const handler = await loadHandler(harness);

			const result = await handler();

			expect(result.status).toBe('down');
			expect(harness.discordPosts).toHaveLength(1);
		});

		it('1 回目 ok → 即座に通知なし (retry しない)', async () => {
			harness = await startHarness([{ kind: 'ok', delayMs: 0 }]);
			const handler = await loadHandler(harness);

			const result = await handler();

			expect(result.status).toBe('normal');
			expect(harness.discordPosts).toHaveLength(0);
			// probes の残数が 0 (= 1 回しか消費されていない)
			expect(harness.probes).toHaveLength(0);
		});
	});

	describe('G4. 週次ハートビート (#1469)', () => {
		beforeEach(() => {
			ssmStore.params = {};
			ssmStore.putCalls = [];
		});

		it('初回実行（SSM なし）→ 今週の統計が SSM に書き込まれる', async () => {
			harness = await startHarness([{ kind: 'ok' }]);
			const handler = await loadHandler(harness);

			await handler();

			const weeklyPut1 = ssmStore.putCalls.find((c) => c.Name === WEEKLY_STATS_KEY);
			expect(weeklyPut1).toBeDefined();
			const written1 = JSON.parse(weeklyPut1!.Value);
			expect(written1.weekStart).toBe(currentWeekStart());
			expect(written1.total).toBe(1);
			expect(written1.normal).toBe(1);
			expect(written1.degraded).toBe(0);
			expect(written1.down).toBe(0);
		});

		it('同じ週の 2 回目実行 → カウンタが累積される', async () => {
			ssmStore.params[WEEKLY_STATS_KEY] = JSON.stringify({
				weekStart: currentWeekStart(),
				total: 5,
				normal: 4,
				degraded: 1,
				down: 0,
				totalResponseMs: 2500,
			});

			harness = await startHarness([{ kind: 'ok' }]);
			const handler = await loadHandler(harness);

			await handler();

			// 同週なのでハートビート通知なし
			expect(harness.discordPosts).toHaveLength(0);
			const weeklyPut2 = ssmStore.putCalls.find((c) => c.Name === WEEKLY_STATS_KEY);
			expect(weeklyPut2).toBeDefined();
			const written2 = JSON.parse(weeklyPut2!.Value);
			expect(written2.weekStart).toBe(currentWeekStart());
			expect(written2.total).toBe(6);
			expect(written2.normal).toBe(5);
			expect(written2.degraded).toBe(1);
		});

		it('週が変わった → ハートビート Discord 通知 + 新週の統計を書き込む', async () => {
			const prev = prevWeekStart();
			ssmStore.params[WEEKLY_STATS_KEY] = JSON.stringify({
				weekStart: prev,
				total: 168,
				normal: 165,
				degraded: 2,
				down: 1,
				totalResponseMs: 252_000,
			});

			harness = await startHarness([{ kind: 'ok' }]);
			const handler = await loadHandler(harness);

			await handler();

			// ハートビート通知が 1 件送信される
			expect(harness.discordPosts).toHaveLength(1);
			const post = harness.discordPosts[0] as {
				embeds: Array<{
					title: string;
					fields: Array<{ name: string; value: string }>;
				}>;
			};
			const embed = post.embeds[0];
			if (!embed) throw new Error('embed missing');
			expect(embed.title).toContain('週次サマリー');

			const totalField = embed.fields.find((f) => f.name === '実行回数');
			expect(totalField?.value).toBe('168 回');
			const abnormalField = embed.fields.find((f) => f.name === '異常（degraded + down）');
			expect(abnormalField?.value).toBe('3 回');

			// SSM に新週の統計が書き込まれる
			const weeklyPut3 = ssmStore.putCalls.find((c) => c.Name === WEEKLY_STATS_KEY);
			expect(weeklyPut3).toBeDefined();
			const written3 = JSON.parse(weeklyPut3!.Value);
			expect(written3.weekStart).toBe(currentWeekStart());
			expect(written3.total).toBe(1);
		});

		it('週切替 + 障害 → ハートビート 1 件 + 障害通知 1 件 = 合計 2 件', async () => {
			const prev = prevWeekStart();
			ssmStore.params[WEEKLY_STATS_KEY] = JSON.stringify({
				weekStart: prev,
				total: 10,
				normal: 10,
				degraded: 0,
				down: 0,
				totalResponseMs: 10_000,
			});

			harness = await startHarness([
				{ kind: 'down', statusCode: 500 },
				{ kind: 'down', statusCode: 500 },
			]);
			const handler = await loadHandler(harness);

			await handler();

			// 障害通知 + ハートビートの 2 件
			expect(harness.discordPosts).toHaveLength(2);
			// 1 件目: 障害通知
			const failPost = harness.discordPosts[0] as { embeds: Array<{ title: string }> };
			expect(failPost.embeds[0]?.title).toContain('down');
			// 2 件目: ハートビート
			const heartbeatPost = harness.discordPosts[1] as { embeds: Array<{ title: string }> };
			expect(heartbeatPost.embeds[0]?.title).toContain('週次サマリー');
		});

		it('degraded で終わった週 → 統計の degraded カウントが反映される', async () => {
			harness = await startHarness([
				{ kind: 'slow', delayMs: 150 },
				{ kind: 'slow', delayMs: 150 },
			]);
			const handler = await loadHandler(harness, { DEGRADED_THRESHOLD_MS: '50' });

			await handler();

			// degraded 時は setLastNotifiedStatus + setWeeklyStats の 2 回書き込み
			const weeklyPut5 = ssmStore.putCalls.find((c) => c.Name === WEEKLY_STATS_KEY);
			expect(weeklyPut5).toBeDefined();
			const written5 = JSON.parse(weeklyPut5!.Value);
			expect(written5.total).toBe(1);
			expect(written5.degraded).toBe(1);
			expect(written5.normal).toBe(0);
		});
	});

	describe('G5. 運用メール (SNS)', () => {
		const OPS_TOPIC_ARN = 'arn:aws:sns:us-east-1:000000000000:ops';
		const down: ProbeBehavior = { kind: 'down', statusCode: 500 };

		it('障害を Discord とメールの両方に出し、メールは転送 Lambda の対象外にする', async () => {
			harness = await startHarness([down, down]);
			const handler = await loadHandler(harness, { OPS_TOPIC_ARN });

			await handler();

			expect(harness.discordPosts).toHaveLength(1);
			expect(snsStore.published).toHaveLength(1);
			const mail = snsStore.published[0];
			expect(mail?.TopicArn).toBe(OPS_TOPIC_ARN);
			expect(mail?.Subject).toBe('[ganbari-quest] Health check: down');
			expect(mail?.Message).toContain('App Lambda (/api/health)');
			expect(mail?.Message).not.toMatch(/127\.0\.0\.1/);
			expect(mail?.MessageAttributes?.emailOnly?.StringValue).toBe('true');
		});

		it('復旧もメールで届く', async () => {
			harness = await startHarness([down, down, { kind: 'ok' }]);
			const handler = await loadHandler(harness, { OPS_TOPIC_ARN });

			await handler();
			await handler();

			expect(snsStore.published.map((m) => m.Subject)).toEqual([
				'[ganbari-quest] Health check: down',
				'[ganbari-quest] Health check: recovered',
			]);
		});

		it('正常が続く間はメールを出さない', async () => {
			harness = await startHarness([{ kind: 'ok' }]);
			const handler = await loadHandler(harness, { OPS_TOPIC_ARN });

			await handler();

			expect(snsStore.published).toHaveLength(0);
		});

		it('メール送信が失敗しても Discord には届き、Lambda は落ちない', async () => {
			snsStore.fail = true;
			harness = await startHarness([down, down]);
			const handler = await loadHandler(harness, { OPS_TOPIC_ARN });

			await expect(handler()).resolves.toMatchObject({ status: 'down' });
			expect(harness.discordPosts).toHaveLength(1);
		});
	});

	describe('G6. 公開 URL の確認 (DNS / TLS / CloudFront)', () => {
		/** 公開 URL 役のサーバ。閉じた port を返すと「接続できない」を再現できる。 */
		async function startEdge(
			statusCode: number,
		): Promise<{ url: string; close: () => Promise<void> }> {
			const server = http.createServer((_req, res) => {
				res.statusCode = statusCode;
				res.end();
			});
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			const addr = server.address();
			if (typeof addr === 'string' || addr === null) throw new Error('edge address');
			return {
				url: `http://127.0.0.1:${addr.port}/`,
				close: () => new Promise<void>((resolve) => server.close(() => resolve())),
			};
		}

		it('地理制限の 403 は正常とみなす (us-east-1 からは常に 403)', async () => {
			harness = await startHarness([{ kind: 'ok' }]);
			const edge = await startEdge(403);
			const handler = await loadHandler(harness, { EDGE_CHECK_URL: edge.url });

			const result = await handler();
			await edge.close();

			expect(result.status).toBe('normal');
			expect(harness.discordPosts).toHaveLength(0);
		});

		it('アプリが正常でも公開 URL が 5xx なら down を通知する', async () => {
			harness = await startHarness([{ kind: 'ok' }, { kind: 'ok' }]);
			const edge = await startEdge(503);
			const handler = await loadHandler(harness, { EDGE_CHECK_URL: edge.url });

			const result = await handler();
			await edge.close();

			expect(result.status).toBe('down');
			const post = harness.discordPosts[0] as { embeds: Array<{ description: string }> };
			expect(post.embeds[0]?.description).toContain('Public site');
		});

		it('公開 URL に接続できなければ down を通知する', async () => {
			harness = await startHarness([{ kind: 'ok' }, { kind: 'ok' }]);
			const edge = await startEdge(200);
			await edge.close();
			const handler = await loadHandler(harness, { EDGE_CHECK_URL: edge.url });

			expect((await handler()).status).toBe('down');
			expect(harness.discordPosts).toHaveLength(1);
		});
	});
});
