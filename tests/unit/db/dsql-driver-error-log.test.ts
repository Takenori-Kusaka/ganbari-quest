// tests/unit/db/dsql-driver-error-log.test.ts
// DB エラーの本当の理由 (接続切断 / SQLSTATE) が、呼び出し側の書き方に依らずログに残ることを固定する。
// pool と Drizzle は実物を使い、DB との通信だけを差し替える (Drizzle の包み方が変わっても検知するため)。

import { EventEmitter } from 'node:events';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
// @ts-expect-error @types/pg 未導入 (connection.ts と同じ前提)
import pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('#lib/server/logger.ts', () => ({ logger: { warn } }));

import { logDriverErrors } from '../../../src/lib/server/db/dsql/driver-error-log';

/** 次の query / connect を失敗させるエラー。null なら成功する。 */
let connectError: Error | null;
let queryError: Error | null;
let clients: FakeClient[];

type Callback = (err: Error | null, res?: unknown) => void;

class FakeClient extends EventEmitter {
	/** pg-pool は false の接続を使い回さず捨てる */
	_queryable = true;
	constructor() {
		super();
		clients.push(this);
	}
	connect(cb: Callback) {
		setImmediate(() => cb(connectError));
	}
	query(config: { text?: string } | string, values?: unknown, cb?: Callback) {
		const text = typeof config === 'string' ? config : config.text;
		// transaction の BEGIN / ROLLBACK は成功させ、本体の SQL だけを失敗させる
		const err = /^(begin|commit|rollback)/i.test(text ?? '') ? null : queryError;
		const callback = typeof values === 'function' ? (values as Callback) : cb;
		if (callback) {
			setImmediate(() => callback(err, { rows: [] }));
			return undefined;
		}
		return err ? Promise.reject(err) : Promise.resolve({ rows: [] });
	}
	end(cb?: () => void) {
		cb?.();
	}
	ref() {}
	unref() {}
}

function setup() {
	const pool = new pg.Pool({ Client: FakeClient } as never);
	logDriverErrors(pool);
	return { pool: pool as unknown as EventEmitter, db: drizzle(pool) };
}

const driverError = (message: string, props: object = {}) =>
	Object.assign(new Error(message), props);

describe('logDriverErrors', () => {
	beforeEach(() => {
		warn.mockClear();
		connectError = null;
		queryError = null;
		clients = [];
	});

	it('クエリ中の接続切断の理由を 1 回だけ記録し、エラーは呼び出し側へ届く', async () => {
		queryError = driverError('Connection terminated unexpectedly');
		const { db } = setup();

		await expect(db.execute(sql`select 1`)).rejects.toThrow(/Failed query/);

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[1]).toMatchObject({
			error: 'Connection terminated unexpectedly',
			context: { phase: 'query' },
		});
	});

	it('接続の確立に失敗した理由を code つきで記録する', async () => {
		connectError = driverError('connect ETIMEDOUT', { code: 'ETIMEDOUT' });
		const { db } = setup();

		await expect(db.execute(sql`select 1`)).rejects.toThrow();

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[1]).toMatchObject({
			error: 'connect ETIMEDOUT',
			context: { code: 'ETIMEDOUT' },
		});
	});

	it('transaction の中の失敗も記録し、接続を使い回しても二重に記録しない', async () => {
		const { db } = setup();
		await db.transaction(async (tx) => tx.execute(sql`select 1`));
		queryError = driverError('boom', { code: 'XX000' });

		await expect(db.transaction(async (tx) => tx.execute(sql`select 2`))).rejects.toThrow();

		expect(clients).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[1]).toMatchObject({ context: { phase: 'query', code: 'XX000' } });
	});

	it('待機中の接続が切れてもプロセスを落とさず、理由を記録する', async () => {
		const { db } = setup();
		await db.execute(sql`select 1`);

		expect(() => clients[0]?.emit('error', driverError('read ECONNRESET'))).not.toThrow();

		expect(warn.mock.calls[0]?.[1]).toMatchObject({
			error: 'read ECONNRESET',
			context: { phase: 'idle' },
		});
	});

	it.each(['40001', '23505'])('正常系で起きる %s は記録しない', async (code) => {
		queryError = driverError('expected', { code });
		const { db } = setup();

		await expect(db.execute(sql`select 1`)).rejects.toThrow();

		expect(warn).not.toHaveBeenCalled();
	});

	it('行の値を含みうる detail は記録しない', async () => {
		queryError = driverError('violates check constraint', {
			code: '23514',
			detail: 'Failing row contains (たろう, 7).',
		});
		const { db } = setup();

		await expect(db.execute(sql`select 1`)).rejects.toThrow();

		expect(warn).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(warn.mock.calls)).not.toContain('たろう');
	});
});
