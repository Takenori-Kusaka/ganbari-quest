<script lang="ts">
import { page } from '$app/state';
import { ICON_HOME, ICON_STATUS, ICON_SWITCH } from '#lib/domain/icons.ts';
import { CHILD_SHOP_LABELS, UI_COMPONENTS_LABELS } from '#lib/domain/labels.ts';
import { playSound } from '#lib/ui/sound/play-sound.ts';

interface NavItem {
	href: string;
	icon: string;
	label: string;
}

interface Props {
	items?: NavItem[];
	iconOnly?: boolean;
}

const defaultItems: NavItem[] = [
	{ href: '/home', icon: ICON_HOME, label: UI_COMPONENTS_LABELS.bottomNavHome },
	{ href: '/shop', icon: CHILD_SHOP_LABELS.navIcon, label: CHILD_SHOP_LABELS.navLabel },
	{ href: '/status', icon: ICON_STATUS, label: UI_COMPONENTS_LABELS.bottomNavStrength },
	{ href: '/switch', icon: ICON_SWITCH, label: UI_COMPONENTS_LABELS.bottomNavFamily },
];

let { items = defaultItems, iconOnly = false }: Props = $props();

function isActive(href: string): boolean {
	return page.url.pathname.startsWith(href);
}

/**
 * 子供チュートリアルの spotlight 対象 anchor (#4652)。
 * 「下の『つよさ / ステータス』を押すと…」「ポイントは『ショップ』で…」の step が
 * 実要素に spotlight できるよう、該当 nav 項目に data-tutorial を付ける
 * (対象が無い step を中央 fallback で成立させない、EPIC #4650 判断 4)。
 */
function tutorialAnchor(href: string): string | undefined {
	if (href.includes('/status')) return 'nav-status';
	if (href.includes('/shop')) return 'nav-shop';
	return undefined;
}
</script>

<nav
	class="fixed bottom-0 left-0 right-0 z-30 flex items-stretch justify-around
		bg-[var(--theme-nav)] border-t border-black/10 safe-area-bottom"
	data-testid="bottom-nav"
	aria-label={UI_COMPONENTS_LABELS.bottomNavAriaLabel}
>
	{#each items as item (item.href)}
		<a
			href={item.href}
			use:playSound={'tap'}
			class="tap-target flex flex-col items-center justify-center gap-0.5 flex-1 py-[var(--sp-sm)]
				transition-colors min-h-16
				{isActive(item.href)
					? 'text-[var(--color-text-accent-on-theme-nav)] font-bold'
					: 'text-[var(--color-text-on-theme-nav)]'}"
			aria-current={isActive(item.href) ? 'page' : undefined}
			aria-label={iconOnly ? item.label : undefined}
			data-testid="nav-{item.href.split('/').pop()}"
			data-tutorial={tutorialAnchor(item.href)}
		>
			<span class="{iconOnly ? 'text-3xl' : 'text-2xl'}" aria-hidden="true">{item.icon}</span>
			{#if !iconOnly}
				<span class="text-xs">{item.label}</span>
			{/if}
		</a>
	{/each}
</nav>

<style>
	.safe-area-bottom {
		padding-bottom: env(safe-area-inset-bottom, 0px);
	}
</style>
