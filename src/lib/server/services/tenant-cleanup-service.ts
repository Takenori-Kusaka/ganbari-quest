// src/lib/server/services/tenant-cleanup-service.ts
// テナントデータクリーンアップ共通ヘルパー (#739)
//
// このモジュールは「テナント配下のデータを削除する」ための共通ユーティリティを提供する。
// 設計意図: account-deletion-service と data-service の双方から呼び出される "下位関数"
// を一箇所に集約し、削除スコープの不整合を防ぐ。
//
// ## 削除スコープ
//
// - `deleteAllChildrenData(tenantId)`:
//     - children テーブル + ファイル（アバター/音声/画像）
//     - child_repo のカスケード削除経由で子供に紐づく全データ（activity_logs,
//       point_ledger, statuses, status_history, stamp_cards, stamp_entries,
//       child_achievements, login_streaks, character_images, evaluations,
//       special_rewards, checklist_logs, checklist_overrides）が消える。
//
// - `deleteTenantScopedData(tenantId)`:
//     - children に紐づかない "テナント直下" のレコードを削除する。
//     - activities / viewerTokens / cloudExports / pushSubscriptions /
//       voice / settings / checklists (templates+items) / dailyMissions /
//       evaluations (rest_days) / points / stampCards / statuses /
//       loginBonuses / specialRewards (templates) / activityPref /
//       activityMastery / message / trialHistory /
//       siblingChallenge / siblingCheer /
//       reportDailySummary / image。
//       (#2295 で tenantEvent / seasonEvent 削除済 2026-05-19 / #3213 で autoChallenge 削除済)
//
// ## 呼び出し側の使い分け
//
// - **「家族のデータを全部クリアしたい」（admin/settings の「データ全削除」）**
//     → `deleteAllChildrenData` + `deleteTenantScopedData` の両方を呼ぶ
//     → テナント・ユーザー・メンバーシップ・招待は残す（再利用するため）
//
// - **「アカウントを完全に削除したい」（/admin/account/delete）**
//     → 上記に加えて メンバーシップ / 招待 / Cognito / tenant レコード
//        も削除する（`fullTenantDeletion` で実装）

import type { ChildId } from '#lib/domain/ids.ts';
import { redactStorageKey, redactStorageKeysInText } from '#lib/domain/storage-key-redaction.ts';
import { getRepos } from '#lib/server/db/factory.ts';
import { logger } from '#lib/server/logger.ts';
import { invalidateRequestCaches } from '#lib/server/request-context.ts';
import { deleteChildFiles } from './child-service';
import { getSettingsKeysToKeepDuringDeletion } from './soft-delete-keys';

const repos = () => getRepos();

/**
 * #4338: 機微 settings (判定 3 キー以外) の削除に失敗したことを表す log 行の検索語。
 *
 * この失敗は「退会処理中なのに `pin_hash` / `session_token` が残っている」状態を意味するため、
 * 他の best-effort 削除 (warn) と区別して error で出す。処理自体は止めない。
 *
 * **翌日の再実行で回復するとは限らない**。soft-delete sentinel を持つ経路
 * (`grace-expiry` / `manual`) は `families` 行と判定材料が残るので cron が再び拾って完遂するが、
 * free プランの即時削除 (`immediate`) は sentinel を持たず母集団に入らないため自己回復しない。
 * 経路の区別と対処は `docs/runbooks/grace-period-deletion-operations.md` §3。
 */
export const SENSITIVE_SETTINGS_DELETE_FAILURE_LOG_TERM =
	'[tenant-cleanup] 機微 settings の削除失敗 (認証情報が残存)';

/**
 * 子供の DB 削除に 1 件でも失敗したことを表す (#4696)。
 *
 * 旧実装は失敗を warn で握り潰して「成功件数」だけを返していたため、FK 制約で子供を消せなくても
 * 画面には「完了しました」と出て、実際には子供・活動ログが残っていた (置換インポートでは
 * 旧データが残ったまま新データが入り二重化した)。全 child を試行したうえで、1 件でも失敗したら
 * 本エラーを送出し、呼び出し側 (API / 置換インポートの原子境界) に失敗として伝える。
 */
