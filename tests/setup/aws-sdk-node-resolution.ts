// tests/setup/aws-sdk-node-resolution.ts
// unit test (vitest) でだけ、AWS SDK (`@aws-sdk/*` と土台の `@smithy/*`) を Node 向けの build に解決させる。
//
// unit project は `svelteTesting()` が `browser` 条件を足し、vitest はそれを Node の `--conditions` にも
// 渡す (Svelte component を browser 向けに読ませるため。外すと component test が 191 件落ちる)。
// その結果、外部化された AWS SDK (CJS) の `require('@aws-sdk/core/client')` も browser 向けの ESM build
// (`dist-es/submodules/client/index.browser.js`) に解決される。この build は拡張子の無い相対 import
// (`./middleware-logger/lazyLog.browser`) を含む bundler 前提の書き方で、Node では ERR_MODULE_NOT_FOUND
// になる (3.974.25 以降。最新 3.982.1 でも同じ)。
//
// 以前は overrides で core を 3.974.23 に固定して避けていたが、client 群が core ^3.982 を要求する版に
// 上がると credential chain の `memoizeFactory` が欠けて DSQL の接続 token 生成が壊れた (本番の DB 接続が
// 全滅する、#5134)。固定を外し、テスト環境の解決だけを AWS SDK に限って Node 向けに戻す。
// core だけを戻すと、今度は `@smithy/core/config` の browser build (loadConfig を持たない) を引いて落ちる。
// AWS SDK はサーバー側でしか使わず、browser build を読ませる理由が無い。
// 本番 (Lambda) は `browser` 条件を使わないので、この hook は不要で、読み込まれもしない。
//
// 固定: tests/unit/db/dsql-token-credential-chain.test.ts (実際の credential chain で token を生成する)

import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('@aws-sdk/') || specifier.startsWith('@smithy/')) {
			return nextResolve(specifier, {
				...context,
				conditions: context.conditions.filter((c) => c !== 'browser'),
			});
		}
		return nextResolve(specifier, context);
	},
});
