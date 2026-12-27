// src/lib/server/services/onboarding-service.ts
// オンボーディングチェックリスト — 自動完了検知

import { ONBOARDING_LABELS, OYAKAGI_LABELS, PAGE_TITLES } from '#lib/domain/labels.ts';
import { findTemplatesByChild } from '#lib/server/db/checklist-repo.ts';
import { getSetting, setSetting } from '#lib/server/db/settings-repo.ts';
import { getActivities } from '#lib/server/services/activity-service.ts';
import { getAllChildren } from '#lib/server/services/child-service.ts';
import { isSetupWizardInProgress } from '#lib/server/services/setup-service.ts';
import { getChildSpecialRewards } from '#lib/server/services/special-reward-service.ts';

export interface OnboardingItem {
	key: string;
	label: string;
	completed: boolean;
	href: string;
	/** false のアイテムは allCompleted 判定から除外される（Sub3 で折りたたみ UI が参照） */
	required: boolean;
}

export interface OnboardingProgress {
	items: OnboardingItem[];
	completedCount: number;
	totalCount: number;
	allCompleted: boolean;
	dismissed: boolean;
	nextRecommendation: OnboardingItem | null;
	/**
	 * セットアップウィザードを歩いている最中か (#4863 / PO 決裁 2026-09-09)。
	 *
	 * 再開バナー (`SetupResumeBanner`) の行き先をこれ 1 つで分ける。true なら
	 * `/setup/*` へ戻し、false なら従来どおり admin の次の未完了項目へ送る。
	 * **面は増やさない** — 1 つのバナーが 1 つの条件で行き先を変えるだけ。
	 *
	 * cognito では印が立たない (ウィザードは local モード限定) ため常に false になり、
	 * 既存の挙動は変わらない。
	 */
	wizardInProgress: boolean;
}

const DISMISSED_KEY = 'onboarding_dismissed';
const CHILD_SCREEN_VISITED_KEY = 'onboarding_child_screen_visited';

export async function getOnboardingProgress(
	tenantId: string,
	basePath: string,
): Promise<OnboardingProgress> {
	const [children, activities, pinHash, dismissed, childScreenVisited] = await Promise.all([
		getAllChildren(tenantId),
		getActivities(tenantId),
		getSetting('pin_hash', tenantId),
		getSetting(DISMISSED_KEY, tenantId),
		getSetting(CHILD_SCREEN_VISITED_KEY, tenantId),
	]);

	// Item 4: Check if any child has a checklist template
	let hasChecklist = false;
	for (const child of children) {
		const templates = await findTemplatesByChild(child.id, tenantId, false);
		if (templates.length > 0) {
			hasChecklist = true;
			break;
		}
	}

	// Item 3 (rewards): per-child reward が主軸 (ADR-0055)。
	//
	// #4910: 旧実装は family scope の `getRewardTemplates` (settings に JSON で持つ
	// 「特別なごほうび」template、`special-reward-service.ts` の `TEMPLATES_KEY`) の件数を
	// 見ていたが、setup 4/9 (`/setup/rewards`) の reward-set 取込は **per-child**
	// (`dispatchImport` → `special_rewards` テーブル、`getChildSpecialRewards` で読む表) に書く。
	// 判定元 (family template) と書込先 (per-child reward) が別表だったため、37 件取り込んでも
	// 「ごほうびプリセットを選ぶ ☐」が永久に未完了のままだった。checklist (直上) と同じ
	// per-child ループ形にして、実際に setup が書く表を見る。
	let hasReward = false;
	for (const child of children) {
		const { rewards } = await getChildSpecialRewards(child.id, tenantId);
		if (rewards.length > 0) {
			hasReward = true;
			break;
		}
	}

	const items: OnboardingItem[] = [
		{
			key: 'children',
			label: ONBOARDING_LABELS.itemChildren,
			completed: children.length > 0,
			href: `${basePath}/children`,
			required: true,
		},
		{
			key: 'activities',
			// Round 18 Cluster A (ADR-0045): 活動パック → labels.ts SSOT 経由 (TEMPLATE_TERMS atom 由来)
			label: PAGE_TITLES.setupPacks,
			completed: activities.length > 0,
			href: `${basePath}/activities`,
			required: true,
		},
		{
			key: 'rewards',
			label: ONBOARDING_LABELS.itemRewards,
			completed: hasReward,
			href: `${basePath}/rewards`,
			required: true,
		},
		{
			key: 'pin',
			label: OYAKAGI_LABELS.setupStep,
			completed: !!pinHash,
			href: `${basePath}/settings`,
			required: false,
		},
		{
			key: 'checklist',
			label: ONBOARDING_LABELS.itemChecklist,
			completed: hasChecklist,
			href: `${basePath}/checklists`,
			required: true,
		},
		{
			key: 'child_screen',
			label: ONBOARDING_LABELS.itemChildScreen,
			completed: childScreenVisited === 'true',
			href: '/switch',
			required: true,
		},
	];

	const completedCount = items.filter((i) => i.completed).length;
	const totalCount = items.length;
	const wizardInProgress = await isSetupWizardInProgress(tenantId);
	// #4868 adversarial round 4: **ウィザードを歩いている間は「完了」と言わない**。
	//
	// checklist の required 5 項目は step 1〜4 と `/switch` で埋まってしまうので、
	// ウィザードの後半 (rules / activities-defaults / challenges / **first-adventure** /
	// complete) を歩き終える前に `allCompleted` が立つ。その状態で `/admin` に着くと
	// 🎉「すべてのセットアップが完了しました！」と「非表示にする」が描かれ、押すと
	// `onboarding_dismissed` が立つ (**解除する経路は src に無い**)。`SetupResumeBanner` は
	// `/setup/questionnaire` への唯一のリンクなので、そこで戻り道が永久に閉じる。
	//
	// 同時刻に 2 つの画面が正反対を言う状態でもあった (バナー「セットアップの続き」と
	// admin「すべて完了しました」)。**判定を 1 箇所で揃える** — 印が立っている間は
	// 完了ではない。印は `/setup/complete` の load で降りる。
	const allCompleted =
		items.filter((i) => i.required).every((i) => i.completed) && !wizardInProgress;
	const nextRecommendation =
		items.find((i) => i.required && !i.completed) ?? items.find((i) => !i.completed) ?? null;

	return {
		items,
		completedCount,
		totalCount,
		allCompleted,
		dismissed: dismissed === 'true',
		nextRecommendation,
		wizardInProgress,
	};
}

export async function markChildScreenVisited(tenantId: string): Promise<void> {
	await setSetting(CHILD_SCREEN_VISITED_KEY, 'true', tenantId);
}

export async function dismissOnboarding(tenantId: string): Promise<void> {
	await setSetting(DISMISSED_KEY, 'true', tenantId);
}
