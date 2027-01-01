// 秘密値を差し替えた deploy で、`cdk diff` が旧い値を公開ログに出さないことを確かめる。

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectSecretValues } from '../../../scripts/mask-deployed-secrets.mjs';

const REPO_ROOT = resolve(__dirname, '../../..');
const long = (c: string) => c.repeat(32);

describe('collectSecretValues', () => {
	it('本番で差し替える 6 種の秘密値を、置かれている場所ごとに拾う', () => {
		const template = {
			Resources: {
				App: {
					Properties: {
						Environment: {
							Variables: {
								CRON_SECRET: long('a'),
								OPS_SECRET_KEY: long('b'),
								PARENT_GATE_COOKIE_SECRET: long('c'),
								ORIGIN_VERIFY_SECRET_PREVIOUS: long('d'),
								VAPID_PRIVATE_KEY: long('e'),
								CONTEXT_TOKEN_SECRET: { Ref: 'SsmParameter' },
								PUBLIC_BASE_URL: 'https://example.com/long-enough',
							},
						},
					},
				},
				GoogleIdP: { Properties: { ProviderDetails: { client_secret: long('f') } } },
				Distribution: {
					Properties: {
						Origins: [
							{ OriginCustomHeaders: [{ HeaderName: 'x-origin', HeaderValue: long('g') }] },
						],
					},
				},
				Client: { Properties: { GenerateSecret: 'true' } },
			},
		};
		expect(collectSecretValues(template).sort()).toEqual(
			['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(long),
		);
	});
});

describe('運用通知の宛先', () => {
	it('SNS の購読と Budget の通知先にあるメールアドレスを拾い、メール以外の宛先は拾わない', () => {
		const template = {
			Resources: {
				Email: { Properties: { Protocol: 'email', Endpoint: 'a@example.com' } },
				Lambda: { Properties: { Protocol: 'lambda', Endpoint: 'arn:aws:lambda:example' } },
				Budget: { Properties: { Subscribers: [{ Address: 'b@example.com' }] } },
			},
		};
		expect(collectSecretValues(template)).toEqual(['a@example.com', 'b@example.com']);
	});
});

describe('main', () => {
	function run(templateCommand: string) {
		const dir = mkdtempSync(join(tmpdir(), 'mask-'));
		try {
			const aws = join(dir, 'aws');
			writeFileSync(
				aws,
				`#!/usr/bin/env bash\ncase "$2" in\n describe-stacks) echo '["GanbariQuestCompute","Other"]' ;;\n get-template) ${templateCommand} ;;\nesac\n`,
			);
			chmodSync(aws, 0o755);
			const r = spawnSync('node', ['scripts/mask-deployed-secrets.mjs'], {
				cwd: REPO_ROOT,
				encoding: 'utf8',
				env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}` },
			});
			return { status: r.status, lines: `${r.stdout}${r.stderr}`.split(/\r?\n/) };
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	// Windows の node は拡張子の無い stub を起動できない (CI は Linux)。
	it.skipIf(process.platform === 'win32')('add-mask の行以外に値を出さない', () => {
		const body = { TemplateBody: { Resources: { A: { CRON_SECRET: long('a') } } } };
		const r = run(`echo '${JSON.stringify(body)}'`);
		expect(r.status, r.lines.join('\n')).toBe(0);
		expect(r.lines).toContain(`::add-mask::${long('a')}`);
		expect(r.lines.filter((l) => !l.startsWith('::add-mask::')).join('\n')).not.toContain(
			long('a'),
		);
	});

	it.skipIf(process.platform === 'win32').each([
		['権限エラー', 'exit 254'],
		['壊れた応答', `echo '${long('a')}'`],
	])('%s なら値を出さずに止める', (_label, command) => {
		const r = run(command);
		expect(r.status).toBe(1);
		expect(r.lines.join('\n')).toContain('::error::');
		expect(r.lines.join('\n')).not.toContain(long('a'));
	});
});

describe.each([
	'.github/workflows/deploy.yml',
	'.github/workflows/deploy-aws-staging.yml',
])('%s', (file) => {
	it('AWS 認証の後・最初の cdk diff より前に伏せ字にする', () => {
		const steps = readFileSync(join(REPO_ROOT, file), 'utf8').split(/\n\s+- name: /);
		const at = (text: string) => steps.findIndex((s) => s.includes(text));
		const mask = at('run: node scripts/mask-deployed-secrets.mjs');
		expect(mask).toBeGreaterThan(steps.findIndex((s) => s.startsWith('Configure AWS credentials')));
		expect(mask).toBeLessThan(at('npx cdk diff'));
	});
});
