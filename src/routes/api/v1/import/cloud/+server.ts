// src/routes/api/v1/import/cloud/+server.ts
// PINコードによるクラウドインポートAPI

import { json } from '@sveltejs/kit';
import { asChildId, type CategoryId, type ChildId } from '#lib/domain/ids.ts';
import { redactStorageKeysInText } from '#lib/domain/storage-key-redaction.ts';
import { requireRole } from '#lib/server/auth/factory.ts';
import type { InsertChildActivityInput } from '#lib/server/db/types/index.ts';
import type { ErrorCode } from '#lib/server/errors.ts';
import { apiError, validationError } from '#lib/server/errors.ts';
import { logger } from '#lib/server/logger.ts';
import {
	archiveActivityQuotaOverflow,
	recordActivityQuotaArchiveMarker,
} from '#lib/server/services/activity-quota.ts';
import { isZipBytes, parseBackupZip } from '#lib/server/services/backup-archive.ts';
import type { CloudExportFetchFailure } from '#lib/server/services/cloud-export-service.ts';
import {
	CloudExportFetchError,
	consumeCloudExportDownload,
	fetchCloudExportByPin,
} from '#lib/server/services/cloud-export-service.ts';
import {
	importFamilyData,
	previewImport,
	validateExportData,
} from '#lib/server/services/import-service.ts';
import { replaceImportErrorResponse } from '#lib/server/services/replace-import-response.ts';
import { replaceImportAtomic } from '#lib/server/services/replace-import-service.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/v1/import/cloud?mode=preview|execute|replace
 * Body: { pinCode: string }
 *
 * テンプレートインポート: activities/checklists/specialRewards をマージ
 * フルインポート: 既存import-serviceのフローを利用
 */

/**
 * #4717: PIN 取得の失敗理由 → HTTP エラー種別 (ADR-0062 種別×手段マッピング)。
 * 新しい理由を追加したら型エラーになるので、分類漏れ (= 500 に落ちる) を構造的に防ぐ。
 */
const FETCH_FAILURE_TO_ERROR_CODE: Record<CloudExportFetchFailure, ErrorCode> = {
	'invalid-pin': 'VALIDATION_ERROR',
	expired: 'VALIDATION_ERROR',
	'download-limit': 'VALIDATION_ERROR',
	'not-ready': 'EXPORT_NOT_READY',
	'build-failed': 'EXPORT_FAILED',
	'data-missing': 'NOT_FOUND',
};

