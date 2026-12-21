// src/routes/(parent)/admin/settings/rules/+page.server.ts
// #2895: 取込済 bonus rule-preset の確認 + 有効/無効トグル + 削除のみのシンプル画面。
//
// PO 判断 (2026-06-04): 「とくべつルール (rule-preset)」の in-page marketplace 風 browse UI /
// OverflowMenu / help-restore-export dialog 系の装飾を削ぎ落とし、本画面は「現在ある bonus ルールを
// 確認して ON / OFF を切り替える + 削除する」だけに簡素化した。
//
// 動作する bonus 機構 (streak-bonus / category-challenge / early-bird / weekend-special 2x /
// self-study-reward) は存続させる。marketplace 詳細 → `?import=<presetId>` の bonus auto-import 経路は
// bonus 取込導線として維持する (family scope、即取込 + toast)。
//
// 既存取込済テナントのデータ整合: settings KVS の rule_preset_bonus_overrides JSON に
// 残る preset entry (撤去済 sibling-coop 等を含む) はそのまま toggle / 削除できる
// (graceful degradation、loadBonusOverrides 参照)。

import { fail } from '@sveltejs/kit';
import { getMarketplaceItem } from '#lib/data/marketplace/index.ts';
// #4512: form action のエラー文言は labels SSOT 経由 (docs/DESIGN.md §6 / ADR-0045)
import { ADMIN_FORM_ERROR_LABELS, ADMIN_RULES_PAGE_LABELS } from '#lib/domain/labels.ts';
// #2368 (ADR-0052): bonus state SSOT は marketplace strategy 配下に移動済。
import { dispatchImport } from '#lib/marketplace/index.ts';
import {
	loadBonusOverrides,
	removeBonusPreset,
	setBonusPresetEnabled,
} from '#lib/marketplace/strategies/rule-preset/bonus-state.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { withParentGate } from '#lib/server/auth/parent-gate.ts';
import { getSetting, setSetting } from '#lib/server/db/settings-repo.ts';
import { logger } from '#lib/server/logger.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const tenantId = requireTenantId(locals);

	let bonusOverrides: Awaited<ReturnType<typeof loadBonusOverrides>> = { presets: [] };
	try {
		bonusOverrides = await loadBonusOverrides(tenantId);
	} catch (e) {
		logger.error('[admin/settings/rules] loadBonusOverrides 失敗', { error: String(e) });
	}

	// marketplace 詳細 → `?import=<presetId>` で遷移した bonus preset の auto-import 用 validate。
	// 不正な presetId / 非 bonus type は client 側 toast で error 表示。dialog 不要 (family scope)。
	const importPresetIdRaw = url.searchParams.get('import')?.trim() || null;
	let importPresetId: string | null = null;
	let importPresetError: 'not-found' | 'wrong-type' | null = null;
	// #4711: wrong-type の案内に使う表示名 + 正規経路 (exchange は admin/rewards?import=<id>)。
	// 内部 ID (presetId) は表示文言には出さず、link の query にだけ載せる
	// (href 自体は client 側で resolve('/admin/rewards') から組む、svelte/no-navigation-without-resolve)。
	let importPresetName: string | null = null;
	let importWrongTypeRewardPresetId: string | null = null;
	if (importPresetIdRaw) {
		const item = getMarketplaceItem('rule-preset', importPresetIdRaw);
		if (!item) {
			importPresetError = 'not-found';
		} else if (
			!('ruleType' in item.payload) ||
			(item.payload as { ruleType: string }).ruleType !== 'bonus'
		) {
			// exchange は admin/rewards 経由、penalty / special は ADR-0012 細則で取込不可。
			importPresetError = 'wrong-type';
			importPresetName = item.name;
			if ((item.payload as { ruleType: string }).ruleType === 'exchange') {
				importWrongTypeRewardPresetId = item.itemId;
			}
		} else {
			importPresetId = importPresetIdRaw;
		}
	}

	// #3339: ごほうび交換の即時交換（親承認スキップ）設定。既定 OFF（親承認必須）。
	let rewardAutoApprove = false;
	try {
		rewardAutoApprove = (await getSetting('reward_auto_approve', tenantId)) === 'true';
	} catch (e) {
		logger.error('[admin/settings/rules] reward_auto_approve 取得失敗', { error: String(e) });
	}

	return {
		bonusPresets: bonusOverrides.presets,
		importPresetId,
		importPresetIdRaw,
		importPresetError,
		importPresetName,
		importWrongTypeRewardPresetId,
		rewardAutoApprove,
	};
};

