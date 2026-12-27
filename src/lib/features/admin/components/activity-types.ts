import type { CategoryName } from '#lib/domain/categories.ts';
import type { ActivityId, CategoryId } from '#lib/domain/ids.ts';
/**
 * Shared types for admin activity management components.
 * These mirror the server-side Activity type but are safe for client-side use.
 */

export interface ActivityItem {
	id: ActivityId;
	name: string;
	categoryId: CategoryId;
	icon: string;
	basePoints: number;
	// #2362 PR-3 Phase 7b-2c: ChildActivity (per-child instance) は ageMin/ageMax/gradeLevel/
	// subcategory/description を持たないため optional 化。
	// 旧 Activity master は引き続き値あり、ChildActivity は undefined。
	ageMin?: number | null;
	ageMax?: number | null;
	isVisible: number;
	dailyLimit: number | null;
	sortOrder: number;
	source: string;
	gradeLevel?: string | null;
	subcategory?: string | null;
	description?: string | null;
	nameKana: string | null;
	nameKanji: string | null;
	triggerHint: string | null;
	isMainQuest: number;
	createdAt: string;
	// #1756 (#1709-B): 「今日のおやくそく」優先度（既定 'optional'）
	priority?: 'must' | 'optional';
}

export interface ActivityPackInfo {
	packId: string;
	packName: string;
	description: string;
	icon: string;
	targetAgeMin: number;
	targetAgeMax: number;
	tags: string[];
	activityCount: number;
}

export interface AiPreviewData {
	name: string;
	categoryId: CategoryId;
	icon: string;
	basePoints: number;
	nameKana: string | null;
	nameKanji: string | null;
	source: string;
}

/** Category info with label, description, and icon candidates */
export interface CategoryInfo {
	label: string;
	desc: string;
	icons: string[];
}

/** Point guide entry */
export interface PointGuideEntry {
	points: number;
	label: string;
	desc: string;
	color: string;
}

/**
 * Shared constants for activity forms.
 * #3607: key はカテゴリ SSOT ($lib/domain/categories.ts) の表示名。satisfies で全カテゴリの
 * 網羅をコンパイル時強制する (カテゴリ追加時に desc / icons の追記漏れが即 compile error)。
 * 参照側は表示名文字列で lookup するため公開型は Record<string, CategoryInfo> を維持。
 */
export const CATEGORY_INFO = {
	うんどう: {
		label: 'うんどう',
		desc: '体を動かす活動（走る、泳ぐ、ボール遊びなど）',
		icons: ['🤸', '⚽', '🏃', '🏊', '🚴', '⚾', '🎾', '🏀', '🤾', '🧗', '🥋', '💃'],
	},
	べんきょう: {
		label: 'べんきょう',
		desc: '頭を使う活動（読書、計算、ひらがな練習など）',
		icons: ['📖', '✏️', '🔢', '📝', '🧮', '📚', '🔬', '🌍', '💡', '🎵', '🇦', '🗣️'],
	},
	せいかつ: {
		label: 'せいかつ',
		desc: '生活習慣（歯みがき、片付け、お手伝いなど）',
		icons: ['🪥', '🧹', '👕', '🍽️', '🛏️', '🧺', '🚿', '🌱', '🐕', '🗑️', '👟', '💊'],
	},
	こうりゅう: {
		label: 'こうりゅう',
		desc: '人との関わり（あいさつ、お友達と遊ぶなど）',
		icons: ['🤝', '👋', '💬', '🎉', '👫', '🤗', '📱', '✉️', '🎭', '🙏', '🫂', '👨‍👩‍👧'],
	},
	そうぞう: {
		label: 'そうぞう',
		desc: '創造的活動（お絵描き、工作、音楽など）',
		icons: ['🎨', '✂️', '🎹', '🎸', '📷', '🏗️', '🧩', '🎤', '🖍️', '🎲', '📐', '🪡'],
	},
} satisfies Record<CategoryName, CategoryInfo> as Record<string, CategoryInfo>;

export const POINT_GUIDE: PointGuideEntry[] = [
	{
		points: 3,
		label: 'かんたん',
		desc: '毎日できること（あいさつ、歯みがきなど）',
		color: 'bg-[var(--color-rarity-common-bg)] text-[var(--color-action-success)]',
	},
	{
		points: 5,
		label: 'ふつう',
		desc: 'ちょっとがんばること（お手伝い、読書など）',
		color: 'bg-[var(--color-brand-100)] text-[var(--color-action-primary)]',
	},
	{
		points: 8,
		label: 'がんばる',
		desc: '時間がかかること（宿題、習い事の練習など）',
		color: 'bg-[var(--color-premium-bg)] text-[var(--color-premium)]',
	},
	{
		points: 10,
		label: 'すごい',
		desc: '特別なチャレンジ（発表、大会参加など）',
		color: 'bg-[var(--color-gold-100)] text-[var(--color-gold-700)]',
	},
];

export const SUB_ICON_PRESETS = [
	'🧹',
	'💧',
	'✨',
	'🎯',
	'📝',
	'🔥',
	'⭐',
	'🎵',
	'💪',
	'🧠',
	'❤️',
	'🌟',
	'🎁',
	'🏠',
	'👆',
	'🤲',
];

export const DAILY_LIMIT_OPTIONS = [
	{ val: '', label: '1回' },
	{ val: '2', label: '2回' },
	{ val: '3', label: '3回' },
	{ val: '0', label: '無制限' },
];
