import { fail } from '@sveltejs/kit';
import * as v from 'valibot';
import { getMarketplaceItem } from '#lib/data/marketplace/index.ts';
import { AUTH_LICENSE_STATUS } from '#lib/domain/constants/auth-license-status.ts';
import { todayDateJST } from '#lib/domain/date-utils.ts';
import { createPlanLimitError, PLAN_UPGRADE_URL } from '#lib/domain/errors.ts';
import { formIdString } from '#lib/domain/form-value.ts';
import { asChildId, type ChildId } from '#lib/domain/ids.ts';
// #4512: form action のエラー文言は labels SSOT 経由 (docs/DESIGN.md §6 / ADR-0045)
import {
	ADMIN_CHECKLISTS_PAGE_LABELS,
	ADMIN_FORM_ERROR_LABELS,
	PLAN_GATE_LABELS,
	UNRESOLVED_ENTITY_LABELS,
} from '#lib/domain/labels.ts';
import type { ChecklistPayload } from '#lib/domain/marketplace-item.ts';
// #3151 slice3 (ADR-0066): item label / icon の値域 SSOT。admin authoring 経路と wire schema が
// 同一境界を共有し、authoring 可能な item ⊆ export/import 往復可能な item を成立させる。
// #3852 Phase B-2: domain schema を Zod → Valibot 化。検証は `v.safeParse(v.pick(...), ...)`。
import { checklistItemSchema } from '#lib/domain/validation/checklist.ts';
// #2367 (EPIC #2362 P3): checklist 経路は dispatchImport 経由 (Strangler Fig)
// #2402 QM must-2: `marketplaceRegistry` 直接参照は dispatchImport API で代替済、import 撤去
import { dispatchImport } from '#lib/marketplace/index.ts';
// #3079: チェックリスト個別 backup/restore — v2 envelope file source adapter
import { FileSourceError, loadChecklistFromFile } from '#lib/marketplace/sources/file-source.ts';
import { resolveAuditActor } from '#lib/server/auth/audit-actor.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { withParentGate } from '#lib/server/auth/parent-gate.ts';
import {
	findAssignmentsByChild,
	findAssignmentsByTemplate,
	findOverrides,
	findTemplateItems,
	findTemplatesByTenant,
	findTodayLog,
} from '#lib/server/db/checklist-repo.ts';
import { logger } from '#lib/server/logger.ts';
import { warnOrphanChildReferences } from '#lib/server/orphan-child-reference.ts';
import {
	distributeToChildren,
	syncDistribution,
} from '#lib/server/services/checklist-distribution-service.ts';
import {
	addOverride,
	addTemplateItem,
	createTemplate,
	editTemplate,
	removeOverride,
	removeTemplate,
	removeTemplateItem,
	VALID_TIME_SLOTS,
} from '#lib/server/services/checklist-service.ts';
import {
	importChecklistTemplateFromPayload,
	previewChecklistImportFromPayload,
} from '#lib/server/services/checklist-template-import-service.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import {
	checkChecklistTemplateLimit,
	getPlanLimits,
	isPaidTier,
	resolveFullPlanTier,
} from '#lib/server/services/plan-limit-service.ts';
import type { Action, Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const tenantId = requireTenantId(locals);
	const children = await getAllChildren(tenantId);
	const today = todayDateJST();

	// #2362 PR-5 Phase 2 (ADR-0055): family checklist 一覧 + 配信先 children + per-child progress
	const familyTemplatesRaw = await findTemplatesByTenant(tenantId, true);
	const familyTemplates = await Promise.all(
		familyTemplatesRaw.map(async (tpl) => {
			const items = await findTemplateItems(tpl.id, tenantId);
			const assignments = await findAssignmentsByTemplate(tpl.id, tenantId);
			// per-child progress: 配信中 child ごとに今日の log を取得
			const perChildProgress = await Promise.all(
				assignments.map(async (a) => {
					const log = await findTodayLog(a.childId, tpl.id, today, tenantId);
					const checkedIds = log
						? (JSON.parse(log.itemsJson) as (number | string)[]).map(String)
						: [];
					const child = children.find((c) => c.id === a.childId);
					return {
						childId: a.childId,
						childName: child?.nickname ?? UNRESOLVED_ENTITY_LABELS.child,
						checkedCount: checkedIds.length,
						totalCount: items.length,
						completedAll: log?.completedAll === 1,
					};
				}),
			);
			return {
				...tpl,
				items,
				assignedChildIds: assignments.map((a) => a.childId),
				perChildProgress,
			};
		}),
	);

	// #4556: 配信先 (assignments) の childId が children から引けないと表示は
	// 「不明なお子さま」に潰れる。潰れた件数を後から数えられるようにする。
	warnOrphanChildReferences({
		tenantId,
		referencedChildIds: familyTemplates.flatMap((t) => t.assignedChildIds),
		knownChildIds: children.map((c) => c.id),
		source: 'admin/checklists:load',
	});

	// 旧 per-child legacy 経路 (admin UI の child 別タブ + override) 維持: family scope で
	// findAssignmentsByChild ベースに置換える代わりに、family scope の overrides を child 別に並べる。
	const childrenWithOverrides = await Promise.all(
		children.map(async (child) => {
			const overrides = await findOverrides(child.id, today, tenantId);
			return { ...child, overrides };
		}),
	);

	const tier = await resolveFullPlanTier(
		tenantId,
		locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
		locals.context?.plan,
	);
	const isPremium = isPaidTier(tier);
	// #723: UI 側で「残り何個作れるか」を表示するための上限情報
	const checklistTemplateMax = getPlanLimits(tier).maxChecklistTemplates;

	// #2558 段階2 横展開: admin 内 marketplace 風 browse UI を撤去し
	// `/marketplace?type=checklist` へ画面遷移する方式に統一 (DESIGN.md §10 構造的ルール
	// 「marketplace 取込はマーケットプレイス画面に一本化、admin 内ブラウズ UI 二重管理禁止」)。
	// 旧 marketplaceChecklists (UnifiedImportHub feed) は本 page で未参照になったため load 出力から削除。
	// 取込実行は marketplace 詳細 → `?import=<presetId>` → ChildSelectionDialog auto-open
	// の正規経路 (marketplace-import-flow.md §3.1) に合流させる。

	// #2362 PR-5 Phase 2: `?import=<presetId>` query で ChecklistDistributionDialog auto-open
	const importPresetIdRaw = url.searchParams.get('import')?.trim() || null;
	const importPresetId =
		importPresetIdRaw && getMarketplaceItem('checklist', importPresetIdRaw)
			? importPresetIdRaw
			: null;
	const importPresetInvalid = Boolean(importPresetIdRaw) && !importPresetId;

	// #4692 F4: `?childId=<n>` で初期選択 child を復元する (activities / rewards と同実装)。
	// 本画面だけ URL 同期が無く、リロード / 共有リンクで常に最初の子タブに戻っていたため、
	// 気付かず次のチェックリストを別の子に作ってしまう事故が起きていた。
	const initialChildIdRaw = url.searchParams.get('childId');
	const initialChildId =
		initialChildIdRaw && initialChildIdRaw !== '' ? asChildId(initialChildIdRaw) : null;

	return {
		children: childrenWithOverrides,
		initialChildId,
		familyTemplates,
		today,
		isPremium,
		// #4506: AI 提案パネルの UI プランゲート (premium 限定) の導出元。
		// 従来は page load が返しておらず (parent)/admin/+layout.server.ts の値で解決していたため、
		// この page だけを読むと「常に undefined」と誤読された (#2902 / #4506 で 2 度)。
		// 値は layout と同一 (resolveFullPlanTier)。参照元を page 内で追えるようにするための明示返却。
		planTier: tier,
		checklistTemplateMax,
		importPresetId,
		importPresetInvalid,
	};
};

