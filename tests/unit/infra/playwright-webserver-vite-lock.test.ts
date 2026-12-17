// tests/unit/infra/playwright-webserver-vite-lock.test.ts
// vite 8.4 の command lock と、E2E が意図して同時起動する複数 server の両立を固定する。
//
// 背景: vite 8.4 は `vite dev` / `vite preview` / `vite build` の起動時に `vite:command-lock`
// plugin で `<cacheDir>/lock/*.json` を書き、**同じ command・root・config file・mode** の
// process が生きていると 2 本目を
//   "Found another Vite preview process for this project at http://localhost:5190/ (PID …).
//    Pass --bypass-lock to bypass this check."
// で起動拒否する (port が違っても拒否される)。
//
// E2E は worker ごとに DB を分けた server を port をずらして意図的に複数起動する
// (playwright.config.ts = WORKER_COUNT 本 / playwright.matrix.config.ts = シナリオ 4 本)。
// #5132 で vite が 8.3.4 → 8.4.2 に上がった時点で 2 本目以降が起動できなくなり、
// e2e-test 3 shard / a11y / e2e-matrix がテストを 1 本も走らせずに全滅した (統合 PR #5134)。
// これらの job は develop 向け PR では走らないため、develop に入るまで誰も気づけなかった。
//
// 対処は vite 公式の `--bypass-lock`。lock は「同じ project を誤って二重起動する」ことを
// 防ぐ仕組みであり、E2E の複数起動は誤りではなく設計 (port と DB を分けている) なので外してよい。
// 本 test は config を実際に評価し、**同時に 2 本以上起動する webServer の command が
// 全て `--bypass-lock` を渡している**ことを CI / ローカルの両分岐で固定する。

import { afterEach, describe, expect, it, vi } from 'vitest';

type WebServer = { command: string; port?: number };

async function loadWebServers(configPath: string, ci: boolean): Promise<WebServer[]> {
	vi.resetModules();
	if (ci) vi.stubEnv('CI', 'true');
	else vi.stubEnv('CI', '');
	const mod = (await import(configPath)) as { default: { webServer?: WebServer | WebServer[] } };
	const ws = mod.default.webServer;
	if (!ws) return [];
	return Array.isArray(ws) ? ws : [ws];
}

const CONFIGS = [
	{ name: 'playwright.config.ts', path: '../../../playwright.config.ts' },
	{ name: 'playwright.matrix.config.ts', path: '../../../playwright.matrix.config.ts' },
] as const;

describe('E2E の複数 webServer が vite の command lock で起動拒否されない', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	for (const config of CONFIGS) {
		for (const ci of [true, false]) {
			it(`${config.name} (${ci ? 'CI' : 'ローカル'}) — 同時起動する vite server は全て --bypass-lock を渡す`, async () => {
				const servers = await loadWebServers(config.path, ci);
				const viteServers = servers.filter((s) =>
					/npm run (dev|preview)\b|vite (dev|preview)\b/.test(s.command),
				);

				// 前提: この config は vite server を 2 本以上同時に起動する (1 本なら lock は衝突しない)。
				// 前提が崩れたら本 test の対象から外すべきなので、黙って通さず落とす。
				expect(viteServers.length).toBeGreaterThanOrEqual(2);

				for (const s of viteServers) {
					expect(s.command, `port ${s.port} の起動コマンド`).toMatch(/(^|\s)--bypass-lock(\s|$)/);
				}
			});
		}
	}
});
