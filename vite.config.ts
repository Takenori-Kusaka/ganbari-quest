import adapter from '@sveltejs/adapter-node';

/// <reference types="vitest/config" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { todayDateJST } from './src/lib/domain/date-utils.js';

const dirname =
	typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

/**
 * アプリ版数 `v{major}.{YYYYMMDD}.0` (#0180 日付ベースバージョニング) をビルドのたびに計算し、
 * `define` で `src/lib/version.ts` の `__APP_VERSION__` / `__APP_VERSION_DATE__` に埋め込む。
 *
 * PO 回答 (2026-09-03): 版数は生成物であり、コミットしない。旧実装は `prebuild` が
 * `src/lib/version.ts` を書き換えていたため、`npm run build` のたびに無関係な PR に版数の diff が混ざった
 * (#4825 で実際に混入)。define なら repo に生成物が存在せず、build / dev / vitest / Storybook は
 * すべてこの config を通るので値が欠けることもない。日付部は JST 暦日 (暦 SSOT 経由、#4120)。
 * major は Dockerfile / deploy workflow が `APP_MAJOR_VERSION` で渡す (既定 1)。
 */
const APP_VERSION = `v${process.env.APP_MAJOR_VERSION || '1'}.${todayDateJST().replace(/-/g, '')}.0`;
const APP_VERSION_DATE = new Date().toISOString();

/**
 * #3984: CRLF の shebang 付き `.mjs` を import すると vite ssr transform が壊れる問題の根本対処。
 *
 * vite 本体の shebang 除去は `hashbangRE = /^#!.*\n/`
 * (`node_modules/vite/dist/node/chunks/node.js` の `getFileStartIndex`) で実装されている。
 * JS の `.` は行終端子 (LF / CR / U+2028 / U+2029) にマッチしないため、`#!/usr/bin/env node` + CRLF
 * では `.*` が `\r` の手前で止まり、続く `\n` を要求する本 RE が **マッチしない**。
 * 結果 shebang が除去されないまま ssr transform が import 文を先頭へ hoist し、
 * hoist された `const x = __vite__cjsImport0_...;` の直後 (同一行) に `#!` が残る。
 * rolldown が `!` を不正文字として parse に失敗し、`Invalid Character \`!\`` で
 * **test file 自体が読み込めない** (`Tests no tests`) 状態になる。
 *
 * 対処: ssr transform より前 (`enforce: 'pre'`) に、CRLF / LF / CR いずれの改行でも
 * shebang 行を除去する。行数を保つため空行に置換する (source map / stack trace 整合)。
 * 回帰テスト: `tests/unit/scripts/crlf-shebang-import.test.ts`
 * (`tests/fixtures/crlf/crlf-shebang-module.mjs` は `.gitattributes` で `eol=crlf` 固定)。
 */