export const POST: RequestHandler = async ({ request, url, locals }) => {
	const context = locals.context;
	if (!context) {
		return json({ error: '認証が必要です' }, { status: 401 });
	}
	const tenantId = context.tenantId;
	requireRole(locals, ['owner', 'parent']);

	const mode = url.searchParams.get('mode') ?? 'preview';
	if (mode !== 'preview' && mode !== 'execute' && mode !== 'replace') {
		return validationError('mode は preview, execute, replace を指定してください');
	}

	// #2362 PR-3 (ADR-0055): template export は child 別 shape を持つ。
	// 取込時は ChildSelectionDialog で選択された targetChildIds を必須化 (per-child instance binding)。
	let body: { pinCode?: string; targetChildIds?: unknown[] };
	try {
		body = await request.json();
	} catch {
		return validationError('JSONの解析に失敗しました');
	}

	// #4867 adversarial round 7: **境界で大文字に正規化する**。redaction は
	// 「PIN は `PIN_CHARS` から生成するので必ず大文字」という前提に乗っているが、
	// client は `cloudImportPin.trim()` をそのまま送るので、`fetchCloudExportByPin` が
	// 内部で `toUpperCase()` する**手前**に小文字の複製が居座り、この関数の catch の
	// scope に入っていた。照合結果は変わらない (内部で同じ正規化をしている) が、
	// 「値が scope にあれば機械的に redact を通す」という本 PR の方針を成立させるには、
	// scope に置く値そのものを正規形にしておく必要がある。
	const pinCode = body.pinCode?.trim().toUpperCase();
	if (!pinCode || pinCode.length < 4) {
		return validationError('PINコードを入力してください');
	}

	const targetChildIds = Array.isArray(body.targetChildIds)
		? body.targetChildIds
				.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
				.map(asChildId)
		: undefined;

	// PINでクラウドデータ取得（#3376: full は ZIP バイナリになり得るため bytes で取得）
	let record: Awaited<ReturnType<typeof fetchCloudExportByPin>>['record'];
	let bytes: Uint8Array;
	try {
		const result = await fetchCloudExportByPin(pinCode);
		record = result.record;
		bytes = result.bytes;
	} catch (err) {
		// #4717: 失敗理由は型 (CloudExportFetchError.reason) で受ける。
		// 旧実装は message の文字列 match で分類しており、新しい理由 (生成待ち) が漏れて
		// 500「システムに問題が発生しました」になっていた (受け取る側が障害と誤認)。
		if (err instanceof CloudExportFetchError) {
			// pin-sink-ok: 型付きドメインエラーの顧客向け文言 (#4717 で reason を型で受ける形にした)。
			return apiError(FETCH_FAILURE_TO_ERROR_CODE[err.reason], err.message);
		}
		// #4867: **`record` / `pinCode` / `s3Key` が scope にある catch は機械的に全部通す**。
		// 「PIN が載ると証明できた経路だけ塞ぐ」で 3 ラウンド続けて取りこぼしたので、
		// 判断の線を「証明できたか」から「値が scope にあるか」へ動かした (adversarial 提案)。
		//
		// PIN を query 値として渡した先の例外 message は、PIN をそのまま含みうる
		// (実測: `pin <PIN> not found` 型 / local FS の絶対パス)。伏せてから出す。
		const msg = redactStorageKeysInText(err instanceof Error ? err.message : String(err));
		logger.error('[cloud-import] PIN検索失敗', { error: msg });
		return apiError('INTERNAL_ERROR', 'クラウドデータの取得に失敗しました');
	}

	// テンプレートインポート (per-child shape, ADR-0055)。template は常に JSON。
	if (record.exportType === 'template') {
		return handleTemplateImport(
			new TextDecoder().decode(bytes),
			tenantId,
			mode,
			record,
			targetChildIds,
		);
	}

	// フルインポート。#3376: 新形式は画像込み ZIP（完全復元）、旧形式は data.json（JSON、後方互換）。
	if (isZipBytes(bytes)) {
		return handleFullZipImport(bytes, tenantId, mode, record);
	}
	return handleFullImport(new TextDecoder().decode(bytes), tenantId, mode, record);
};

/**
 * #3376: 画像込み ZIP のクラウドフルインポート。
 * parseBackupZip で zip-bomb 防御 + manifest 整合性検証を行い、data.json + 静的ファイルを
 * importFamilyData で完全復元する（avatarUrl 貼替・zip-slip 防御は import-service が担う）。
 */
async function handleFullZipImport(
	zipBytes: Uint8Array,
	tenantId: string,
	mode: string,
	record: Awaited<ReturnType<typeof fetchCloudExportByPin>>['record'],
): Promise<Response> {
	const parsed = await parseBackupZip(zipBytes);
	if (!parsed.ok) {
		return apiError('VALIDATION_ERROR', parsed.error);
	}
	const { body, staticFiles } = parsed.value;

	const validation = validateExportData(body);
	if (!validation.valid) {
		return apiError('VALIDATION_ERROR', validation.error);
	}

	if (mode === 'preview') {
		const preview = await previewImport(validation.data, tenantId);
		return json({ ok: true, preview: { exportType: 'full', ...preview } });
	}

	if (mode === 'execute') {
		try {
			const result = await importFamilyData(validation.data, tenantId, staticFiles);
			// #3405-2 consume-on-success: import 成功後に DL を消費する。旧実装は import 前に消費して
			// いたため、import 失敗時に「データ未取込 + DL 回数消費」が両立して quota を無駄に失っていた。
			await consumeCloudExportDownload(record);
			return json({ ok: true, result: { exportType: 'full', ...result } });
		} catch (err) {
			logger.error('[cloud-import] フル ZIP インポート失敗', {
				error: redactStorageKeysInText(String(err)),
			});
			return apiError('INTERNAL_ERROR', 'フルインポートに失敗しました');
		}
	}

	// replace
	try {
		// #3326: clear + import を原子境界で実行し、途中失敗時は旧データを必ず復元する。
		logger.info('[cloud-import] 置換インポート開始 (ZIP, 原子化)', { context: { tenantId } });
		const result = await replaceImportAtomic(validation.data, tenantId, staticFiles);
		// #3405-2 consume-on-success: 置換成功後に DL を消費する。replaceImportAtomic は失敗時に旧データを
		// 保全する (#3326) ため、失敗時は「データ保全 + DL 未消費」となり quota + データの二重損失を防ぐ。
		await consumeCloudExportDownload(record);
		return json({ ok: true, result: { exportType: 'full', ...result } });
	} catch (err) {
		// #4752: 失敗種別 → HTTP / 文言の対応は replace-import-response に集約 (3 経路で同一)。
		const mapped = replaceImportErrorResponse(err, '[cloud-import]');
		if (mapped) return mapped;
		logger.error('[cloud-import] 置換 ZIP インポート失敗', {
			error: redactStorageKeysInText(String(err)),
		});
		return apiError('INTERNAL_ERROR', '置換インポートに失敗しました');
	}
}

