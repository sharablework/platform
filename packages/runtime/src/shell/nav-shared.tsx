/**
 * Shared navigation item metadata, keys, active highlight and route-direction helpers.
 * Kept free of `@dnd-kit` so published apps never bundle drag-and-drop code.
 */
import type { NavItem } from '@sharablework/metadata';
import type { AppRuntime } from '@sharablework/renderer';
import { glide } from '@sharablework/ui';
import { type MouseEvent, useLayoutEffect, useRef } from 'react';

/**
 * `route` (§7.9.3): the new page comes in from the side moved towards: down the menu from the right, up the menu
 * from the left (anything else rises in). The menu's highlight glides from the item it left.
 */
let navDir: 1 | -1 | 0 = 0;
let lastHighlight: DOMRect | undefined;

export function getNavDir(): 1 | -1 | 0 {
	return navDir;
}

export function noteDirection(e: MouseEvent<HTMLAnchorElement>) {
	const current = document.querySelector('nav [aria-current="page"]');
	navDir = current && current.getBoundingClientRect().top > e.currentTarget.getBoundingClientRect().top ? -1 : 1;
}

export function NavHighlight() {
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const now = el.getBoundingClientRect();
		if (lastHighlight) glide(el, lastHighlight.top - now.top);
		lastHighlight = now;
		return () => {
			lastHighlight = el.getBoundingClientRect();
		};
	}, []);
	return (
		<span ref={ref} aria-hidden className="absolute inset-0 rounded-control bg-surface shadow-ui">
			<span className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-primary" />
		</span>
	);
}

/** Stable React keys for a list of nav items so reordered items keep their DOM identity. */
export function navItemKeys(items: NavItem[]): string[] {
	const seen = new Map<string, number>();
	return items.map((item) => {
		const base =
			item.kind === 'view'
				? `view:${item.view}`
				: item.kind === 'page'
					? `page:${item.page}`
					: item.kind === 'group'
						? `group:${item.label}`
						: `link:${item.url}`;
		const n = seen.get(base) ?? 0;
		seen.set(base, n + 1);
		return n === 0 ? base : `${base}:${n}`;
	});
}

export function navItemLabel(item: NavItem, runtime: AppRuntime): string {
	if (item.kind === 'view') return item.label ?? runtime.views[item.view]?.view.label ?? item.view;
	if (item.kind === 'page') return item.label ?? runtime.pages[item.page]?.label ?? item.page;
	return item.label;
}

export function navItemMeta(item: Exclude<NavItem, { kind: 'group' }>, runtime: AppRuntime, root: string) {
	const to =
		item.kind === 'view' ? `${root}/v/${item.view}` : item.kind === 'page' ? `${root}/pg/${item.page}` : item.url;
	const label = navItemLabel(item, runtime);
	const kind: 'dashboard' | 'page' | 'view' | 'link' =
		item.kind === 'page' ? (runtime.pages[item.page]?.kind === 'dashboard' ? 'dashboard' : 'page') : item.kind;
	const icon = item.kind === 'link' ? undefined : item.icon;
	const safeHref = item.kind === 'link' && /^https?:\/\//i.test(to) ? to : undefined;
	return { to, label, kind, icon, safeHref };
}
