import { redirect } from '@sveltejs/kit';
import { getMarketplaceIndex, getMarketplaceItem } from '#lib/data/marketplace/index.ts';
import { SETUP_PACKS_LABELS } from '#lib/domain/labels.ts';
import type { ActivityPackPayload } from '#lib/domain/marketplace-item.ts';
// #2365 (ADR-0052): 新 Strategy + dispatchImport 経由
import { dispatchImport, marketplaceRegistry } from '#lib/marketplace/index.ts';
import { loadFromMarketplace } from '#lib/marketplace/sources/marketplace-source.ts';
import { requireTenantId } from '#lib/server/auth/factory.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import { trackSetupFunnel } from '#lib/server/services/setup-funnel-service.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.context) {
		redirect(302, '/auth/login');
	}
	const tenantId = requireTenantId(locals);

	// Guard: No children -> go back to step 1
	const children = await getAllChildren(tenantId);
	if (children.length === 0) {
		redirect(302, '/setup/children');
	}

	// Compute child age range for recommendations
	const ages = children.map((c) => c.age);
	const minAge = Math.min(...ages);
	const maxAge = Math.max(...ages);

	const activityPackMetas = getMarketplaceIndex().filter((m) => m.type === 'activity-pack');

	// Pack preview: include activity names for each pack
	const packsWithPreview = activityPackMetas.map((p) => {
		const full = getMarketplaceItem('activity-pack', p.itemId);
		const payload = full?.payload as ActivityPackPayload | undefined;
		const activities = payload
			? payload.activities.map((a) => ({
					name: a.name,
					icon: a.icon,
					categoryCode: a.categoryCode,
					// #1758 (#1709-D): must 推奨候補フラグを setup UI へ
					mustDefault: a.mustDefault === true,
				}))
			: [];
		return {
			packId: p.itemId,
			packName: p.name,
			description: p.description,
			icon: p.icon,
			targetAgeMin: p.targetAgeMin,
			targetAgeMax: p.targetAgeMax,
			tags: p.tags,
			activityCount: p.itemCount,
			activities,
			// #1758 (#1709-D): must 推奨候補件数（UI 表示用）
			mustDefaultCount: activities.filter((a) => a.mustDefault).length,
		};
	});

	return {
		packs: packsWithPreview,
		childAgeMin: minAge,
		childAgeMax: maxAge,
	};
};

export const actions: Actions = {
	importPacks: async ({ request, locals }) => {
		const tenantId = requireTenantId(locals);
		const formData = await request.formData();
		const packIds = formData.getAll('packIds').map((v) => v.toString());
		// #1758 (#1709-D): setup フローでも must 推奨採用を選べる（既定 ON）
		const applyMustDefaultRaw = formData.get('applyMustDefault')?.toString();
		const applyMustDefault =
			applyMustDefaultRaw === 'on' || applyMustDefaultRaw === 'true' || applyMustDefaultRaw === '1';

		if (packIds.length === 0) {
			// #4866 系 QM 監査 (onboarding) / PO 差し戻し 2026-09-09:
			// **ここだけ次の step ではなく `/setup/complete` へ飛んでいた**。0 件で入ると
			// rewards / rules / activities-defaults / challenges / first-adventure の **5 step を
			// まるごと飛ばして完了扱い**になり、`/setup/complete` の load が
			// `clearSetupWizardInProgress` で印まで降ろす — 中断者を戻す導線ごと閉じる。
			//
			// 兄弟 step (`rewards:83` / `rules:91`) と同じく「0 件でも次へ進む」に揃える。
			// 取り込んだ件数 0 を query で渡すのも兄弟と同形。
			redirect(302, '/setup/rewards?packsImported=0&packsSkipped=0');
		}

		let totalImported = 0;
		let totalSkipped = 0;
		const allErrors: string[] = [];

		// #4692: 取込先 child を明示する (service の first-child silent fallback は撤去済)。
		// 初期セットアップは「登録済みの全員に最初の活動を配る」意味なので家族全員が対象。
		const setupChildIds = (await getAllChildren(tenantId)).map((c) => c.id);
		if (setupChildIds.length === 0) {
			redirect(302, '/setup/children');
		}

		const descriptor = marketplaceRegistry.get('activity-pack');
		for (const packId of packIds) {
			try {
				const source = loadFromMarketplace('activity-pack', packId);
				const payload = descriptor.strategy.parse(source.payload) as ActivityPackPayload;
				const preview = await descriptor.strategy.preview(payload, { tenantId });

				if (preview.newItems > 0) {
					const result = await dispatchImport({
						typeCode: 'activity-pack',
						rawPayload: source.payload,
						displayName: source.displayName,
						ctx: { tenantId, presetId: packId, applyMustDefault, childIds: setupChildIds },
					});
					totalImported += result.imported;
					totalSkipped += result.skipped;
					allErrors.push(...result.errors);
				} else {
					totalSkipped += preview.total;
				}
			} catch {
				allErrors.push(SETUP_PACKS_LABELS.errorPackLoadFailed(packId));
			}
		}

		trackSetupFunnel('setup_packs_selected', tenantId, {
			packCount: packIds.length,
			imported: totalImported,
		});
		// #2140 MP-5: 次は /setup/rewards へ (β 3 step 分割)
		redirect(302, `/setup/rewards?packsImported=${totalImported}&packsSkipped=${totalSkipped}`);
	},

	skip: async ({ locals }) => {
		const tenantId = requireTenantId(locals);
		// スキップ時も推奨パックを自動適用（初期離脱防止）
		const children = await getAllChildren(tenantId);
		const ages = children.map((c) => c.age);
		const minAge = Math.min(...ages);
		const maxAge = Math.max(...ages);

		let autoImported = 0;
		const activityPackMetas = getMarketplaceIndex().filter((m) => m.type === 'activity-pack');
		const descriptor = marketplaceRegistry.get('activity-pack');
		for (const p of activityPackMetas) {
			if (p.targetAgeMin <= maxAge && p.targetAgeMax >= minAge) {
				try {
					const source = loadFromMarketplace('activity-pack', p.itemId);
					const payload = descriptor.strategy.parse(source.payload) as ActivityPackPayload;
					const preview = await descriptor.strategy.preview(payload, { tenantId });
					if (preview.newItems > 0) {
						// #1758: スキップ動線でも must 推奨は ON（最短で「今日のおやくそく」が機能する）
						const result = await dispatchImport({
							typeCode: 'activity-pack',
							rawPayload: source.payload,
							displayName: source.displayName,
							// #4692: 自動適用も配信先を明示 (登録済みの全員)
							ctx: {
								tenantId,
								presetId: p.itemId,
								applyMustDefault: true,
								childIds: children.map((c) => c.id),
							},
						});
						autoImported += result.imported;
					}
				} catch {
					// 自動適用失敗は無視（ユーザーは後から手動インポート可能）
				}
			}
		}

		trackSetupFunnel('setup_packs_skipped', tenantId, {
			autoImported,
		});
		// #2140 MP-5: 次は /setup/rewards へ (β 3 step 分割)
		redirect(302, `/setup/rewards?packsImported=${autoImported}&packsSkipped=0`);
	},
};
