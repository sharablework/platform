import type { NavItem } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { getNavItem, moveNavItem, parsePath, pathKey, stepNavItem } from './nav-order.ts';

const flat: NavItem[] = [
	{ kind: 'page', page: 'dashboard', label: 'Dashboard' },
	{ kind: 'view', view: 'expenses', label: 'All Expenses' },
	{ kind: 'view', view: 'income', label: 'Income' },
	{ kind: 'view', view: 'budgets', label: 'Budgets' },
];

const labels = (items: NavItem[]): unknown[] =>
	items.map((i) => (i.kind === 'group' ? { group: i.label, items: labels(i.items) } : i.label));

describe('nav-order', () => {
	it('encodes and decodes paths', () => {
		expect(pathKey([2])).toBe('2');
		expect(pathKey([1, 0, 3])).toBe('1.0.3');
		expect(parsePath('1.0.3')).toEqual([1, 0, 3]);
	});

	it('reorders top-level tabs forward, backward, to start and to end', () => {
		const movedToStart = moveNavItem(flat, [3], [0], 'before');
		expect(movedToStart?.to).toEqual([0]);
		expect(labels(movedToStart?.next ?? [])).toEqual(['Budgets', 'Dashboard', 'All Expenses', 'Income']);

		const movedToEnd = moveNavItem(flat, [0], [3], 'after');
		expect(movedToEnd?.to).toEqual([3]);
		expect(labels(movedToEnd?.next ?? [])).toEqual(['All Expenses', 'Income', 'Budgets', 'Dashboard']);

		const movedMiddle = moveNavItem(flat, [0], [2], 'before');
		expect(movedMiddle?.to).toEqual([1]);
		expect(labels(movedMiddle?.next ?? [])).toEqual(['All Expenses', 'Dashboard', 'Income', 'Budgets']);
	});

	it('returns null for no-op drops and out-of-bounds paths', () => {
		expect(moveNavItem(flat, [1], [1], 'before')).toBeNull();
		expect(moveNavItem(flat, [1], [0], 'after')).toBeNull();
		expect(moveNavItem(flat, [1], [2], 'before')).toBeNull();
		expect(moveNavItem(flat, [9], [0], 'before')).toBeNull();
		expect(moveNavItem(flat, [0], [9], 'before')).toBeNull();
		expect(moveNavItem(flat, [], [0], 'before')).toBeNull();
	});

	it('steps items up and down among siblings with keyboard navigation', () => {
		expect(stepNavItem(flat, [0], -1)).toBeNull();
		expect(stepNavItem(flat, [3], 1)).toBeNull();

		const down = stepNavItem(flat, [0], 1);
		expect(down?.to).toEqual([1]);
		expect(labels(down?.next ?? [])).toEqual(['All Expenses', 'Dashboard', 'Income', 'Budgets']);

		const up = stepNavItem(flat, [2], -1);
		expect(up?.to).toEqual([1]);
		expect(labels(up?.next ?? [])).toEqual(['Dashboard', 'Income', 'All Expenses', 'Budgets']);
	});

	it('supports grouped navigation, moving items within/across groups, and forbids nesting groups', () => {
		const grouped: NavItem[] = [
			{ kind: 'page', page: 'dashboard', label: 'Dashboard' },
			{
				kind: 'group',
				label: 'Money',
				items: [
					{ kind: 'view', view: 'expenses', label: 'Expenses' },
					{ kind: 'view', view: 'income', label: 'Income' },
				],
			},
			{
				kind: 'group',
				label: 'Planning',
				items: [{ kind: 'view', view: 'budgets', label: 'Budgets' }],
			},
		];

		// Reorder within a group
		const inside = stepNavItem(grouped, [1, 0], 1);
		expect(inside?.to).toEqual([1, 1]);
		expect(labels(inside?.next ?? [])).toEqual([
			'Dashboard',
			{ group: 'Money', items: ['Income', 'Expenses'] },
			{ group: 'Planning', items: ['Budgets'] },
		]);

		// Move top-level item into a group after it (adjusts target path after removal)
		const intoGroup = moveNavItem(grouped, [0], [1, 0], 'before');
		expect(intoGroup?.to).toEqual([0, 0]);
		expect(labels(intoGroup?.next ?? [])).toEqual([
			{ group: 'Money', items: ['Dashboard', 'Expenses', 'Income'] },
			{ group: 'Planning', items: ['Budgets'] },
		]);

		// Move item out of a group to top level
		const outOfGroup = moveNavItem(grouped, [1, 1], [0], 'before');
		expect(outOfGroup?.to).toEqual([0]);
		expect(labels(outOfGroup?.next ?? [])).toEqual([
			'Income',
			'Dashboard',
			{ group: 'Money', items: ['Expenses'] },
			{ group: 'Planning', items: ['Budgets'] },
		]);

		// Move item across groups
		const acrossGroups = moveNavItem(grouped, [1, 0], [2, 0], 'after');
		expect(acrossGroups?.to).toEqual([2, 1]);
		expect(labels(acrossGroups?.next ?? [])).toEqual([
			'Dashboard',
			{ group: 'Money', items: ['Income'] },
			{ group: 'Planning', items: ['Budgets', 'Expenses'] },
		]);

		// Reorder a group at the top level
		const moveGroup = moveNavItem(grouped, [2], [0], 'before');
		expect(moveGroup?.to).toEqual([0]);
		expect(labels(moveGroup?.next ?? [])).toEqual([
			{ group: 'Planning', items: ['Budgets'] },
			'Dashboard',
			{ group: 'Money', items: ['Expenses', 'Income'] },
		]);

		// Dropping a group inside itself or another group is forbidden
		expect(moveNavItem(grouped, [1], [1, 0], 'before')).toBeNull();
		expect(moveNavItem(grouped, [1], [2, 0], 'before')).toBeNull();

		// Lookups match expected nodes
		expect(getNavItem(grouped, [1, 1])).toEqual({ kind: 'view', view: 'income', label: 'Income' });
		expect(getNavItem(grouped, [1, 5])).toBeUndefined();
	});
});
