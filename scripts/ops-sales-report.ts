// scripts/ops-sales-report.ts — 営業レポート (前日の新規登録など) の本文を書き出す CLI
//
// 集計と文面の SSOT は src/lib/server/services/sales-report-service.ts。sales-report.yml が使う。
// 動きが無い日はファイルを作らない (= 送らない)。`--force` で必ず書き出す。
//
//   DATA_SOURCE=dsql DSQL_ENDPOINT=... npx tsx scripts/ops-sales-report.ts --out report.txt [--force]

import { writeFileSync } from 'node:fs';
import {
	formatSalesReportText,
	getSalesReport,
	hasSalesActivity,
} from '../src/lib/server/services/sales-report-service';

async function main(): Promise<void> {
	const argv = process.argv.slice(2);
	const outIndex = argv.indexOf('--out');
	const out = outIndex === -1 ? undefined : argv[outIndex + 1];
	if (!out || out.startsWith('--')) {
		throw new Error('--out <ファイルパス> が必要です');
	}

	const report = await getSalesReport();
	if (!hasSalesActivity(report) && !argv.includes('--force')) {
		console.log(`[ops-sales-report] ${report.date}: 新規登録・無料体験の開始なし。送りません`);
		return;
	}
	writeFileSync(out, `${formatSalesReportText(report)}\n`);
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error('[ops-sales-report] 失敗:', err);
		process.exit(1);
	});
