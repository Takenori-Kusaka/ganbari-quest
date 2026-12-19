// tests/unit/db/pglite-nuc-data-compat.test.ts
// #5134 監査 Blocking: PGlite の版を上げると、NUC 本番の既存データ (`data/pglite`) を開けなくなることがある。
//
// PostgreSQL のデータディレクトリは、作った PostgreSQL と同じ major 版でしか開けない。
// PGlite は版ごとに中の PostgreSQL を同梱しており、0.6.0 で PostgreSQL 18 → 19 に上がった。
// 0.5.9 (PostgreSQL 18) で作ったデータを 0.6.3 で開くと
// `FATAL: database files are incompatible with server` で起動に失敗する (監査で再現済み)。
//
// NUC 本番は cutover 後も同じ `data/pglite` を使い続け、main への merge で自動 deploy される。
// staging (`deploy-nuc-staging.yml`) は毎回データを作り直すため、この失敗を検出できない。
// そこで「入っている PGlite が書くデータの major 版」が、NUC 本番のデータの major 版と一致することを固定する。
//
// この test が落ちたら: PGlite の版を戻す。major 版を上げる必要があるなら、
// 書き出し → 新しい版で読み込み の移行手順を同じ PR で用意し、下の定数を更新する
// (`data/pglite` を消して cutover をやり直さない。cutover 以降の記録が失われる。docs/runbooks/nuc-pglite-cutover.md)。

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';

/** NUC 本番の `data/pglite` を作った PostgreSQL の major 版 (PGlite 0.5.x 系)。 */
const NUC_DATA_PG_MAJOR = 18;

describe('PGlite と NUC 本番データの互換 (#5134)', () => {
	let dataDir: string | null = null;

	afterEach(() => {
		if (dataDir) rmSync(dataDir, { recursive: true, force: true });
		dataDir = null;
	});

	it('入っている PGlite の PostgreSQL major 版が、NUC 本番データの major 版と一致する', async () => {
		const db = new PGlite();
		try {
			const { rows } = await db.query<{ server_version_num: string }>('SHOW server_version_num');
			const major = Math.floor(Number(rows[0]?.server_version_num) / 10000);
			expect(major).toBe(NUC_DATA_PG_MAJOR);
		} finally {
			await db.close();
		}
	});

	it('ディスクに書くデータディレクトリの PG_VERSION が NUC 本番データと同じ major 版になる', async () => {
		dataDir = mkdtempSync(join(tmpdir(), 'pglite-nuc-compat-'));
		const db = new PGlite(dataDir);
		await db.exec('CREATE TABLE compat_marker (id int PRIMARY KEY)');
		await db.close();

		const onDisk = readFileSync(join(dataDir, 'PG_VERSION'), 'utf8').trim();
		expect(onDisk).toBe(String(NUC_DATA_PG_MAJOR));
	});
});