export class ChildDeletionFailedError extends Error {
	constructor(
		readonly failures: { childId: ChildId; error: string }[],
		readonly deleted: number,
	) {
		super(`子供データの削除に失敗しました (${failures.length} 件)`);
		this.name = 'ChildDeletionFailedError';
	}
}

/**
 * テナント内の全子供データとファイルを削除する。
 *
 * 子供に紐づく全表 (`child-scoped-tables.ts` の SSOT) は repo の `deleteChild` が単一 txn で消す。
 *
 * ファイル削除と DB 削除は独立してエラーハンドリングされるため、
 * ストレージ側のファイル削除が失敗しても DB 側の子供削除は実行される
 * (ファイルは再生成不能でも「消えていない」だけで、DB の一貫性は損なわない)。
 *
 * @returns 削除に成功した子供の件数（DB レコード基準）
 * @throws {ChildDeletionFailedError} DB 削除に 1 件でも失敗した場合 (全件試行した後に送出)
 */
export async function deleteAllChildrenData(tenantId: string): Promise<number> {
	const children = await repos().child.findAllChildren(tenantId);
	let deleted = 0;
	const failures: { childId: ChildId; error: string }[] = [];

	// 1. ファイル削除（失敗は warn ログのみで処理続行）
	for (const child of children) {
		try {
			await deleteChildFiles(child.id, tenantId);
		} catch (err) {
			logger.warn(`[tenant-cleanup] 子供ファイル削除失敗 childId=${child.id}: ${String(err)}`);
		}
	}

	// 2. DB レコード削除（子供に紐づく全表を repo が単一 txn で削除する）
	for (const child of children) {
		try {
			await repos().child.deleteChild(child.id, tenantId);
			deleted++;
		} catch (err) {
			// 1 件の失敗で残りを諦めない (消せるものは消す)。ただし最後に必ず throw する。
			logger.error(`[tenant-cleanup] 子供DB削除失敗 childId=${child.id}: ${String(err)}`);
			failures.push({ childId: child.id, error: String(err) });
		}
	}

	if (failures.length > 0) {
		throw new ChildDeletionFailedError(failures, deleted);
	}
	return deleted;
}