/**
 * クラウドテンプレート取込の書き込み計画を作る (#4693 QM 再レビュー、複雑度分離)。
 *
 * 各取込先 child について「その child にまだ無い名前」だけを instance 化する。
 * `source` は指定しない = repo 既定 `seed` (activity-source.ts #3669 SSOT)。PIN 共有で他家族から
 * 来るテンプレートはプリセット取込と同じ扱いで、custom quota を消費しない。
 */
async function planTemplateWrites<
	T extends {
		name: string;
		categoryId: CategoryId;
		icon: string;
		basePoints: number;
		triggerHint?: string | null;
		isMainQuest?: number;
		priority?: 'must' | 'optional';
	},
>(
	targetChildIds: readonly ChildId[],
	activities: readonly T[],
	findExisting: (childId: ChildId) => Promise<{ name: string }[]>,
): Promise<{
	childInputsByChild: Map<ChildId, InsertChildActivityInput[]>;
	plannedNewNames: Set<string>;
}> {
	const childInputsByChild = new Map<ChildId, InsertChildActivityInput[]>();
	const plannedNewNames = new Set<string>();
	for (const cid of targetChildIds) {
		const existingNames = new Set((await findExisting(cid)).map((a) => a.name));
		const inputs: InsertChildActivityInput[] = activities
			.filter((a) => !existingNames.has(a.name))
			.map((a) => ({
				childId: cid,
				name: a.name,
				categoryId: a.categoryId,
				icon: a.icon,
				basePoints: a.basePoints,
				triggerHint: a.triggerHint ?? null,
				isMainQuest: a.isMainQuest ?? 0,
				priority: a.priority ?? 'optional',
				sourcePresetId: null,
			}));
		for (const input of inputs) plannedNewNames.add(input.name);
		childInputsByChild.set(cid, inputs);
	}
	return { childInputsByChild, plannedNewNames };
}

/**
 * テンプレートインポート (per-child instance, #2362 PR-3 / ADR-0055)
 *
 * 入力 shape (cloud-export-service v2.0.0 が出力):
 *   { activitiesByChild: [{ childId, childNickname, activities: [...] }], checklistTemplates: [...] }
 *
 * 取込フロー (PO 判断 A 案):
 *   1. preview: 集計のみ (childIds 不要)
 *   2. execute: targetChildIds 必須 (ChildSelectionDialog で選択された復元先 child)
 *      - 旧 export の各 child の activities を targetChildIds の各 child に instance 化
 *      - 同名 activity は per-child で重複スキップ (`source: 'cloud-import'`)
 *      - childId 元情報は捨てる (復元先 child が SSOT)
 */