// #2391 (Phase 2): UnifiedImportHub 規約 (`?/importMarketplace<TypeCode>`) に合わせ
// `importMarketplaceChecklist` を実装。後方互換のため旧 `?/importMarketplace` も同一 handler を
// 両 action 名から参照させる。alias 後付け (`actions.importMarketplace = actions.importMarketplaceChecklist`)
// は Actions 型 (optional プロパティ無し) と衝突して svelte-check error になるため、
// handler 変数を括り出してから `Actions` リテラル内で 2 つの名前にバインドする。
const importMarketplaceChecklistAction: Action = async ({ request, locals }) => {
	const tenantId = requireTenantId(locals);
	const formData = await request.formData();
	const childId = asChildId(formIdString(formData.get('childId')));
	const presetId = String(formData.get('presetId') ?? '').trim();

	if (!childId || childId === asChildId(0))
		return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequired });
	if (!presetId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.presetIdRequired });

	// プラン制限 (Free プランのテンプレート数)
	const licenseStatus = locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
	const limit = await checkChecklistTemplateLimit(tenantId, licenseStatus, childId);
	if (!limit.allowed) {
		const tier = await resolveFullPlanTier(tenantId, licenseStatus, locals.context?.plan);
		return fail(403, {
			error: createPlanLimitError(
				tier,
				'standard',
				PLAN_GATE_LABELS.perChildLimitReached(limit.max),
			),
			upgradeRequired: true,
		});
	}

	// #2367: checklist は dispatchImport 経由 (EPIC #2362 P3)
	// #2402 QM must-2: 旧来 `(strategy as any).parse/preview` で全件重複判定を別途呼んでいたが、
	// dispatchImport の戻り値 (imported / skipped / total) から「全件重複」を同等に判定可能。
	// Registry 内部 (`ImportStrategy<unknown>`) への `as any` cast 不要化 + biome-ignore 削減 +
	// parse/preview/apply の重複実行 (二重 DB read) も解消。
	const item = getMarketplaceItem('checklist', presetId);
	if (!item) {
		return fail(404, { error: ADMIN_FORM_ERROR_LABELS.presetNotFound });
	}
	const payload = item.payload as ChecklistPayload;
	try {
		const result = await dispatchImport({
			typeCode: 'checklist',
			rawPayload: payload,
			displayName: item.name,
			ctx: {
				tenantId,
				presetId,
				childId,
			},
		});
		// #2391 / #2402: UnifiedImportHub 互換 top-level shape。
		// 全件重複の場合 (`imported === 0 && skipped === total && total > 0`) も
		// 同 shape で返るため UI 側 (`UnifiedImportHub.svelte`) で分岐表示できる。
		return {
			packName: result.packName,
			imported: result.imported,
			skipped: result.skipped,
			total: result.total,
			errors: result.errors,
			presetId,
		};
	} catch (e) {
		logger.error('[admin/checklists] マーケットプレイスインポート失敗', {
			error: e instanceof Error ? e.message : String(e),
			context: { presetId, childId },
		});
		return fail(500, { error: ADMIN_FORM_ERROR_LABELS.importFailed });
	}
};

