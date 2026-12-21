// tests/unit/architecture/enhance-wrapper-fitness.test.ts
// #5096: フォームの `use:enhance` は `#lib/ui/actions/enhance.ts` (navigate: false 既定) だけを使う。
//
// SvelteKit 3 の `$app/forms` の `enhance` は、送信後に action の URL へ移動する。`action="?/save"` は
// ブラウザが現在の query を置き換えて解決するため、`?childId=2` のような表示状態が送信のたびに消える。
// wrapper を経由しない `enhance` が 1 つでも増えると、そのフォームだけ表示状態が消える回帰になるため、
// `$app/forms` から `enhance` を直接 import している file を走査して禁止する。

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { enhance } from '../../../src/lib/ui/actions/enhance';

// #4085: repo 走査 test。区分は scripts/lib/ci/repo-scan-test-registry.mjs が SSOT。
vi.setConfig({ testTimeout: 60_000 });

const { kitEnhance } = vi.hoisted(() => ({ kitEnhance: vi.fn() }));
vi.mock('$app/forms', () => ({ enhance: kitEnhance }));

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SRC = join(REPO_ROOT, 'src');
const WRAPPER = 'src/lib/ui/actions/enhance.ts';

function* walk(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(path);
		else if (/\.(svelte|ts)$/.test(entry.name)) yield path;
	}
}

/** `$app/forms` からの import 文で、名前付き import に `enhance` を含むもの。 */
const DIRECT_ENHANCE_IMPORT = /import\s*\{[^}]*\benhance\b[^}]*\}\s*from\s*['"]\$app\/forms['"]/;

describe('#5096 use:enhance は wrapper 経由に限る', () => {
	it('src/ で $app/forms の enhance を直接 import しているのは wrapper だけ', () => {
		const offenders: string[] = [];
		for (const path of walk(SRC)) {
			const rel = relative(REPO_ROOT, path).replace(/\\/g, '/');
			if (rel === WRAPPER) continue;
			if (DIRECT_ENHANCE_IMPORT.test(readFileSync(path, 'utf-8'))) offenders.push(rel);
		}
		expect(
			offenders,
			`${WRAPPER} の enhance を import してください (SvelteKit 3 の enhance は送信後に query を消して移動する)`,
		).toEqual([]);
	});

	it('検出の正規表現は複数行 import と別名混在も拾う (走査が空振りしていないことの確認)', () => {
		expect(DIRECT_ENHANCE_IMPORT.test("import { enhance } from '$app/forms';")).toBe(true);
		expect(
			DIRECT_ENHANCE_IMPORT.test("import {\n\tdeserialize,\n\tenhance,\n} from '$app/forms';"),
		).toBe(true);
		expect(DIRECT_ENHANCE_IMPORT.test("import { deserialize } from '$app/forms';")).toBe(false);
	});
});

describe('#5096 wrapper は update() の既定を navigate: false にする', () => {
	type Opts = { update: (o?: Record<string, unknown>) => Promise<void> };
	async function submitThrough(submit?: Parameters<typeof enhance>[1]) {
		kitEnhance.mockClear();
		enhance({} as HTMLFormElement, submit);
		const wrapped = kitEnhance.mock.calls[0]?.[1] as (
			input: unknown,
		) => Promise<(o: Opts) => unknown>;
		const callback = await wrapped({ cancel: vi.fn() });
		const update = vi.fn(async (_o?: Record<string, unknown>) => {});
		await callback({ update });
		return update;
	}

	it('submit を渡さない use:enhance は navigate: false で update する', async () => {
		const update = await submitThrough();
		expect(update).toHaveBeenCalledWith({ navigate: false });
	});

	it('callback 内の update() は navigate: false を既定にし、呼び出し側の option を残す', async () => {
		const update = await submitThrough(() => async ({ update }) => {
			await update({ reset: false });
		});
		expect(update).toHaveBeenCalledWith({ navigate: false, reset: false });
	});

	it('呼び出し側が navigate を明示したらそれを優先する', async () => {
		const update = await submitThrough(() => async ({ update }) => {
			await update({ navigate: true });
		});
		expect(update).toHaveBeenCalledWith({ navigate: true });
	});
});