const stripShebangPlugin = {
	name: 'ganbari-strip-shebang',
	enforce: 'pre' as const,
	transform(code: string, id: string) {
		if (!/\.(?:mjs|js|cjs|ts|mts|cts)(?:\?|$)/.test(id)) return null;
		if (!code.startsWith('#!')) return null;
		// shebang 行を「改行を残したまま」空に置換する (LF / CRLF / CR いずれにも対応)
		const transformed = code.replace(/^#![^\r\n]*/, '');
		return { code: transformed, map: null };
	},
};

export default defineConfig({
	plugins: [
		stripShebangPlugin,
		tailwindcss(),
		sveltekit({
			adapter: adapter({ out: 'build' }),
			// #2125 / PR #2124 fix commit d828a8f2 完了:
			// path alias は `tsconfig.json` の baseUrl/paths ではなく **必ず `kit.alias` に書く**
			// (SvelteKit 公式推奨、CI auto-gen tsconfig warning 回避)。
			// kit.alias は SvelteKit が .svelte-kit/tsconfig.json paths + vite resolve.alias の
			// 両方に自動同期するため、ts / build / vitest / playwright で一貫した解決が得られる。
			// tsconfig.json 側に baseUrl / paths を追加すると SvelteKit が
			// "tsconfig.json paths interferes with kit-generated paths" warning を出す。
			alias: {
				$lib: 'src/lib',
				// #2097 ADR-0048 week 4: CDK 依存は infra/node_modules にのみ存在し
				// root devDeps に重複導入すると lockfile 不整合 (jsonschema 1.4.1 vs 1.5.0)。
				// kit.alias 経由で tests/unit/infra/ から `aws-cdk-lib` を resolve させる。
				'aws-cdk-lib': 'infra/node_modules/aws-cdk-lib',
				constructs: 'infra/node_modules/constructs',
			},
			csrf: {
				// Docker(NUC LAN) ビルドでは DISABLE_CSRF_ORIGIN_CHECK=true を build arg で渡し、
				// 家庭内 LAN サブネット内の任意端末からの POST を許可する (実サブネット値は repo にコミットしない、#2987)。
				// Lambda(本番) ビルドではデフォルト空配列 → ORIGIN env var のみ信頼。
				trustedOrigins: process.env.DISABLE_CSRF_ORIGIN_CHECK === 'true' ? ['*'] : [],
			},
			prerender: {
				// #832: /sitemap.xml はクローラ経由では到達できない（/ → /setup リダイレクト
				// のため）。明示的にエントリポイントに追加する。
				// '*' はデフォルトの「/ から辿れるページを全部クロール」を維持。
				// #4644: /offline も同様にクローラ経由では到達できない (どのページからもリンク
				// されない。オフライン時に Service Worker が内部的に返す着地ページのため)。
				// ここに書かないと prerender されず precache にも載らず、肝心のオフライン時に
				// 表示できない。
				entries: ['*', '/sitemap.xml', '/offline'],
			},
			// #3829 (EPIC #3408 slice C): アプリ側 CSP を SvelteKit 標準 CSP (kit.csp hash mode) に一本化。
			// SvelteKit が hydration bootstrap の inline `<script>` を sha256 hash 化して `script-src` に
			// 自動注入するため、`script-src 'unsafe-inline'` を撤廃できる (stored-XSS 経路の script ベクタを
			// 構造的に塞ぐ、#3112 構造リスク 1 の根治)。旧 `hooks.server.ts buildCspHeader()` の全 directive を
			// SSOT として写経し 1:1 一致させている (img/media/font/connect 等を漏らさない)。CSP header の付与は
			// SvelteKit が担うため hooks 側の `Content-Security-Policy` `.set()` は撤去済 (clobber 除去)。
			// - SSR ページ: HTTP header で付与 / prerender ページ (sitemap 等): `<meta>` で付与。
			// - `frame-ancestors` は meta では効かない (SvelteKit が meta 生成時に自動除外) ため、prerender
			//   ページの clickjacking 防御は hooks の `X-Frame-Options: DENY` が backup として担保する。
			// - `style-src 'unsafe-inline'` は本 PR では維持 (slice B = #3408 AC2 で別途扱う)。
			// - ADR-0067 (アプリ側 script-src hash 化) / ADR-0029 (LP 側 CSP、別 origin・別スコープ、併存) 参照。
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:', 'blob:'],
					'media-src': ['self', 'blob:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['self'],
					'frame-ancestors': ['none'],
					// #4866 系 QM 監査 (security) / PO 差し戻し 2026-09-09: LP 側 (site/*.html の
					// `<meta http-equiv>`) には `form-action 'self'` があるのに、**アプリ側だけ欠けていた**。
					// 無いと、注入された `<form action="https://attacker/">` の submit を CSP が止められない
					// (`default-src` は form-action に fallback しない — CSP3 で明示された非 fallback 系)。
					//
					// `billing.stripe.com` を明示的に許すのは、**解約導線が form 送信 → 303 で
					// Stripe カスタマーポータルへ出る**ため (`admin/subscription/cancel/+page.server.ts:168`
					// と `cancel/graduation/+page.server.ts:130` の `redirect(303, portalResult.url)`。
					// URL は `stripe.billingPortal.sessions.create` が返す `https://billing.stripe.com/...`)。
					// CSP3 の仕様上リダイレクト先は再検査されないが、**過去に検査するブラウザ実装があり**、
					// ここは「顧客が解約できなくなる」経路なので仕様の解釈に賭けず明示的に許可する。
					// checkout 側は `window.location.href` によるナビゲーションで form-action の対象外。
					'form-action': ['self', 'https://billing.stripe.com'],
				},
			},
		}),
	],
	define: {
		__APP_VERSION__: JSON.stringify(APP_VERSION),
		__APP_VERSION_DATE__: JSON.stringify(APP_VERSION_DATE),
	},
	// #4677: 並列 worktree が node_modules をジャンクション共有すると、既定の cacheDir (node_modules/.vite)
	// を複数 dev server が奪い合い「There is a new version of the pre-bundle」で full reload が走る
	// (E2E 実行中のページガイドが消える等の偽陽性)。VITE_CACHE_DIR で worktree ごとに分離できるようにする。
	...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
	server: {
		fs: {
			// git worktree (`tmp/wt-XXXX/` または `.claude/worktrees/<name>/`) で起動した時、
			// Vite の dev server fs.allow が worktree 配下に絞られるため、親リポジトリ root の
			// node_modules (`@sveltejs/kit/src/runtime/client/entry.js` 等) が読めず hydration JS が
			// 落ちる。client hydration が動かないと bind:value も発火せず、ログイン
			// フォーム等の disabled ボタンが永久に有効化されない (#1603 で発覚)。
			// 親 1〜3 階層分 (`tmp/wt-XXXX/` は 2、`.claude/worktrees/<name>/` は 3 階層) の
			// node_modules を許可する。
			allow: [
				path.join(dirname, '..'),
				path.join(dirname, '..', '..'),
				path.join(dirname, '..', '..', '..'),
			],
		},
	},
	ssr: {
		// sharp はネイティブモジュール — バンドルせず node_modules から直接ロード
		external: ['sharp'],
	},
	test: {
		// #2476 vitest 並列実行 SSOT — band-aid (`vi.setConfig({ testTimeout })`) 構造的負債の根本対処
		// 公式 docs (vitest.dev/config/isolate, vitest.dev/config/fileparallelism, vitest.dev/guide/parallelism):
		//   - `isolate: true` (default) の場合、pool 種別 (forks/threads) によらず test file ごとに worker を
		//     新規生成 + 終了し module cache を再利用しない (DeepWiki vitest-dev/vitest 確認)
		//   - つまり pool 切替では transform / import 量は減らない (Issue #2460 verification 実測:
		//     pool:'threads' + maxThreads:8 でも `cron-idempotency` / `marketplace/strategies/*` /
		//     `analytics-service` 等 4-5 件で 5000ms timeout flake 残存)
		// 観察: vitest 4.x default `pool: 'forks'` では 16 fork 並列実行下、SvelteKit + barrel-eager-load
		//   (`src/lib/marketplace/index.ts` 等) + dynamic import の transform を全 fork で再実行し、
		//   並列 CPU / I/O 競合で個別 file が timeout に達する
		// 根本対処: `fileParallelism: false` で test file を直列実行 (各 file 内 `test.concurrent` 並列は可能)。
		//   公式 docs「When disabled, it will override maxWorkers option to 1」+ 「shared external resource
		//   (DB 等) で推奨」が本プロジェクト構造 (SQLite 共有) と完全一致
		// pool: 'forks' (default) を維持: `pool: 'threads'` は worker_threads 制約で `aws-cdk-lib` bundler の
		//   child_process spawn が失敗 (WritableWorkerStdio is invalid stdio)、`multi-lambda-cdk.test.ts` 等が落ちる
		// 実測 (#2476): transform 99s→11s (89% 削減) / import 375s→89s (76% 削減) / tests 0 failed
		// トレードオフ: wall time 92s → 643s (約 7x)、Pre-PMF Bucket A で「test 信頼性 > CI 時間」採用
		fileParallelism: false /* test file 直列実行 (公式 docs: maxWorkers=1 強制、shared DB 推奨) */,
		testTimeout: 5_000 /* default 明示 — 個別 `vi.setConfig({ testTimeout })` band-aid を撤去 */,
		hookTimeout: 10_000,
		coverage: {
			provider: 'v8',
			reporter: ['text', 'html', 'lcov'],
			include: ['src/lib/**/*.ts', 'src/lib/**/*.svelte'],
			exclude: ['src/lib/**/*.d.ts', 'src/lib/**/index.ts'],
			// カバレッジ閾値 — ラチェット方式（CI で引き下げを自動拒否: scripts/check-coverage-threshold.js）
			// 目標: 80/80/75/80。段階的に引き上げる。閾値を下げる PR は CI が自動ブロック
			// 2026-04-03 現状ベースライン。テスト改善PR (#679, #680) マージ後に引き上げ
			thresholds: {
				lines: 38,
				functions: 27,
				branches: 35,
				statements: 32,
			},
		},
		projects: [
			{
				extends: true,
				// #777: @testing-library/svelte を使う tests/unit/components 以下のテストで
				// Svelte 5 の client/server エントリを正しく解決するため、svelteTesting() を適用。
				// jsdom + resolve.conditions=['browser'] がセットで必要。
				plugins: [svelteTesting()],
				test: {
					include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
					environment: 'jsdom',
					globals: true,
					// AWS SDK だけを Node 向け build に解決させる (理由は setup file 冒頭、#5134)
					setupFiles: ['tests/setup/aws-sdk-node-resolution.ts'],
				},
			},
			// Storybook browser test — 明示的 opt-in（STORYBOOK_TESTS=true）時のみ有効。
			// ローカルの `npx vitest run` は既定で skip。`npm run test:storybook` で opt-in。
			// CI では `.github/workflows/ci.yml` の `storybook-test` ジョブが
			// `STORYBOOK_TESTS=true` を設定して起動する（通常の `unit-test` は既定どおり skip）。
			// #1168: 並列実行時にChromium接続が不安定で周辺テストを巻き添え timeout させていたため、
			// 明示指定なしでは起動しない方針に変更。
			...(process.env.STORYBOOK_TESTS !== 'true'
				? []
				: [
						{
							extends: true as const,
							plugins: [
								storybookTest({
									configDir: path.join(dirname, '.storybook'),
								}),
							],
							test: {
								name: 'storybook',
								browser: {
									enabled: true,
									headless: true,
									provider: playwright({}),
									instances: [{ browser: 'chromium' as const }],
								},
							},
						},
					]),
		],
	},
});
