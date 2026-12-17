// @vitest-environment node
// cspell:ignore AKIAIOSFODNN IMDS — AWS 公式ドキュメントの例示用アクセスキー ID (実在しない) と、EC2 の Instance Metadata Service の略
// tests/unit/db/dsql-token-credential-chain.test.ts
//
// DSQL への接続トークン生成が、インストール済みの AWS SDK の組み合わせで実際に動くことを固定する。
//
// 背景 (統合 PR #5134): `package.json` の `overrides` が `@aws-sdk/core` を 3.974.23 に固定していた
// (#3509 で vitest の ESM 解決失敗を避けるために入れた pin)。#5132 で client 群が 3.1189 に上がると、
// 同梱の `@aws-sdk/credential-provider-node@3.973.0` は `@aws-sdk/core@^3.982.0` で追加された
// `memoizeFactory` を import するが、override で古い core に差し替えられているため undefined になり、
//   Failed to generate DSQL token: TypeError: memoizeFactory is not a function
// で落ちた。DSQL の接続は全てこのトークンを使うため、本番に出れば **全リクエストが DB に繋がらない**。
// staging deploy (`npm run dsql:migrate`) で初めて露見し、unit / e2e は誰も検出しなかった
// (アプリの unit test は DB 層を mock し、e2e は SQLite で動くため、この経路を通らない)。
//
// 本 test は `@aws/aurora-dsql-node-postgres-connector` の `getDSQLToken` と同じ部品
// (`fromNodeProviderChain` → `DsqlSigner`) を、ダミーの環境変数 credential で **オフライン** に
// 実行する (署名はローカル計算で、ネットワークには出ない)。SDK の版の食い違いで credential chain の
// 構築が壊れれば、ここで同じ TypeError になる。

import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { DsqlSigner } from '@aws-sdk/dsql-signer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// 実在しないダミーの cluster endpoint。署名はホスト名を入力にするだけで、名前解決も接続もしない。
const HOST = 'example0000000000000000000a.dsql.us-east-1.on.aws';

describe('DSQL 接続トークンの生成 (connector と同じ credential chain)', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('環境変数の credential から admin 用トークンを生成できる', async () => {
		// fromNodeProviderChain の先頭 (fromEnv) で解決させ、SSO / IMDS などネットワークを使う経路に進ませない
		vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIAIOSFODNN7EXAMPLE');
		vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
		vi.stubEnv('AWS_SESSION_TOKEN', '');
		vi.stubEnv('AWS_PROFILE', '');

		const signer = new DsqlSigner({
			hostname: HOST,
			credentials: fromNodeProviderChain({}),
			region: 'us-east-1',
			expiresIn: 900,
		});
		const token = await signer.getDbConnectAdminAuthToken();

		expect(token.startsWith(`${HOST}/?Action=DbConnectAdmin&`)).toBe(true);
		expect(token).toContain('X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F');
		expect(token).toMatch(/X-Amz-Signature=[0-9a-f]{64}/);
	});
});