/**
 * テナントスコープの全データを削除する（子供・認証以外）。
 *
 * 各リポジトリの deleteByTenantId / findByTenant + deleteById 系メソッドを使って
 * テナント配下のレコードをクリーンアップする。各リポジトリの削除は独立しており、
 * 個別の失敗が他の削除をブロックしない（warn ログを残して継続）。
 *
 * テナント直下のメタデータ（trial_history, specialReward templates, settings,
 * checklist templates 等）もここで削除されるため、クリア後のユーザーは
 * トライアルを再度使えないか、使えてしまうかが確定する。
 *
 * @param opts.deferSettings
 *   #4327 / #4338: `settings` のうち **{@link getSettingsKeysToKeepDuringDeletion} の
 *   キーだけ**を消さずに残す (それ以外はここで消す。
 *   {@link deleteTenantSettingsExceptJudgmentKeys})。`settings` は soft-delete 判定材料
 *   (`soft_deleted_at` / `physical_deletion_date`) と配信抑止記録
 *   (`marketing_unsubscribed_at` 等) を保持しており、これを消した後に後続ステップが
 *   失敗すると「`families` は残るが判定材料が無い」宙吊り行 (#4327) や
 *   「配信停止したまま退会中の家族に販促メールが再開する」窓 (#4338) ができる。
 *   full deletion 経路は本 flag を立て、`families` 行を消した**後**に
 *   {@link deleteTenantSettings} を呼ぶ。
 *
 * @returns 削除を試みた操作数（エラーを含む）
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 複雑なビジネスロジックのため、別 Issue でリファクタ予定
export async function deleteTenantScopedData(
	tenantId: string,
	opts?: { deferSettings?: boolean },
): Promise<number> {
	let deleted = 0;
	const r = repos();

	// #3693: 児童一覧を先頭で 1 回だけ解決し、以降の per-child ループと
	// DynamoDB backend の deleteByTenantId 群 (child partition Query 化) で共有する。
	// childIds には archived 児童も含める (旧 Scan 実装の削除範囲と同一に保つ)。
	// 列挙に失敗した場合は childIds を undefined のまま渡し、各 repo の Scan fallback で
	// 削除完全性を優先する (退会 = 法的要請を伴う CUJ のため取り漏らし禁止)。
	// 児童 0 人時も undefined (orphan child partition の残骸まで Scan で拾う)。
	let children: Awaited<ReturnType<typeof r.child.findAllChildren>> = [];
	let childIds: readonly ChildId[] | undefined;
	try {
		const [activeChildren, archivedChildren] = await Promise.all([
			r.child.findAllChildren(tenantId),
			r.child.findArchivedChildren(tenantId),
		]);
		children = activeChildren;
		const all = [...activeChildren, ...archivedChildren];
		childIds = all.length > 0 ? all.map((c) => c.id) : undefined;
	} catch (err) {
		logger.warn(`[tenant-cleanup] children 列挙失敗 (Scan fallback で継続): ${String(err)}`);
	}

	// Activities (#2362 PR-3 / ADR-0055): per-child instance loop
	// 旧 tenant-wide enumeration を child loop + per-child deleteActivity(id, childId, tenantId) に置換。
	// 旧 activities table drop (Phase 7b-2) 後、child cascade delete に委譲予定。
	try {
		for (const child of children) {
			const activities = await r.childActivity.findActivitiesByChild(child.id, tenantId, {
				includeArchived: true,
			});
			for (const act of activities) {
				await r.childActivity.deleteActivity(act.id, child.id, tenantId);
				deleted++;
			}
		}
	} catch (err) {
		logger.warn(`[tenant-cleanup] activities (per-child) 削除失敗: ${String(err)}`);
	}

	// Viewer tokens（findByTenant + deleteById 可能）
	try {
		const tokens = await r.viewerToken.findByTenant(tenantId);
		for (const token of tokens) {
			await r.viewerToken.deleteById(token.id, tenantId);
			deleted++;
		}
	} catch (err) {
		logger.warn(`[tenant-cleanup] viewerTokens 削除失敗: ${String(err)}`);
	}

	// Cloud exports（findByTenant + deleteById 可能）
	// #3868: DB 行削除の前に S3 実体 (backup ZIP = 子供名・アバター・音声を含む完全 PII) を削除する。
	// cloudExport の s3Key は `exports/${tenantId}/...` で fullTenantDeletion の
	// `tenants/${tenantId}/` prefix 一括削除の外側にあるため、ここで明示削除しないと退会後も
	// S3 lifecycle (30 日) の失効まで孤児として滞留する。個別削除
	// (cloud-export-service.deleteCloudExport) と同一手段 storage.purgeByPrefix を再利用する。
	//
	// #4724: バージョニング有効化後は **purge (全バージョン削除)** を使う。`deleteByPrefix` は
	// delete marker を立てるだけで、非現行バージョンは lifecycle の 30 日まで残る = 本 block が
	// #3868 で塞いだ「退会後も完全 PII を含む ZIP が滞留する」がそのまま再発する。
	try {
		const exports = await r.cloudExport.findByTenant(tenantId);
		for (const exp of exports) {
			// S3 削除は best-effort: 失敗しても DB 行削除 + account 削除を継続する。
			// ただし削除漏れを silent にせず warn で記録する (ADR-0006)。
			try {
				await r.storage.purgeByPrefix(exp.s3Key);
			} catch (err) {
				// s3Key は PIN を含む (`exports/<tenantId>/<pinCode>/…`) ので伏せる。
				// err 側にも S3 の部分失敗サマリ経由で key が載りうるため、そちらも通す。
				logger.warn(
					`[tenant-cleanup] cloudExport S3 実体削除失敗 (DB 行削除は継続) id=${exp.id} ` +
						`s3Key=${redactStorageKey(exp.s3Key)}: ${redactStorageKeysInText(String(err))}`,
				);
			}
			await r.cloudExport.deleteById(exp.id, tenantId);
			deleted++;
		}
	} catch (err) {
		// この catch は `exports` (s3Key / pinCode を持つ行) が scope にある = 例外 message に
		// key が載りうる。**個別に「載ると証明できたか」で切らず、scope にあるなら機械的に通す**
		// (#4867 adversarial should-1)。findByTenant / deleteById の失敗は driver 由来で、
		// PostgreSQL は UNIQUE 違反 detail に `Key (pin_code)=(…)` を素で載せる。
		logger.warn(`[tenant-cleanup] cloudExports 削除失敗: ${redactStorageKeysInText(String(err))}`);
	}

	// Push subscriptions（findByTenant + deleteByEndpoint 可能）
	try {
		const subs = await r.pushSubscription.findByTenant(tenantId);
		for (const sub of subs) {
			await r.pushSubscription.deleteByEndpoint(sub.endpoint, tenantId);
			deleted++;
		}
	} catch (err) {
		logger.warn(`[tenant-cleanup] pushSubscriptions 削除失敗: ${String(err)}`);
	}

	// Voice（子供ごとに deleteByChild 可能。#3693: 先頭で解決済みの children を再利用）
	try {
		for (const child of children) {
			await r.voice.deleteByChild(child.id, tenantId);
			deleted++;
		}
	} catch (err) {
		logger.warn(`[tenant-cleanup] voice 削除失敗: ${String(err)}`);
	}

	// Settings
	// #4327: full deletion 経路は判定材料を最後まで残すため全削除しない。
	// #4338: ただし**判定材料以外は今ここで消す**。全部残すと、最終ステップ失敗時の孤児に
	// `pin_hash` / `session_token` / `questionnaire_*` が含まれてしまう。
	if (opts?.deferSettings) {
		try {
			deleted += await deleteTenantSettingsExceptJudgmentKeys(tenantId);
		} catch (err) {
			// 本ブロックの失敗は「認証情報が残る」を意味するので、他の best-effort 削除と同じ
			// warn には落とさない。処理は止めないが、error で必ず観測できるようにする
			// (ADR-0006 / #4338)。
			//
			// 自己回復するかは経路による。**全経路に当てはまるとは書けない**:
			//   - soft-delete sentinel を持つ経路 (`grace-expiry` / `manual`): `soft_deleted_at`
			//     が残っている限り `findExpiredSoftDeletedTenants` の母集団に入り続けるので、
			//     翌日の cron が同じテナントを再び拾って完遂できる (自己回復する)。
			//   - 即時削除経路 (`immediate` = free プランの graceDays === 0): `softDeleteTenant` を
			//     一度も通らず sentinel が無いため、cron の母集団に**永久に入らない = 自己回復しない**。
			//     この error ログが唯一の観測点であり、手動掃除が必要になる
			//     (`docs/runbooks/grace-period-deletion-operations.md` §3)。
			logger.error(SENSITIVE_SETTINGS_DELETE_FAILURE_LOG_TERM, {
				context: { tenantId, error: String(err) },
			});
		}
	} else {
		try {
			await r.settings.deleteByTenantId(tenantId);
			deleted++;
		} catch (err) {
			logger.warn(`[tenant-cleanup] settings 削除失敗: ${String(err)}`);
		}
	}

	// Checklists（templates, items, logs, overrides）
	try {
		await r.checklist.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] checklists 削除失敗: ${String(err)}`);
	}

	// Daily missions
	try {
		await r.dailyMission.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] dailyMissions 削除失敗: ${String(err)}`);
	}

	// Evaluations（evaluations + rest_days）
	try {
		await r.evaluation.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] evaluations 削除失敗: ${String(err)}`);
	}

	// Points（point_ledger）
	try {
		await r.point.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] points 削除失敗: ${String(err)}`);
	}

	// Stamp cards + entries
	try {
		await r.stampCard.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] stampCards 削除失敗: ${String(err)}`);
	}

	// Status（statuses + status_history + market_benchmarks）
	try {
		await r.status.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] status 削除失敗: ${String(err)}`);
	}

	// Login bonuses
	try {
		await r.loginBonus.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] loginBonus 削除失敗: ${String(err)}`);
	}

	// #3329: ごほうび交換履歴は special_rewards を reward_id (no cascade) で参照するため、
	// special_rewards 削除より先に消す。残すと special_rewards 削除が FK で失敗し、さらに
	// special_rewards.child_id (no cascade) が children 削除も阻む (replace import で子ごと喪失)。
	try {
		await r.rewardRedemption.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] rewardRedemption 削除失敗: ${String(err)}`);
	}

	// Special rewards
	try {
		await r.specialReward.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] specialReward 削除失敗: ${String(err)}`);
	}

	// #3329: 証明書 (certificates)。child_id が no-cascade のため children 削除より先に明示削除する
	// (残すと children 削除が FK で失敗し replace import で子ごと喪失する。redemption と同型の修正)。
	try {
		await r.certificate.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] certificate 削除失敗: ${String(err)}`);
	}

	// Activity preferences（pin settings）
	try {
		await r.activityPref.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] activityPref 削除失敗: ${String(err)}`);
	}

	// Activity mastery
	try {
		await r.activityMastery.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] activityMastery 削除失敗: ${String(err)}`);
	}

	// Parent messages
	try {
		await r.message.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] message 削除失敗: ${String(err)}`);
	}

	// #2295 (EPIC #2294 ①): tenantEvent 削除済 (2026-05-19) — repository / テーブルとも撤去

	// Trial history
	try {
		await r.trialHistory.deleteByTenantId(tenantId);
		// #788: 同一リクエスト内のキャッシュも破棄（後続処理が stale 値を見ないよう防衛）
		invalidateRequestCaches(tenantId);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] trialHistory 削除失敗: ${String(err)}`);
	}

	// #2458 (Path B sibling drop): siblingChallenge.deleteByTenantId call 削除済 (2026-05-26)、
	// table 物理 drop 済のため tenant-cleanup 経路も撤去。per-child child_challenges は
	// child cascade で削除される (child_id FK on delete cascade)。

	// Sibling cheers
	try {
		await r.siblingCheer.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] siblingCheer 削除失敗: ${String(err)}`);
	}

	// #3213 (EPIC #3193): auto_challenges 削除済。週次自動生成は child_challenges へ一本化 (#3195)。
	// child_challenges の tenant cleanup は childChallenge repo / children カスケードが担う。

	// Report daily summaries
	try {
		await r.reportDailySummary.deleteByTenantId(tenantId);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] reportDailySummary 削除失敗: ${String(err)}`);
	}

	// #2295 (EPIC #2294 ①): seasonEvent 削除済 (2026-05-19) — repository / テーブルとも撤去

	// Character images
	try {
		await r.image.deleteByTenantId(tenantId, childIds);
		deleted++;
	} catch (err) {
		logger.warn(`[tenant-cleanup] image 削除失敗: ${String(err)}`);
	}

	// #3750: orphan child partition sweep (混在ケースの削除完全性保証)。
	// childIds 非空時、上記 child-scoped repo の deleteByTenantId は既知 child のみ Query する
	// ため、過去の部分失敗で残った orphan child partition (childId が active でも archived でも
	// ない + 他に現存児童 ≥1) を取り漏らす。末尾で 1 度だけ child partition prefix を Scan し、
	// 既知 partition を除いた残骸を消す (退会 = 削除権 CUJ の完全性優先)。
	// childIds undefined (児童 0 人) の場合は各 repo の Scan fallback が既に orphan を拾うため
	// 呼ばず、二重 Scan を避ける。DynamoDB backend 固有 (relational backend は
	// sweepOrphanChildPartitions 未実装 = optional のため skip)。
	if (childIds && childIds.length > 0 && r.child.sweepOrphanChildPartitions) {
		try {
			deleted += await r.child.sweepOrphanChildPartitions(tenantId, childIds);
		} catch (err) {
			logger.warn(`[tenant-cleanup] orphan child partition sweep 失敗: ${String(err)}`);
		}
	}

	return deleted;
}

/**
 * #4338: 物理削除の途中で、**最後まで残すべきキー以外の `settings` を全部消す**。
 *
 * ## なぜ「消すキーの列挙」ではないのか
 *
 * 消す側を列挙すると、新しい設定キーが増えたときに列挙へ足し忘れて黙って残る
 * (#4327 と同型の silent gap をもう 1 つ作る)。**残すキーを列挙して他を全部消す**なら、
 * 新しいキーは何もしなくても削除対象に入る。列挙の向きが逆であることが本質で、
 * 「気を付けて足す」を要求しない形になっている。
 *
 * ## 何を残すのか
 *
 * {@link getSettingsKeysToKeepDuringDeletion} が SSOT。判定材料 (消すと再削除も復元も
 * できない宙吊り行になる、#4327) と、マーケティングメールの配信抑止記録 (消すと、退会を
 * 申し出て配信停止までしていた家族が翌日の lifecycle-emails cron に拾われて販促メールの
 * 対象に戻る、#4338) の 2 種類である。どちらも `families` 削除の**後**に
 * {@link deleteTenantSettings} が落とす。本関数はその手前で、それ以外を先に消す。
 *
 * ## 副作用として消えるもの
 *
 * `deletion_warning_sent_at` (削除予告メールの送信済フラグ) も消える。これによる
 * 「予告メールの再送」は起こらない — 送信判定 (`shouldWarn`) が残り 1 日未満を除外しており、
 * 本関数が動く時点 (物理削除の実行中) は残り 0 日以下だからである。
 *
 * ## 失敗したとき
 *
 * 本関数は投げる。呼び出し元 ({@link deleteTenantScopedData}) が受けて
 * {@link SENSITIVE_SETTINGS_DELETE_FAILURE_LOG_TERM} を **error で** 出し、削除処理自体は続行する。
 * 他の best-effort 削除と同じ warn に落とさないのは、この失敗が
 * 「認証情報が残っている」を意味するためである。自動リトライが効くかどうかは経路による
 * ({@link deleteTenantScopedData} の該当 catch 参照)。
 *
 * @returns 削除操作数 (1)
 */