export const actions: Actions = withParentGate({
	// #3339: ごほうび交換の即時交換 ON/OFF を settings KVS に保存する。
	setRewardAutoApprove: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const enabled = String(formData.get('enabled') ?? '').trim() === 'true';
		try {
			await setSetting('reward_auto_approve', enabled ? 'true' : 'false', tenantId);
			// #4023 AC4: 承認必須の ON / OFF は信頼機能の切替なので成功時も 1 行残す。
			// 汎用監査ログ基盤は作らない (ADR-0010)。`[AUDIT]` prefix は
			// src/lib/server/services/pin-operator-reset.ts の既存表記に揃える。
			logger.info('[AUDIT] [REWARD_AUTO_APPROVE] ごほうび交換の親承認設定を変更しました', {
				context: { tenantId, rewardAutoApprove: enabled },
			});
			return { rewardAutoApproveSuccess: true, rewardAutoApprove: enabled };
		} catch (e) {
			logger.error('[admin/settings/rules] setRewardAutoApprove 失敗', {
				error: String(e),
				context: { enabled },
			});
			return fail(500, { error: ADMIN_RULES_PAGE_LABELS.rewardApprovalUpdateFailed });
		}
	},

	togglePreset: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const presetId = String(formData.get('presetId') ?? '').trim();
		const enabledRaw = String(formData.get('enabled') ?? '').trim();

		if (!presetId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.presetIdRequired });
		const enabled = enabledRaw === 'true';

		try {
			await setBonusPresetEnabled(presetId, enabled, tenantId);
			return { toggleSuccess: true, presetId, enabled };
		} catch (e) {
			logger.error('[admin/settings/rules] togglePreset 失敗', {
				error: String(e),
				context: { presetId, enabled },
			});
			return fail(500, { error: ADMIN_RULES_PAGE_LABELS.updateFailed });
		}
	},

	removePreset: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const presetId = String(formData.get('presetId') ?? '').trim();

		if (!presetId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.presetIdRequired });

		try {
			await removeBonusPreset(presetId, tenantId);
			return { removeSuccess: true, presetId };
		} catch (e) {
			logger.error('[admin/settings/rules] removePreset 失敗', {
				error: String(e),
				context: { presetId },
			});
			return fail(500, { error: ADMIN_RULES_PAGE_LABELS.removeFailed });
		}
	},

	// marketplace 詳細 → `?import=<presetId>` bonus auto-import (ADR-0052 dispatchImport 経由)
	importMarketplaceRulePreset: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const presetId = String(formData.get('presetId') ?? '').trim();
		if (!presetId) return fail(400, { error: ADMIN_FORM_ERROR_LABELS.presetIdRequired });

		const item = getMarketplaceItem('rule-preset', presetId);
		if (!item) {
			return fail(404, { error: ADMIN_FORM_ERROR_LABELS.presetNotFoundNamed(presetId) });
		}

		try {
			const result = await dispatchImport({
				typeCode: 'rule-preset',
				rawPayload: item.payload,
				displayName: item.name,
				// #4711: 表示名 / icon を Strategy に渡す (保存レコードに内部 ID が残らないように)。
				ctx: { tenantId, presetId, presetName: item.name, presetIcon: item.icon },
			});
			return {
				packName: result.packName,
				imported: result.imported,
				skipped: result.skipped,
				total: result.total,
				errors: result.errors,
				// #2955: rule-preset の errors は warnings (already-imported 等の非失敗) を merge した
				// 表示ログ。失敗判定は genuine error 数の failed を使う (warnings 誤算入の根治)。
				failed: result.failed,
				presetId,
			};
		} catch (e) {
			logger.error('[admin/settings/rules] importMarketplaceRulePreset 失敗', {
				error: e instanceof Error ? e.message : String(e),
				stack: e instanceof Error ? e.stack : undefined,
				context: { presetId },
			});
			return fail(500, { error: ADMIN_FORM_ERROR_LABELS.importFailed });
		}
	},
} satisfies Actions);
