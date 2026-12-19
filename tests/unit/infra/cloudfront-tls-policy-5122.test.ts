// tests/unit/infra/cloudfront-tls-policy-5122.test.ts
// #5122: CloudFront の最低 TLS バージョンをコードで宣言し、値を固定する。
//
// 以前は `minimumProtocolVersion` を指定せず、CDK の既定値 (feature flag 由来) がたまたま
// TLSv1.2_2021 になっていただけで、設計書 14 §2.1 の「TLSv1.2_2021 を強制」はコードの宣言として存在しなかった。
// 既定値と同じ値を明示しているため、本番の template は変わらない (本 test は変更前のコードでも通る)。
// TLSv1.3_2025 に上げても耐量子化はされない (CloudFront は全ポリシーで ML-KEM ハイブリッド有効)。
// 古い端末を切り捨てるだけなので採らない。暗号インベントリの SSOT は 14-セキュリティ設計書.md §2.3。

import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { ComputeStack } from '../../../infra/lib/compute-stack';
import { NetworkStack } from '../../../infra/lib/network-stack';
import { StorageStack } from '../../../infra/lib/storage-stack';

// cspell:ignore hostedzone TESTPOOL
const env: cdk.Environment = { account: '000000000000', region: 'us-east-1' };
const CERT = 'arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000000';

let template: Template | undefined;

beforeAll(() => {
	const app = new cdk.App({
		context: {
			'hosted-zone:account=000000000000:domainName=ganbari-quest.com:region=us-east-1': {
				Id: '/hostedzone/Z00000000000000000000',
				Name: 'ganbari-quest.com.',
			},
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/user-pool-id:region=us-east-1':
				'us-east-1_TESTPOOL',
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/client-id:region=us-east-1':
				'test-client-id',
			'ssm:account=000000000000:parameterName=/ganbari-quest/cognito/domain:region=us-east-1':
				'auth.ganbari-quest.com',
			'ssm:account=000000000000:parameterName=/ganbari-quest/context-token-secret:region=us-east-1':
				'test-context-token-secret',
			opsSecretKey: 'test-ops-secret-key',
			parentGateCookieSecret: 'test-parent-gate-secret-do-not-use-do-not-use',
			dsqlEndpoint: 'testcluster1234.dsql.us-east-1.on.aws',
			dsqlClusterArn: 'arn:aws:dsql:us-east-1:000000000000:cluster/testcluster1234',
		},
	});
	const storage = new StorageStack(app, 'GanbariQuestStorage', { env });
	const compute = new ComputeStack(app, 'GanbariQuestCompute', {
		env,
		assetsBucket: storage.assetsBucket,
		repository: storage.repository,
	});
	const network = new NetworkStack(app, 'GanbariQuestNetwork', {
		env,
		functionUrl: compute.functionUrl,
		originVerifySecret: 'test-origin-verify-secret-0000000000000000',
		domainName: 'ganbari-quest.com',
		certificateArn: CERT,
		demoFunctionUrl: compute.demoFunctionUrl,
	});
	template = Template.fromStack(network);
}, 120_000);

describe('#5122 CloudFront の最低 TLS バージョン', () => {
	it('証明書を持つ本番・デモの distribution は TLSv1.2_2021 を最低バージョンにする', () => {
		if (!template) throw new Error('template not synthesized');
		const byId = template.findResources('AWS::CloudFront::Distribution');
		const versions = Object.entries(byId)
			.map(([id, res]) => {
				const config = res.Properties?.DistributionConfig as {
					ViewerCertificate?: { AcmCertificateArn?: string; MinimumProtocolVersion?: string };
				};
				return [id.replace(/[0-9A-F]{8}$/, ''), config.ViewerCertificate?.MinimumProtocolVersion];
			})
			.sort(([a], [b]) => String(a).localeCompare(String(b)));
		expect(versions).toEqual([
			['CDN', 'TLSv1.2_2021'],
			['DemoCDN', 'TLSv1.2_2021'],
		]);
	});
});