async function handleTemplateImport(
	dataStr: string,
	tenantId: string,
	mode: string,
	record: Awaited<ReturnType<typeof fetchCloudExportByPin>>['record'],
	targetChildIds: ChildId[] | undefined,
): Promise<Response> {
	const description = record.description;
	type TemplateActivity = {
		name: string;
		categoryId: CategoryId;
		icon: string;
		basePoints: number;
		triggerHint?: string | null;
		isMainQuest?: number;
		priority?: 'must' | 'optional';
	};
	type TemplateChildBucket = {
		childId: ChildId;
		childNickname?: string;
		activities: TemplateActivity[];
	};
	let templateData: {
		format: string;
		version: string;
		activitiesByChild?: TemplateChildBucket[];
		checklistTemplates?: Array<{
			name: string;
			items: Array<{ name: string; icon: string }>;
		}>;
	};

	try {
		templateData = JSON.parse(dataStr);
	} catch {
		return apiError('VALIDATION_ERROR', 'テンプレートデータの解析に失敗しました');
	}

	if (templateData.format !== 'ganbari-quest-template') {
		return apiError('VALIDATION_ERROR', 'テンプレート形式が不正です');
	}
	if (templateData.version !== '2.0.0') {
		return apiError(
			'VALIDATION_ERROR',
			`サポートされていないテンプレートバージョンです (version=${String(templateData.version)})`,
		);
	}

	const childBuckets = Array.isArray(templateData.activitiesByChild)
		? templateData.activitiesByChild
		: [];
	const totalActivitiesInTemplate = childBuckets.reduce(
		(sum, bucket) => sum + (Array.isArray(bucket.activities) ? bucket.activities.length : 0),
		0,
	);
	const checklistsCount = templateData.checklistTemplates?.length ?? 0;

	if (mode === 'preview') {
		return json({
			ok: true,
			preview: {
				exportType: 'template',
				description,
				activities: totalActivitiesInTemplate,
				activitiesByChild: childBuckets.map((b) => ({
					childId: b.childId,
					childNickname: b.childNickname ?? null,
					activityCount: Array.isArray(b.activities) ? b.activities.length : 0,
				})),
				checklistTemplates: checklistsCount,
			},
		});
	}

	// execute: ChildSelectionDialog 経由で復元先 child が指定されている必要がある
	if (!targetChildIds || targetChildIds.length === 0) {
		return apiError(
			'VALIDATION_ERROR',
			'取込先のお子さまを 1 人以上選択してください (targetChildIds 必須)',
		);
	}

	try {
		const { getRepos } = await import('#lib/server/db/factory.ts');
		const repos = getRepos();

		// 復元先 child の所有権検証 (cross-tenant access 防止)
		const ownedChildren = await repos.child.findAllChildren(tenantId);
		const ownedChildIds = new Set(ownedChildren.map((c) => c.id));
		const invalidIds = targetChildIds.filter((id) => !ownedChildIds.has(id));
		if (invalidIds.length > 0) {
			return apiError(
				'VALIDATION_ERROR',
				`指定されたお子さまが見つかりません (invalid: ${invalidIds.join(',')})`,
			);
		}

		// 旧 export の活動を平坦化 (childId 元情報は捨てる、復元先 child が SSOT)
		const flatActivities: TemplateActivity[] = childBuckets.flatMap((b) =>
			Array.isArray(b.activities) ? b.activities : [],
		);
		// 同名 dedup (取込側で重複を吸収、ChildSelectionDialog で複数 child 選択時の整合保持)
		const uniqByName = new Map<string, TemplateActivity>();
		for (const act of flatActivities) {
			if (!uniqByName.has(act.name)) uniqByName.set(act.name, act);
		}

		let activitiesCreated = 0;
		const checklistsCreated = 0;

		// #4693 (QM #4784 → PO 回答 2026-09-03 #2): クラウドテンプレート取込も他の取込経路と同じ
		// quota 判定を通す。先に全 child の書き込み計画を作り、上限超過分は **捨てずに archived で**
		// insert する (復元は顧客のデータを落とさない)。source は activity-source.ts (#3669 SSOT) の
		// とおり repo 既定 `seed` (PIN 共有で他家族からも来るテンプレートは、プリセット取込と同じ
		// 扱い = quota を消費しないので、通常は archived にならない)。
		const { childInputsByChild, plannedNewNames } = await planTemplateWrites(
			targetChildIds,
			Array.from(uniqByName.values()),
			(cid) => repos.childActivity.findActivitiesByChild(cid, tenantId),
		);
		const quota = await archiveActivityQuotaOverflow(tenantId, childInputsByChild, plannedNewNames);
		// `message` が空 = 上限に触れていない。空でなければ archived が 0 でも返す
		// (プラン判定を省いて全件有効で入れた、を黙らせない)。
		const activityQuota = quota.message === '' ? undefined : quota;

		// per-child instance bulk insert
		// #4693 (QM 再レビュー 3 巡目): 耐久記録には **実際に書けた** 保管行数を載せる。
		// bulk が throw したら外側 catch で 500 になり記録まで到達しないので、
		// ここで数えた値は「書けた分」と一致する。
		let archivedWritten = 0;
		for (const inputs of childInputsByChild.values()) {
			if (inputs.length > 0) {
				const created = await repos.childActivity.insertActivitiesBulk(inputs, tenantId);
				activitiesCreated += created.length;
				archivedWritten += inputs.filter((i) => i.isArchived === 1).length;
			}
		}

		// #4693 (QM 再レビュー): 保管した分の耐久記録を残す (実書き込みのあと)。行の
		// `archived_reason` では「親が自分で選んだ保管」と区別が付かないため。
		if (archivedWritten > 0) {
			await recordActivityQuotaArchiveMarker(tenantId, quota, archivedWritten);
		}

		// #3405-2 consume-on-success: 全 child への取込が成功した後に DL を消費する。旧実装は取込前に
		// 消費していたため、bulk insert 途中失敗で「未取込 + DL 回数消費」が両立して quota を無駄に失っていた。
		await consumeCloudExportDownload(record);

		logger.info('[cloud-import] テンプレートインポート完了', {
			context: {
				tenantId,
				activitiesCreated,
				checklistsCreated,
				targetChildCount: targetChildIds.length,
				archived: quota.archived,
			},
		});

		return json({
			ok: true,
			result: {
				exportType: 'template',
				activitiesCreated,
				checklistsCreated,
				targetChildIds,
				// #4693 (PO 回答 2026-09-03 #2): プラン上限で archived として取り込んだ分
				// (入った数 / 保管した数 / 理由 + アップグレード導線)。0 件なら省略
				activityQuota,
			},
		});
	} catch (err) {
		logger.error('[cloud-import] テンプレートインポート失敗', {
			error: redactStorageKeysInText(String(err)),
		});
		return apiError('INTERNAL_ERROR', 'テンプレートのインポートに失敗しました');
	}
}

