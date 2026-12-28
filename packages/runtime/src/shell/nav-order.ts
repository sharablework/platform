/**
 * Pure tree reordering for app navigation items (flat tabs and grouped items).
 * Shared by drag-and-drop and keyboard reordering in `DesignNavList`.
 */
import type { NavItem } from '@sharablework/metadata';

/** Index path into the recursive `navigation` array, e.g. `[2]` or `[1, 0]`. */
export type NavPath = readonly number[];

export function pathKey(path: NavPath): string {
	return path.join('.');
}

export function parsePath(key: string): NavPath {
	return key.split('.').map(Number);
}

export function samePath(a: NavPath, b: NavPath): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

function isPrefix(prefix: NavPath, full: NavPath): boolean {
	return prefix.length <= full.length && prefix.every((v, i) => v === full[i]);
}

/** Look up the item at `path`, or `undefined` if out of bounds. */
export function getNavItem(items: NavItem[], path: NavPath): NavItem | undefined {
	if (path.length === 0) return undefined;
	let list = items;
	let current: NavItem | undefined;
	for (const idx of path) {
		if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) return undefined;
		current = list[idx];
		list = current.kind === 'group' ? current.items : [];
	}
	return current;
}

/** Return the sibling array containing the item at `path`, or `undefined` if invalid. */
export function getNavSiblings(items: NavItem[], path: NavPath): NavItem[] | undefined {
	if (path.length === 0) return undefined;
	let list = items;
	for (let i = 0; i < path.length - 1; i++) {
		const idx = path[i];
		if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) return undefined;
		const node = list[idx];
		if (node.kind !== 'group') return undefined;
		list = node.items;
	}
	const last = path[path.length - 1];
	return Number.isInteger(last) && last >= 0 && last < list.length ? list : undefined;
}

function cloneNav(items: NavItem[]): NavItem[] {
	return items.map((item) => (item.kind === 'group' ? { ...item, items: cloneNav(item.items) } : { ...item }));
}

function listAtParent(items: NavItem[], parent: NavPath): NavItem[] | undefined {
	let list = items;
	for (const idx of parent) {
		const node = list[idx];
		if (node?.kind !== 'group') return undefined;
		list = node.items;
	}
	return list;
}

/**
 * Move the nav item at `from` before or after the item at `target`.
 * Returns `null` if the move is invalid or leaves the order unchanged.
 */
export function moveNavItem(
	items: NavItem[],
	from: NavPath,
	target: NavPath,
	side: 'before' | 'after',
): { next: NavItem[]; to: NavPath } | null {
	if (from.length === 0 || target.length === 0) return null;
	if (samePath(from, target) || isPrefix(from, target)) return null;

	const moving = getNavItem(items, from);
	if (!moving) return null;
	if (!getNavSiblings(items, target)) return null;
	// Keep groups at the top level so builders don't accidentally nest groups inside groups.
	if (moving.kind === 'group' && target.length > 1) return null;

	const fromParent = from.slice(0, -1);
	const fromIdx = from[from.length - 1];
	const targetParent = target.slice(0, -1);
	const targetIdx = target[target.length - 1];

	if (samePath(fromParent, targetParent)) {
		const beforeIdx = side === 'before' ? targetIdx : targetIdx + 1;
		if (beforeIdx === fromIdx || beforeIdx === fromIdx + 1) return null;
		const next = cloneNav(items);
		const siblings = listAtParent(next, fromParent);
		if (!siblings) return null;
		const [removed] = siblings.splice(fromIdx, 1);
		const insertIdx = beforeIdx > fromIdx ? beforeIdx - 1 : beforeIdx;
		siblings.splice(insertIdx, 0, removed);
		return { next, to: [...fromParent, insertIdx] };
	}

	const next = cloneNav(items);
	const sourceSiblings = listAtParent(next, fromParent);
	if (!sourceSiblings) return null;
	const [removed] = sourceSiblings.splice(fromIdx, 1);

	const adjustedTarget = [...target];
	if (isPrefix(fromParent, target) && fromIdx < adjustedTarget[fromParent.length]) {
		adjustedTarget[fromParent.length] -= 1;
	}
	const adjustedParent = adjustedTarget.slice(0, -1);
	const adjustedIdx = adjustedTarget[adjustedTarget.length - 1];
	const destSiblings = listAtParent(next, adjustedParent);
	if (!destSiblings) return null;
	const insertIdx = side === 'before' ? adjustedIdx : adjustedIdx + 1;
	destSiblings.splice(insertIdx, 0, removed);
	return { next, to: [...adjustedParent, insertIdx] };
}

/** Move the item at `path` one step earlier (`-1`) or later (`1`) among its siblings. */
export function stepNavItem(items: NavItem[], path: NavPath, dir: -1 | 1): { next: NavItem[]; to: NavPath } | null {
	const siblings = getNavSiblings(items, path);
	if (!siblings) return null;
	const idx = path[path.length - 1];
	const nextIdx = idx + dir;
	if (nextIdx < 0 || nextIdx >= siblings.length) return null;
	const target = [...path.slice(0, -1), nextIdx];
	return moveNavItem(items, path, target, dir < 0 ? 'before' : 'after');
}
