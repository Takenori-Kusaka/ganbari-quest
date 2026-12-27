import { enhance as kitEnhance, type SubmitFunction } from '$app/forms';

/**
 * `use:enhance` の本アプリ版。**フォーム送信後に別の URL へ移動しない** (SvelteKit 2 と同じ挙動) ことだけが
 * `$app/forms` の `enhance` との違い。フォームの enhance はすべてこちらを使う
 * (`tests/unit/architecture/enhance-wrapper-fitness.test.ts` が `$app/forms` の `enhance` の直接 import を禁止する)。
 *
 * なぜ要るか (#5096): SvelteKit 3 の `update()` は、action の URL (`?/actionName` を除いた pathname + search) が
 * 現在の URL と違うとそこへ移動する。フォームの `action="?/save"` はブラウザが現在の query を置き換えて解決するため、
 * `/admin/activities?childId=2` で送信すると `/admin/activities` へ移動し、選択中の子供などの query が消える。
 * 本アプリのフォームは常に表示中のページの action へ送るので、`navigate: false` を既定にして現在のページに結果を反映する。
 * redirect は SvelteKit が従来どおり追従する。
 */
export function enhance<
	Success extends Record<string, unknown> | undefined,
	Failure extends Record<string, unknown> | undefined,
>(form: HTMLFormElement, submit?: SubmitFunction<Success, Failure>) {
	return kitEnhance<Success, Failure>(form, async (input) => {
		const callback = await submit?.(input);
		if (typeof callback !== 'function') {
			return ({ update }) => update({ navigate: false });
		}
		return (opts) =>
			callback({
				...opts,
				update: (options) => opts.update({ navigate: false, ...options }),
			});
	});
}