async function handleFullImport(
	dataStr: string,
	tenantId: string,
	mode: string,
	record: Awaited<ReturnType<typeof fetchCloudExportByPin>>['record'],
): Promise<Response> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(dataStr);
	} catch {
		return apiError('VALIDATION_ERROR', 'バックアップデータの解析に失敗しました');
	}

	const validation = validateExportData(parsed);
	if (!validation.valid) {
		return apiError('VALIDATION_ERROR', validation.error);
	}

	if (mode === 'preview') {
		const preview = await previewImport(validation.data, tenantId);
		return json({ ok: true, preview: { exportType: 'full', ...preview } });
	}

	if (mode === 'execute') {
		try {
			const result = await importFamilyData(validation.data, tenantId);
			// #3405-2 consume-on-success: import 成功後に DL を消費する (失敗時は quota を消費しない)。
			await consumeCloudExportDownload(record);
			return json({ ok: true, result: { exportType: 'full', ...result } });
		} catch (err) {
			logger.error('[cloud-import] フルインポート失敗', {
				error: redactStorageKeysInText(String(err)),
			});
			return apiError('INTERNAL_ERROR', 'フルインポートに失敗しました');
		}
	}

	// replace
	try {
		// #3326: clear + import を原子境界で実行し、途中失敗時は旧データを必ず復元する。
		logger.info('[cloud-import] 置換インポート開始 (原子化)', { context: { tenantId } });
		const result = await replaceImportAtomic(validation.data, tenantId);
		// #3405-2 consume-on-success: 置換成功後に DL を消費する (replaceImportAtomic は失敗時に旧データを
		// 保全するため、失敗時は quota + データの二重損失を防ぐ)。
		await consumeCloudExportDownload(record);
		return json({ ok: true, result: { exportType: 'full', ...result } });
	} catch (err) {
		// #4752: 失敗種別 → HTTP / 文言の対応は replace-import-response に集約 (3 経路で同一)。
		const mapped = replaceImportErrorResponse(err, '[cloud-import]');
		if (mapped) return mapped;
		logger.error('[cloud-import] 置換インポート失敗', {
			error: redactStorageKeysInText(String(err)),
		});
		return apiError('INTERNAL_ERROR', '置換インポートに失敗しました');
	}
}
