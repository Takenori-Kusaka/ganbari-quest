#!/usr/bin/env node
/**
 * scripts/mask-deployed-secrets.mjs
 *
 * deploy 済みの CloudFormation テンプレートにある秘密値を、GitHub Actions の伏せ字に登録する。
 *
 * `cdk diff` は秘密値を差し替えた deploy で `[-] 旧値` / `[+] 新値` を出す。新値は secrets.* なので
 * 伏せ字になるが、旧値はもう secret ではないので平文になる (このリポジトリの Actions ログは公開)。
 * 比較元のテンプレートから値を拾うので、秘密値が増えても項目名が規則に合えば追記は要らない。
 *
 * Usage (AWS 認証の後・最初の cdk diff より前): node scripts/mask-deployed-secrets.mjs
 * 手元では実行しない (伏せ字は GitHub Actions でしか効かず、値がそのまま端末に出る)。
 */

import { execFileSync } from 'node:child_process';
import { isMain } from './lib/is-main.mjs';

/** HeaderValue は CloudFront が origin に送る ORIGIN_VERIFY_SECRET。 */
const SECRET_KEY = /secret|private_?key|webhook|^HeaderValue$/i;
/** これより短い値は秘密値ではないとみなす ("true" 等を伏せるとログが読めなくなる)。 */
const MIN_LENGTH = 16;
/** 運用通知の宛先 (OPS_ALERT_EMAIL)。SNS の購読は Endpoint、Budget の通知先は Address に入る。 */
const EMAIL_KEY = /^(endpoint|address)$/i;

/**
 * テンプレートの Resources から、秘密値とみなす文字列を重複なしで返す。
 * @param {unknown} template
 * @returns {string[]}
 */
export function collectSecretValues(template) {
	const found = new Set();
	const walk = (/** @type {unknown} */ node) => {
		if (!node || typeof node !== 'object') return;
		for (const [key, value] of Object.entries(node)) {
			if (typeof value === 'string') {
				if (SECRET_KEY.test(key) && value.length >= MIN_LENGTH) found.add(value);
				if (EMAIL_KEY.test(key) && value.includes('@')) found.add(value);
			} else walk(value);
		}
	};
	walk(/** @type {any} */ (template)?.Resources);
	return [...found];
}

/** @param {...string} args */
function aws(...args) {
	// stderr は捨てずに流す。stdout (テンプレート本体) は例外に含めないよう呼び出し側で握る。
	const out = execFileSync('aws', ['cloudformation', ...args, '--output', 'json'], {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	return JSON.parse(out);
}

function main() {
	// staging は本番と同じ secret を一部共有するため、環境で分けず全 stack を見る。
	const stacks = aws('describe-stacks', '--query', 'Stacks[].StackName').filter(
		(/** @type {string} */ name) => name.startsWith('GanbariQuest'),
	);
	const values = new Set();
	for (const stack of stacks) {
		const body = aws(
			'get-template',
			'--stack-name',
			stack,
			'--template-stage',
			'Original',
		).TemplateBody;
		const template = typeof body === 'string' ? JSON.parse(body) : body;
		for (const value of collectSecretValues(template)) values.add(value);
	}
	for (const value of values) console.log(`::add-mask::${value}`);
	console.log(
		`::notice::deploy 済みの ${stacks.length} stack にある秘密値 ${values.size} 件を、以降のログで伏せ字にしました`,
	);
}

if (isMain(import.meta.url)) {
	try {
		main();
	} catch {
		// 例外の本文には値が混ざり得るので出さない (JSON.parse のエラーは入力の一部を含む)。
		console.log(
			'::error::deploy 済みの秘密値を読めませんでした。伏せ字にしないまま cdk diff を出すと旧い値が公開ログに出るため止めます。再実行してください',
		);
		process.exit(1);
	}
}
