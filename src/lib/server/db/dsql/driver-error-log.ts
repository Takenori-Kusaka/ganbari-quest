// src/lib/server/db/dsql/driver-error-log.ts
// DB ドライバのエラーを、Drizzle が包む前に接続層の 1 箇所で記録する。
//
// Drizzle はドライバのエラーを `Failed query: <SQL>` で包み、本当の理由 (接続切断 / SQLSTATE) は
// `cause` にしか残さない。catch して `error.message` だけを記録する呼び出し側は 200 箇所ほどあり、
// 本番で cron の DB 読み取りが 500 になっても理由が残らなかった (2026-12-23 / 12-27)。
// 呼び出し側をすべて直しても次の 1 箇所で漏れるため、全クエリが通る pool で記録する。

import { logger } from '#lib/server/logger.ts';
import { sqlstateOf } from './dsql-errors';

type AsyncMethod = (...args: unknown[]) => unknown;

/** pg.Pool のうち本 module が使う面 (@types/pg 未導入のため構造で宣言する)。 */
interface PoolLike {
	query: AsyncMethod;
	connect: AsyncMethod;
	on(event: 'error', listener: (err: unknown) => void): unknown;
}

type Phase = 'connect' | 'query' | 'disconnect';

/** 正常系で起きる SQLSTATE。40001 は withOccRetry が再試行し、23505 は repo が業務エラーに写像する。 */
const EXPECTED_CODES = new Set(['40001', '23505']);

/** 1 回の切断は query の失敗・client・pool の複数経路に同じ Error で届くため、記録済みを覚えておく。 */
const reported = new WeakSet<object>();

function report(err: unknown, phase: Phase, durationMs?: number): void {
	if (typeof err === 'object' && err !== null) {
		if (reported.has(err)) return;
		reported.add(err);
	}
	const code = sqlstateOf(err);
	if (code !== undefined && EXPECTED_CODES.has(code)) return;
	// pg の `detail` は行の値 (子供の名前等) を含みうるので記録しない。
	const message = err instanceof Error ? err.message : String(err);
	// 失敗として扱うかは呼び出し側が決める (再試行 / 代替表示があるため)。ここは理由の記録に徹して warn。
	logger.warn('[dsql] database driver error', {
		service: 'dsql',
		error: message || code || 'unknown',
		context: { phase, code, durationMs },
	});
}

/** Promise 形式の呼び出しの失敗だけを記録する。callback 形式は pg 内部の呼び出しなので素通しする。 */
function reportRejection(
	target: Record<'query' | 'connect', AsyncMethod>,
	method: 'query' | 'connect',
	onResolved?: (value: unknown) => void,
): void {
	const original = target[method].bind(target);
	target[method] = (...args: unknown[]) => {
		if (args.some((arg) => typeof arg === 'function')) return original(...args);
		const startedAt = Date.now();
		return (async () => {
			try {
				const value = await original(...args);
				onResolved?.(value);
				return value;
			} catch (err) {
				report(err, method, Date.now() - startedAt);
				throw err;
			}
		})();
	};
}

/** pool を通るすべてのドライバエラーを記録する。エラーはそのまま呼び出し側へ投げ直す。 */
export function logDriverErrors(pool: object): void {
	const target = pool as PoolLike;
	const wrappedClients = new WeakSet<object>();

	reportRejection(target, 'query');
	// transaction は connect() で取り出した client に直接 query する。client は使い回されるので 1 度だけ包む。
	reportRejection(target, 'connect', (client) => {
		if (typeof client !== 'object' || client === null || wrappedClients.has(client)) return;
		wrappedClients.add(client);
		const taken = client as PoolLike;
		reportRejection(taken, 'query');
		// 貸し出し中は pg-pool が自分の listener を外すので、transaction 中の切断はここで受ける。
		taken.on('error', (err) => report(err, 'disconnect'));
	});
	// 待機中の接続が切れると pool が 'error' を出す。client / pool とも、listener が無いと
	// Node はプロセスごと落ちる。切れた接続は pg が pool から外し、次のクエリは新しい接続を使う。
	target.on('error', (err) => report(err, 'disconnect'));
}
