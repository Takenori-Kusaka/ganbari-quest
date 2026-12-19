// #2140 MP-5: setup wizard β 採用 (3 step 分割) — step 2「ごほうび一括追加」
// `setup/packs/+page.server.ts` を template として横展開（ADR-0014 整合）。
//
// 既存ロジックとの差分:
// - reward-set は子供毎に紐付くため childId 引数を受け取る（複数子供時は最初の 1 名を auto-select、
//   親が UI で切替可能）
// - skip 動線は packs と異なり「auto-import なし」(reward は趣味性が強く、親に選んでほしいため)
// - 次の遷移先は /setup/rules

import { fail, redirect } from '@sveltejs/kit';
import { getMarketplaceIndex, getMarketplaceItem } from '#lib/data/marketplace/index.ts';
import { asChildId } from '#lib/domain/ids.ts';
import { SETUP_REWARDS_LABELS } from '#lib/domain/labels.ts';
import type { RewardSetPayload } from '#lib/domain/marketplace-item.ts';
// #2366 (ADR-0052): reward-set を新 Strategy + dispatchImport 経由に移行。
// `#lib/marketplace/index.ts` の eager-load (`./types/reward-set`) で Registry 登録される。
import { dispatchImport } from '#lib/marketplace/index.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { logger } from '#lib/server/logger.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import { trackSetupFunnel } from '#lib/server/services/setup-funnel-service.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.context) {
		redirect(302, '/auth/login');
	}
	const tenantId = requireTenantId(locals);

	// Guard: No children -> go back to step 1
	const children = await getAllChildren(tenantId);
	if (children.length === 0) {
		redirect(302, '/setup/children');
	}

	// #4912: 直前の step (活動パック取込) の結果を透過する。旧実装は
	// `?packsImported=N&packsSkipped=M` を付けて redirect しながらどこでも読んでいなかった
	// ため、親は「42件追加 / 49件はスキップ」を一度も確認できなかった。
	const packsImported = Number(url.searchParams.get('packsImported') ?? 0);
	const packsSkipped = Number(url.searchParams.get('packsSkipped') ?? 0);

	// Compute child age range for recommendations
	const ages = children.map((c) => c.age);
	const minAge = Math.min(...ages);
	const maxAge = Math.max(...ages);

	const rewardSetMetas = getMarketplaceIndex().filter((m) => m.type === 'reward-set');

	const rewardSetsWithPreview = rewardSetMetas.map((p) => {
		const full = getMarketplaceItem('reward-set', p.itemId);
		const payload = full?.payload as RewardSetPayload | undefined;
		const rewards = payload
			? payload.rewards.map((r) => ({
					title: r.title,
					icon: r.icon,
					points: r.points,
				}))
			: [];
		return {
			itemId: p.itemId,
			name: p.name,
			description: p.description,
			icon: p.icon,
			targetAgeMin: p.targetAgeMin,
			targetAgeMax: p.targetAgeMax,
			tags: p.tags,
			rewardCount: p.itemCount,
			rewards,
		};
	});

	return {
		rewardSets: rewardSetsWithPreview,
		children: children.map((c) => ({ id: c.id, nickname: c.nickname, age: c.age })),
		childAgeMin: minAge,
		childAgeMax: maxAge,
		packsImported,
		packsSkipped,
	};
};

export const actions: Actions = {
	importRewards: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const itemIds = formData.getAll('itemIds').map((v) => v.toString());
		const childIdRaw = formData.get('childId')?.toString();
		const childId = childIdRaw ? asChildId(childIdRaw) : null;

		if (itemIds.length === 0 || !childId) {
			// Nothing to import — fall through to next step
			redirect(302, '/setup/rules?rewardsImported=0&rewardsSkipped=0');
		}

		// childId はフォーム (hidden input) から来るため、家族の子供かを確かめてから取込に渡す。
		// 取込の service は childId と tenantId を別々に受け取り、両者の所属を照合しない。
		// 照合しないと、改ざんした childId で自テナント内に他家族の子供 ID に紐づくごほうびが作られる
		// (admin/rewards の importPresetToChildren / importMarketplaceRewardSet と同じ防御)。
		const tenantChildren = await getAllChildren(tenantId);
		if (!tenantChildren.some((c) => c.id === childId)) {
			logger.warn('[setup/rewards] tenant 外 child ID が importRewards に指定された', {
				context: { childId, tenantId, itemCount: itemIds.length },
			});
			return fail(403, { error: SETUP_REWARDS_LABELS.errorChildNotFound });
		}

		let totalImported = 0;
		let totalSkipped = 0;
		const allErrors: string[] = [];

		for (const itemId of itemIds) {
			try {
				const item = getMarketplaceItem('reward-set', itemId);
				if (!item) {
					allErrors.push(SETUP_REWARDS_LABELS.errorSetNotFound(itemId));
					continue;
				}
				// #2366 (ADR-0052): Strategy + dispatchImport 経由でインポート。
				// requiresChildId=true の Descriptor が ctx.childId 必須を表明する。
				// 全件重複の場合 imported===0 / skipped===total となり同等動作。
				const result = await dispatchImport({
					typeCode: 'reward-set',
					rawPayload: item.payload,
					displayName: item.name,
					ctx: { tenantId, presetId: itemId, childId },
				});
				totalImported += result.imported;
				totalSkipped += result.skipped;
				allErrors.push(...result.errors);
			} catch {
				allErrors.push(SETUP_REWARDS_LABELS.errorSetLoadFailed(itemId));
			}
		}

		trackSetupFunnel('setup_rewards_selected', tenantId, {
			itemCount: itemIds.length,
			childId,
			imported: totalImported,
		});
		redirect(302, `/setup/rules?rewardsImported=${totalImported}&rewardsSkipped=${totalSkipped}`);
	},

	skip: async ({ locals }) => {
		const tenantId = requireTenantId(locals);
		trackSetupFunnel('setup_rewards_skipped', tenantId, {});
		// #2140 MP-5: reward は趣味性が強いため auto-import なし。次の step に進むだけ
		redirect(302, '/setup/rules?rewardsImported=0&rewardsSkipped=0');
	},
};