export async function deleteTenantSettingsExceptJudgmentKeys(tenantId: string): Promise<number> {
	await repos().settings.deleteByTenantIdExcept(tenantId, getSettingsKeysToKeepDuringDeletion());
	return 1;
}

/**
 * #4327: テナントの `settings` を削除する（物理削除の**最終ステップ**専用）。
 *
 * `settings` は soft-delete 判定材料 (`soft_deleted_at` / `physical_deletion_date`) の
 * 置き場であり、`findExpiredSoftDeletedTenants` / `getGracePeriodStatus` はこれだけを見る。
 * したがって `families` 行より先に消すと、途中失敗時に
 * 「`families` / `users` / `memberships` は残るが判定材料が無い」= 再削除も復元もできない
 * 宙吊り行ができる。`families` を消した後に本関数を呼ぶことで、その状態を構造的に作れなくする。
 *
 * {@link deleteTenantScopedData} 内の settings 削除 (best-effort / warn 継続) と異なり、
 * 本関数は**失敗を投げる**。この時点で `families` は既に無く自動リトライの母集団に戻せないため、
 * silent に握り潰さず呼び出し元の errors[] → alarm に載せて人が気付けるようにする (ADR-0006)。
 *
 * ## 本関数が失敗したとき残るもの (#4338)
 *
 * 残るのは**{@link getSettingsKeysToKeepDuringDeletion} のキーだけ**の孤児行である
 * (判定 3 キー + 配信抑止記録 = 日時 / プラン名 / 送信回数のみ)。
 * `pin_hash` / `session_token` / `questionnaire_*` は既に
 * {@link deleteTenantSettingsExceptJudgmentKeys} が消しているため含まれない
 * (`docs/runbooks/grace-period-deletion-operations.md` §3 に手動掃除の手順)。
 */
export async function deleteTenantSettings(tenantId: string): Promise<number> {
	try {
		await repos().settings.deleteByTenantId(tenantId);
		return 1;
	} catch (err) {
		logger.error('[tenant-cleanup] settings 削除失敗 (tenant 行は削除済 / 手動掃除が必要)', {
			context: { tenantId, error: String(err) },
		});
		throw err;
	}
}