/**
 * #3788: 上限 hit 後の残 source templates を「既配信 (no-op、quota 非消費)」と「真の上限拒否 (未配信)」に
 * 分類する。既配信は distributeToChildren が inserted 0 件で skip する no-op 成功で quota を消費しない
 * ため、上限拒否 (limitRejected) に含めると上限メッセージ件数が過大になる (旧実装は残数を全て limitRejected
 * に計上し、残 source に既配信が混在すると過大帰属した)。target child に既配信済みの templateId 集合を
 * 引き当て、集合に含まれる分は alreadyDistributed、含まれない (未配信) 分のみ limitRejected として返す。
 */
async function classifyRemainingAfterLimit(
	remainingTemplateIds: readonly string[],
	targetChildId: ChildId,
	tenantId: string,
): Promise<{ alreadyDistributed: number; limitRejected: number }> {
	const targetAssignments = await findAssignmentsByChild(targetChildId, tenantId);
	const targetTemplateIds = new Set(targetAssignments.map((a) => a.templateId));
	let alreadyDistributed = 0;
	let limitRejected = 0;
	for (const remainingId of remainingTemplateIds) {
		if (targetTemplateIds.has(remainingId)) alreadyDistributed += 1;
		else limitRejected += 1;
	}
	return { alreadyDistributed, limitRejected };
}

/**
 * #3474: quota を守りつつ source templates を target child に copy する (per-iteration live 再評価)。
 *
 * drop を「上限拒否 (limitRejected)」と「既配信 skip (alreadyDistributed、no-op 成功)」に分離して返す
 * (#3474 item2)。上限 hit 後の残 source も既配信 (quota 非消費) を alreadyDistributed に再分類し、
 * limitRejected を実際の上限拒否数と一致させる (#3788、classifyRemainingAfterLimit)。live 再評価の
 * TOCTOU 設計判断は docs/rationale/14-checklist-copy-toctou-rationale.md が SSOT。
 */
async function copyDistributionWithQuota(params: {
	sourceTemplateIds: readonly string[];
	targetChildId: ChildId;
	tenantId: string;
	licenseStatus: string;
	limitMax: number | null;
}): Promise<{
	added: number;
	alreadyDistributed: number;
	limitRejected: number;
	limitReached: boolean;
}> {
	const { sourceTemplateIds, targetChildId, tenantId, licenseStatus, limitMax } = params;
	let added = 0;
	let alreadyDistributed = 0;
	let limitRejected = 0;
	let limitReached = false;
	for (let i = 0; i < sourceTemplateIds.length; i++) {
		const templateId = sourceTemplateIds[i];
		if (templateId === undefined) continue;
		if (limitMax !== null) {
			const live = await checkChecklistTemplateLimit(tenantId, licenseStatus, targetChildId);
			if (!live.allowed) {
				// live count が上限到達。現在含む残りの source は target 上限超過になるため copy しない。
				// #3788: 残 source (現在 index i 以降) の既配信 (quota 非消費) を alreadyDistributed に再分類し、
				// 未配信のみ limitRejected に計上する (上限メッセージ件数を実際の上限拒否数と一致させる)。
				limitReached = true;
				const remaining = await classifyRemainingAfterLimit(
					sourceTemplateIds.slice(i),
					targetChildId,
					tenantId,
				);
				alreadyDistributed += remaining.alreadyDistributed;
				limitRejected += remaining.limitRejected;
				break;
			}
		}
		const inserted = await distributeToChildren(templateId, [targetChildId], tenantId);
		if (inserted.length > 0) added += inserted.length;
		else alreadyDistributed += 1; // 既に target に配信済み = no-op 成功 (drop ではない)
	}
	return { added, alreadyDistributed, limitRejected, limitReached };
}

/**
 * #4693: 配信先のうち **上限に達している子だけ**を切り分ける。
 *
 * 旧実装は「1 人でも超過なら全員分 fail」で、誰の上限かも言わなかった。呼び出し側が
 * 「超過した子を配信先から外す」「全員超過なら 403」を判断できるよう、名前と上限値も返す。
 */
