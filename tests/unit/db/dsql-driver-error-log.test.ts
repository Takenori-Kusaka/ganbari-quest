// tests/unit/db/dsql-driver-error-log.test.ts
// DB エラーの本当の理由 (接続切断 / SQLSTATE) が、呼び出し側の書き方に依らずログに残ることを固定する。
// pool と Drizzle は実物を使い、DB との通信だけを差し替える (Drizzle の包み方が変わっても検知するため)。

import { EventEmitter, once } from 'node:events';
import { type AddressInfo, createServer, type Socket } from 'node:net';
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
			context: { phase: 'disconnect' },
		});
	});

	it('transaction の途中で接続が切れてもプロセスを落とさず、1 回だけ記録し、次は新しい接続で成功する', async () => {
		const { db } = setup();
		const lost = driverError('Connection terminated unexpectedly');

		await expect(
			db.transaction(async (tx) => {
				await tx.execute(sql`select 1`);
				const client = clients[0] as FakeClient;
				// 実物の pg は切断後の client を _queryable = false にして 'error' を出す
				client._queryable = false;
				queryError = lost;
				client.emit('error', lost);
				await tx.execute(sql`select 2`);
			}),
		).rejects.toThrow();
		queryError = null;
		await db.execute(sql`select 3`);

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[1]).toMatchObject({
			error: 'Connection terminated unexpectedly',
			context: { phase: 'disconnect' },
		});
		expect(clients).toHaveLength(2);
	});

	it('transaction で使った接続が待機中に切れても 1 回だけ記録する', async () => {
		const { db } = setup();
		await db.transaction(async (tx) => tx.execute(sql`select 1`));

		clients[0]?.emit('error', driverError('read ECONNRESET'));

		expect(warn).toHaveBeenCalledTimes(1);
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

/** pg の簡易クエリにだけ応答するサーバー。SQL に `cut` を含むと応答せずに切断する。 */
async function startServer() {
	const sockets = new Set<Socket>();
	const message = (type: string, body: Buffer) => {
		const length = Buffer.alloc(4);
		length.writeInt32BE(body.length + 4);
		return Buffer.concat([Buffer.from(type), length, body]);
	};
	const ready = message('Z', Buffer.from('I'));
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.on('error', () => {});
		let started = false;
		socket.on('data', (data) => {
			if (!started) {
				started = true;
				socket.write(Buffer.concat([message('R', Buffer.alloc(4)), ready]));
			} else if (data.includes('cut')) {
				socket.destroy();
			} else if (data[0] === 0x51) {
				socket.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), ready]));
			}
		});
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const pool = new pg.Pool({
		host: '127.0.0.1',
		port: (server.address() as AddressInfo).port,
		user: 'test',
		database: 'test',
		ssl: false,
	});
	logDriverErrors(pool);
	const dropAll = () => {
		for (const socket of sockets) socket.destroy();
		sockets.clear();
	};
	const close = async () => {
		await pool.end();
		server.close();
	};
	return { db: drizzle(pool), dropAll, close };
}

// 実物の pg client で確かめる。listener が漏れると未捕捉の 'error' になり、vitest が fail する。
describe('logDriverErrors (実物の pg client + TCP)', () => {
	beforeEach(() => warn.mockClear());

	it.each([
		['クエリの途中', async () => {}, sql`select 'cut'`],
		[
			'クエリとクエリの間',
			async (dropAll: () => void) => {
				dropAll();
				await vi.waitFor(() => expect(warn).toHaveBeenCalled());
			},
			sql`select 2`,
		],
	])('transaction の%sで切断されても理由が残り、次のクエリは成功する', async (_name, between, next) => {
		const { db, dropAll, close } = await startServer();

		await expect(
			db.transaction(async (tx) => {
				await tx.execute(sql`select 1`);
				await between(dropAll);
				await tx.execute(next);
			}),
		).rejects.toThrow();

		expect(warn.mock.calls[0]?.[1]).toMatchObject({
			error: expect.stringMatching(/terminated|ECONNRESET/),
			context: { phase: 'disconnect' },
		});
		await expect(db.execute(sql`select 3`)).resolves.toBeDefined();
		await close();
	});
});