async function partitionOverLimitChildren(
	childIds: readonly ChildId[],
	tenantChildren: readonly { id: ChildId; nickname: string }[],
	ctx: { tenantId: string; licenseStatus: string },
): Promise<{ overLimitChildIds: Set<ChildId>; names: string[]; max: number }> {
	const overLimitChildIds = new Set<ChildId>();
	const names: string[] = [];
	let max = 0;
	for (const cId of childIds) {
		const limit = await checkChecklistTemplateLimit(ctx.tenantId, ctx.licenseStatus, cId);
		if (limit.allowed) continue;
		overLimitChildIds.add(cId);
		names.push(tenantChildren.find((c) => c.id === cId)?.nickname ?? String(cId));
		max = limit.max;
	}
	return { overLimitChildIds, names, max };
}

export const actions: Actions = withParentGate({
	createTemplate: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const childId = asChildId(formIdString(formData.get('childId')));
		const name = String(formData.get('name') ?? '').trim();
		const icon = String(formData.get('icon') ?? '📋').trim();

		if (!childId || childId === asChildId(0))
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequired });
		if (!name) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.nameRequired });

		const timeSlot = String(formData.get('timeSlot') ?? 'anytime').trim();
		if (!(VALID_TIME_SLOTS as readonly string[]).includes(timeSlot))
			return fail(400, { error: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotInvalid });

		// #1755 (#1709-A): kind 削除 — 持ち物純化（旧 'routine' は activities.priority='must' に役割移管）

		// #723: Free プランの上限チェック（UI ゲートをバイパスした直接 POST を防ぐ）
		const licenseStatus = locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
		const limit = await checkChecklistTemplateLimit(tenantId, licenseStatus, childId);
		if (!limit.allowed) {
			// #787: PlanLimitError 形式に統一。tier は memoize 済み (#788) なので 2 回目の呼び出しは安い
			const tier = await resolveFullPlanTier(tenantId, licenseStatus, locals.context?.plan);
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.perChildLimitReached(limit.max),
				),
				upgradeRequired: true,
			});
		}

		await createTemplate({ childId, name, icon, timeSlot }, tenantId);
		return { success: true };
	},

	updateTimeSlot: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));
		const timeSlot = String(formData.get('timeSlot') ?? 'anytime').trim();

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });
		if (!(VALID_TIME_SLOTS as readonly string[]).includes(timeSlot))
			return fail(400, { error: ADMIN_CHECKLISTS_PAGE_LABELS.timeSlotInvalid });

		await editTemplate(templateId, { timeSlot }, tenantId);
		return { success: true };
	},

	toggleTemplate: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));
		const isActive = Number(formData.get('isActive'));

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });

		await editTemplate(templateId, { isActive: isActive ? 0 : 1 }, tenantId);
		return { success: true };
	},

	deleteTemplate: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });

		await removeTemplate(templateId, tenantId);
		return { success: true };
	},

	addItem: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));
		const name = String(formData.get('name') ?? '').trim();
		const icon = String(formData.get('icon') ?? '🏫').trim();
		const frequency = String(formData.get('frequency') ?? 'daily');
		const direction = String(formData.get('direction') ?? 'bring');

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });
		if (!name) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.itemNameRequired });

		// #3151 slice3 (ADR-0066): label / icon を domain SSOT で検証し、export/import 往復不能な
		// item (100 文字超 label / 3 個以上の絵文字 icon) の authoring を default-deny する。
		// order は追加時に自動採番されるため authoring 検証対象外 (label / icon のみ pick)。
		// #3852 Phase B-2: Valibot 化に伴い `.pick(...).safeParse(...)` → `v.safeParse(v.pick(...), ...)`。
		const itemCheck = v.safeParse(v.pick(checklistItemSchema, ['label', 'icon']), {
			label: name,
			icon,
		});
		if (!itemCheck.success) {
			return fail(400, {
				error: itemCheck.issues[0]?.message ?? ADMIN_FORM_ERROR_LABELS.itemInvalid,
			});
		}

		await addTemplateItem({ templateId, name, icon, frequency, direction }, tenantId);
		return { success: true };
	},

	removeItem: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));
		const itemId = formIdString(formData.get('itemId'));

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });
		if (!itemId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.itemIdInvalid });

		// #2845 B1: templateId 所有権検証付き (composite key)。不一致なら no-op
		await removeTemplateItem(templateId, itemId, tenantId);
		return { success: true };
	},

	addOverride: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const childId = asChildId(formIdString(formData.get('childId')));
		const targetDate = String(formData.get('targetDate') ?? '').trim();
		const action = String(formData.get('action') ?? 'add');
		const itemName = String(formData.get('itemName') ?? '').trim();
		const icon = String(formData.get('icon') ?? '📦').trim();

		if (!childId || childId === asChildId(0))
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequired });
		if (!targetDate) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.dateRequired });
		if (!itemName) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.itemNameRequired });

		await addOverride({ childId, targetDate, action, itemName, icon }, tenantId);
		return { success: true };
	},

	removeOverride: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const childId = asChildId(formIdString(formData.get('childId')));
		const overrideId = formIdString(formData.get('overrideId'));

		if (!childId || childId === asChildId(0))
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequired });
		if (!overrideId) return fail(400, { error: ADMIN_CHECKLISTS_PAGE_LABELS.overrideIdInvalid });

		// #2845 B1: childId 所有権検証付き (composite key)。不一致なら no-op
		await removeOverride(childId, overrideId, tenantId);
		return { success: true };
	},

	// #720: AI提案からテンプレート+アイテムを一括作成
	createFromAi: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);

		const licenseStatus = locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
		const tier = await resolveFullPlanTier(tenantId, licenseStatus, locals.context?.plan);
		if (tier !== 'family') {
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'family',
					PLAN_GATE_LABELS.familyOnlyFor('AI チェックリスト提案'),
				),
			});
		}

		const formData = await request.formData();
		const childId = asChildId(formIdString(formData.get('childId')));
		const templateName = String(formData.get('templateName') ?? '').trim();
		const templateIcon = String(formData.get('templateIcon') ?? '📋').trim();
		const itemsJson = String(formData.get('items') ?? '[]');

		if (!childId || childId === asChildId(0))
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequired });
		if (!templateName)
			return fail(400, { error: ADMIN_CHECKLISTS_PAGE_LABELS.templateNameRequired });

		// JSON パース + バリデーションを DB 作成前に実行（パース失敗時に空テンプレートが残る問題を防ぐ）
		let items: { name: string; icon: string; frequency: string; direction: string }[];
		try {
			const parsed = JSON.parse(itemsJson);
			if (!Array.isArray(parsed)) {
				return fail(400, { error: 'items must be an array' });
			}
			items = parsed;
		} catch {
			return fail(400, { error: 'items must be an array' });
		}

		const limit = await checkChecklistTemplateLimit(tenantId, licenseStatus, childId);
		if (!limit.allowed) {
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.perChildLimitReachedShort(limit.max),
				),
			});
		}

		const template = await createTemplate(
			{ childId, name: templateName, icon: templateIcon, timeSlot: 'anytime' },
			tenantId,
		);

		for (const item of items.slice(0, 15)) {
			await addTemplateItem(
				{
					templateId: template.id,
					name: String(item.name ?? '').slice(0, 50),
					icon: String(item.icon ?? '📦'),
					frequency: String(item.frequency ?? 'daily'),
					direction: String(item.direction ?? 'both'),
				},
				tenantId,
			);
		}

		return { success: true, aiCreated: true };
	},

	// #2137 (MP-2): マーケットプレイス event-checklist の一括追加
	// #2391 (Phase 2): UnifiedImportHub 規約 (`?/importMarketplace<TypeCode>`) に合わせ
	// `importMarketplaceChecklist` を実装。後方互換のため旧 `?/importMarketplace` も
	// 同一 handler (`importMarketplaceChecklistAction`) を両 action 名から参照させる。
	// 既存 E2E spec (admin-checklists-import-marketplace / marketplace-checklist-import) が
	// `?/importMarketplace` を呼ぶ互換性をテンポラリに維持するため、両エントリを用意。
	importMarketplaceChecklist: importMarketplaceChecklistAction,
	importMarketplace: importMarketplaceChecklistAction,

	// #2362 PR-5 Phase 2 (ADR-0055): family scope 取込 + 配信先 children 指定
	// ChecklistDistributionDialog (auto-open `?import=<presetId>`) から呼ばれる action。
	// childIds: 'all' (全 child 配信) or CSV 'id1,id2,id3' (個別配信) を受け取る。
	//
	// CWE-598 防御 (PR-4 reward-set 同型 / Copilot must-3):
	//   childIds が tenant 配下 child の ID 集合に全て含まれることを assert。
	//   未含有 1 件で 403 fail (cross-tenant child IDOR 防止)。
	importPresetToChildren: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const presetId = String(formData.get('presetId') ?? '').trim();
		const childIdsRaw = String(formData.get('childIds') ?? '').trim();

		if (!presetId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.presetNotSpecified });

		// プラン制限 (Free プランのテンプレート数、per-child quota: LP「3個/子まで」と整合)
		// 配信先 child 0 件でも family template 自体は作成可能 (後で distribution 編集)
		const licenseStatus = locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
		const tenantChildren = await getAllChildren(tenantId);

		// childIds: 'all' or comma-separated id list ('' で配信先未指定 = template のみ作成)
		const allowedChildIdSet = new Set(tenantChildren.map((c) => c.id));
		let childIds: ChildId[];
		if (childIdsRaw === 'all') {
			childIds = tenantChildren.map((c) => c.id);
		} else if (childIdsRaw === '') {
			childIds = [];
		} else {
			childIds = childIdsRaw
				.split(',')
				.map((s) => s.trim())
				.filter((v) => v !== '')
				.map(asChildId);
		}

		// CWE-598 guard: tenant 外 child を 1 件でも含む場合は即 reject。
		// #4693: **上限判定より先に**置く。上限判定は child 1 人につき DB を 1 往復するため、
		// 後ろに置くと未検証の child ID 列で往復を増幅させられる (ADR-0065 DPU 規約にも逆行)。
		const foreignChildIds = childIds.filter((id) => !allowedChildIdSet.has(id));
		if (foreignChildIds.length > 0) {
			logger.warn('[admin/checklists] tenant 外 child ID が importPresetToChildren に指定された', {
				context: { presetId, foreignChildIds, tenantId },
			});
			return fail(403, {
				error: ADMIN_FORM_ERROR_LABELS.someChildrenNotFound,
			});
		}

		// #4693: 1 人でも上限なら全員分を失敗させる旧実装は、(a) 誰の上限か分からず
		// (b) 余裕のある子にも入らない、の 2 重の詰まりだった。超過した子だけを外し、
		// **全員が超過しているときだけ** 403 にする (その場合は誰も配信先に残らないため)。
		const {
			overLimitChildIds,
			names: overLimitNames,
			max: checklistMaxForMessage,
		} = await partitionOverLimitChildren(childIds, tenantChildren, {
			tenantId,
			licenseStatus,
		});
		if (childIds.length > 0 && overLimitChildIds.size === childIds.length) {
			const tier = await resolveFullPlanTier(tenantId, licenseStatus, locals.context?.plan);
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.perChildLimitReachedForChildren(overLimitNames, checklistMaxForMessage),
				),
				upgradeRequired: true,
			});
		}

		// #4693: 上限に達している子だけ配信先から外す (余裕のある子には入れる)。
		const skippedOverLimitNames = childIds
			.filter((id) => overLimitChildIds.has(id))
			.map((id) => tenantChildren.find((c) => c.id === id)?.nickname ?? String(id));
		childIds = childIds.filter((id) => !overLimitChildIds.has(id));

		const item = getMarketplaceItem('checklist', presetId);
		if (!item) {
			return fail(404, { error: ADMIN_FORM_ERROR_LABELS.presetNotFoundNamed(presetId) });
		}
		const payload = item.payload as ChecklistPayload;

		try {
			const result = await dispatchImport({
				typeCode: 'checklist',
				rawPayload: payload,
				displayName: item.name,
				ctx: {
					tenantId,
					presetId,
					childIds,
				},
			});
			return {
				perChildImport: true,
				packName: result.packName,
				imported: result.imported,
				skipped: result.skipped,
				total: result.total,
				errors: result.errors,
				// #4693 (adversarial D3): 上限で配信を外した子を明示する (無音でスキップしない)。
				//   旧実装はこの文言を `errors` に append していたが、UI (resolveImportFeedback) は
				//   errors を読まないため親の画面に一度も出なかった = AC4 が server 側でしか
				//   成立していなかった。顧客向け channel (`blocked`) に載せて表示まで届かせる。
				blocked:
					skippedOverLimitNames.length > 0
						? {
								count: skippedOverLimitNames.length,
								message: PLAN_GATE_LABELS.perChildLimitReachedForChildren(
									skippedOverLimitNames,
									checklistMaxForMessage,
								),
								upgradeUrl: PLAN_UPGRADE_URL,
							}
						: undefined,
				// #2955: 実失敗件数 (UI partial-failure 表示の SSOT、errors.length は表示ログ専用)
				failed: result.failed,
				presetId,
				distributedCount: childIds.length,
			};
		} catch (e) {
			logger.error('[admin/checklists] family scope import 失敗', {
				error: e instanceof Error ? e.message : String(e),
				context: { presetId, childIds },
			});
			return fail(500, { error: ADMIN_FORM_ERROR_LABELS.importFailed });
		}
	},

	// #2362 PR-5 Phase 2 (ADR-0055): family checklist の配信先 children を同期
	// ChecklistDistributionDialog の「配信先を保存」ボタンから呼ばれる action。
	// childIds: 'all' or CSV 'id1,id2,id3' を受け取り、現在の配信先と差分計算して add/remove。
	syncDistribution: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const templateId = formIdString(formData.get('templateId'));
		const childIdsRaw = String(formData.get('childIds') ?? '').trim();

		if (!templateId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.templateIdInvalid });

		const tenantChildren = await getAllChildren(tenantId);
		const allowedChildIdSet = new Set(tenantChildren.map((c) => c.id));

		let desiredChildIds: ChildId[];
		if (childIdsRaw === 'all') {
			desiredChildIds = tenantChildren.map((c) => c.id);
		} else if (childIdsRaw === '') {
			desiredChildIds = [];
		} else {
			desiredChildIds = childIdsRaw
				.split(',')
				.map((s) => s.trim())
				.filter((v) => v !== '')
				.map(asChildId);
		}

		// CWE-598 guard
		const foreignChildIds = desiredChildIds.filter((id) => !allowedChildIdSet.has(id));
		if (foreignChildIds.length > 0) {
			logger.warn('[admin/checklists] tenant 外 child ID が syncDistribution に指定された', {
				context: { templateId, foreignChildIds, tenantId },
			});
			return fail(403, {
				error: ADMIN_FORM_ERROR_LABELS.someChildrenNotFound,
			});
		}

		try {
			const result = await syncDistribution(templateId, desiredChildIds, tenantId);
			return {
				distributionSynced: true,
				templateId,
				added: result.added.length,
				removed: result.removed.length,
			};
		} catch (e) {
			logger.error('[admin/checklists] 配信先同期失敗', {
				error: e instanceof Error ? e.message : String(e),
				context: { templateId, desiredChildIds },
			});
			return fail(500, { error: ADMIN_CHECKLISTS_PAGE_LABELS.distributionSyncFailed });
		}
	},

	// #3098 (EPIC #3096 Sub-2): 「別の子から copy」= source child に配信済みの family template を
	// target child にも配信する (assignments 追加のみ、template 自体は family master のまま複製しない)。
	// activity の copyFromChild と同型の child 主軸 UX。既配信は distributeToChildren が skip する。
	//
	// CWE-598 防御 (importPresetToChildren / syncDistribution と同型):
	//   source / target childId が tenant 配下の child であることを assert。1 件でも tenant 外なら 403。
	copyDistributionFromChild: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const sourceChildId = asChildId(formIdString(formData.get('sourceChildId')));
		const targetChildId = asChildId(formIdString(formData.get('targetChildId')));

		if (!sourceChildId || !targetChildId) {
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.childRequiredHonorific });
		}
		if (sourceChildId === targetChildId) {
			return fail(400, { error: ADMIN_CHECKLISTS_PAGE_LABELS.copyDifferentChildError });
		}

		// #3474 item 3: 監査 actor を全 AUTH_MODE で解決 (NUC=local は nuc-local、旧実装は undefined)。
		// COPPA / ADR-0010: audit context は内部数値 id (childId / templateId) のみ。氏名等 PII は載せない。
		const actor = resolveAuditActor(locals.identity);

		// CWE-598 guard: source / target が tenant 配下であることを確認
		const tenantChildren = await getAllChildren(tenantId);
		const allowedChildIdSet = new Set(tenantChildren.map((c) => c.id));
		if (!allowedChildIdSet.has(sourceChildId) || !allowedChildIdSet.has(targetChildId)) {
			// #3474 item 3: 拒否 path (tenant-violation / CWE-598) も監査に残す。
			logger.warn(
				'[admin/checklists] tenant 外 child ID が copyDistributionFromChild に指定された',
				{
					context: {
						tenantId,
						actor,
						sourceChildId,
						targetChildId,
						denyReason: 'tenant-violation',
					},
				},
			);
			return fail(403, { error: ADMIN_FORM_ERROR_LABELS.childrenNotFound });
		}

		// per-child quota: free プランは target child のテンプレ上限を超えないか確認。
		// limit.max === null は無制限 (standard 以上)。limit.allowed が false (= 既に上限到達) なら 1 件も追加できない。
		const licenseStatus = locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE;
		const limit = await checkChecklistTemplateLimit(tenantId, licenseStatus, targetChildId);
		if (!limit.allowed) {
			const tier = await resolveFullPlanTier(tenantId, licenseStatus, locals.context?.plan);
			// #3474 item 3: 拒否 path (over-limit 403) も監査に残す (success path のみだった欠落を根治)。
			logger.warn('[admin/checklists] copyDistributionFromChild が plan 上限で拒否された', {
				context: {
					tenantId,
					actor,
					sourceChildId,
					targetChildId,
					denyReason: 'plan-limit',
					limitMax: limit.max,
				},
			});
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.perChildLimitReached(limit.max),
				),
				upgradeRequired: true,
			});
		}

		try {
			const sourceAssignments = await findAssignmentsByChild(sourceChildId, tenantId);
			const sourceTemplateIds = sourceAssignments.map((a) => a.templateId);
			if (sourceTemplateIds.length === 0) {
				return { copiedFromChild: true, added: 0 };
			}
			// #3098 QM BLOCK 対応 + #3181 item1 (quota TOCTOU 緩和): 各 grant 直前に quota を live 再評価する。
			// #3474 item2: drop を「上限拒否 (limitRejected)」と「既配信 skip (alreadyDistributed、no-op 成功)」に
			// 分離する (旧実装は dropped = source - added で両者を混在させ既配信分まで上限拒否と過大帰属した)。
			// 設計判断 (根治=DB-level atomic count-and-insert は Pre-PMF 過剰) は
			// docs/rationale/14-checklist-copy-toctou-rationale.md が SSOT。
			const { added, alreadyDistributed, limitRejected, limitReached } =
				await copyDistributionWithQuota({
					sourceTemplateIds,
					targetChildId,
					tenantId,
					licenseStatus,
					limitMax: limit.max,
				});
			// #3181 item3 (success audit、defense-in-depth): 誰が誰の templateId を copy したかを
			// 構造化 log に残し incident traceability を確保する (汎用 audit log でなく最小限の info、ADR-0010)。
			logger.info('[admin/checklists] 別の子から checklist を copy', {
				context: {
					tenantId,
					actor,
					sourceChildId,
					targetChildId,
					requestedTemplateIds: sourceTemplateIds,
					added,
					alreadyDistributed,
					limitRejected,
					limitReached,
				},
			});
			// #3181 item2 / #3474 item2: drop 内訳を戻り値に出す (dropped は後方互換の合計値)。
			const dropped = alreadyDistributed + limitRejected;
			if (limitReached) {
				const skipNote =
					alreadyDistributed > 0
						? ADMIN_CHECKLISTS_PAGE_LABELS.copyAlreadyDistributedNote(alreadyDistributed)
						: '';
				return {
					copiedFromChild: true,
					added,
					dropped,
					alreadyDistributed,
					limitRejected,
					limitReached: true,
					// #3474 item2: 上限で取り込めなかった件数は limitRejected のみを提示 (既配信分を過大帰属しない)。
					message: PLAN_GATE_LABELS.bulkImportPartiallyLimited(added, limitRejected, skipNote),
				};
			}
			return { copiedFromChild: true, added, dropped, alreadyDistributed, limitRejected };
		} catch (e) {
			logger.error('[admin/checklists] 別の子からの copy 失敗', {
				error: e instanceof Error ? e.message : String(e),
				context: { sourceChildId, targetChildId },
			});
			return fail(500, { error: ADMIN_CHECKLISTS_PAGE_LABELS.copyFailed });
		}
	},

	// #3079: バックアップから復元 (preview) — JSON ファイルを解析し総数 / 重複を返す (DB write なし)。
	// checklist は family master scope。重複判定は復元テンプレート名 (export ファイル名由来) の tenant 一致。
	restorePreview: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);

		const tier = await resolveFullPlanTier(
			tenantId,
			locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
			locals.context?.plan,
		);
		if (!isPaidTier(tier)) {
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.standardOrAboveFor('チェックリスト管理'),
				),
			});
		}

		const formData = await request.formData();
		const file = formData.get('file');

		let loaded: Awaited<ReturnType<typeof loadChecklistFromFile>>;
		try {
			loaded = await loadChecklistFromFile(file as File);
		} catch (e) {
			if (e instanceof FileSourceError) return fail(400, { error: e.message });
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.fileParseFailed });
		}

		const templateName = deriveRestoreTemplateName(loaded.displayName);
		const preview = await previewChecklistImportFromPayload(loaded.payload, templateName, tenantId);
		return {
			restorePreview: true,
			fileName: loaded.displayName,
			templateName,
			total: preview.itemCount,
			duplicates: preview.alreadyImported ? preview.itemCount : 0,
			newItems: preview.alreadyImported ? 0 : preview.itemCount,
		};
	},

	// #3079: バックアップから復元 (実行) — preview 確認後の実 DB write。
	// 同名テンプレートが既存なら preset 全体スキップ (atomic unit)。配信は別途 ChecklistDistributionDialog。
	restoreFile: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);

		const tier = await resolveFullPlanTier(
			tenantId,
			locals.context?.licenseStatus ?? AUTH_LICENSE_STATUS.NONE,
			locals.context?.plan,
		);
		if (!isPaidTier(tier)) {
			return fail(403, {
				error: createPlanLimitError(
					tier,
					'standard',
					PLAN_GATE_LABELS.standardOrAboveFor('チェックリスト管理'),
				),
			});
		}

		// プラン上限: 有料プランは maxChecklistTemplates=null (無制限) のため isPaidTier ガードが
		// 上限ガードを兼ねる。family scope 復元は特定 child に紐づかないため per-child カウント
		// (checkChecklistTemplateLimit) は意味を持たない。

		const formData = await request.formData();
		const file = formData.get('file');

		let loaded: Awaited<ReturnType<typeof loadChecklistFromFile>>;
		try {
			loaded = await loadChecklistFromFile(file as File);
		} catch (e) {
			if (e instanceof FileSourceError) return fail(400, { error: e.message });
			return fail(400, { error: ADMIN_FORM_ERROR_LABELS.fileParseFailed });
		}

		const templateName = deriveRestoreTemplateName(loaded.displayName);
		try {
			const result = await importChecklistTemplateFromPayload(
				loaded.payload,
				templateName,
				'📋',
				tenantId,
			);
			return {
				restored: true,
				fileName: loaded.displayName,
				templateName,
				imported: result.imported,
				skipped: result.skipped,
				importedItems: result.importedItems,
				failed: result.failed,
			};
		} catch (e) {
			logger.error('[admin/checklists] 復元失敗', {
				error: e instanceof Error ? e.message : String(e),
			});
			return fail(500, { error: ADMIN_FORM_ERROR_LABELS.importFailed });
		}
	},
} satisfies Actions);

/**
 * #3079: 復元ファイル名からテンプレート名を導出する。
 *
 * export 側 (`/api/v1/checklists/export`) はファイル名を `checklist-<safeName>.json` で出力する。
 * 復元時は逆に prefix / 拡張子を剥がして元の name を復元する。checklist payload schema は name を
 * 持たない (`{ timing, items }`) ため、ファイル名がテンプレート名の round-trip キャリアとなる。
 * 想定外のファイル名 (prefix なし等) は安全な既定名にフォールバックする。
 */
function deriveRestoreTemplateName(fileName: string): string {
	const base = fileName.replace(/\.json$/i, '');
	const stripped = base.startsWith('checklist-') ? base.slice('checklist-'.length) : base;
	const cleaned = stripped.replace(/_/g, ' ').trim();
	return cleaned.length > 0 ? cleaned : ADMIN_CHECKLISTS_PAGE_LABELS.restoreFallbackName;
}
