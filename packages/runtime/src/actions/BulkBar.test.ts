import type { ResolvedRecordType } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { anyBulk, bulkOptions } from './BulkBar.tsx';

const rt = (ops: { update: boolean; delete: boolean }, fields: Record<string, unknown>[] = [{ name: 'stage' }]) =>
	({
		name: 'deal',
		operations: { create: true, read: true, ...ops },
		fields: fields.map((f) => ({ readOnly: false, computed: false, type: 'select', ...f })),
	}) as unknown as ResolvedRecordType;
const actions = [
	{ name: 'mark_won', recordType: 'deal', bulk: true },
	{ name: 'escalate', recordType: 'deal', bulk: false },
	{ name: 'merge', recordType: 'company', bulk: true },
];

describe('bulk actions on a list', () => {
	it('offer what the person may do to many, by default', () => {
		expect(bulkOptions({}, rt({ update: true, delete: true }), actions)).toEqual({
			edit: true,
			delete: true,
			actions: ['mark_won'],
		});
	});

	it('follow the list’s own choice', () => {
		const view = { bulkActions: [{ action: 'mark_won' }] };
		expect(bulkOptions(view, rt({ update: true, delete: true }), actions)).toEqual({
			edit: false,
			delete: false,
			actions: ['mark_won'],
		});
	});

	it('offer nothing the person can’t do, or no field that can’t take one value for all', () => {
		const o = bulkOptions(
			{},
			rt({ update: true, delete: false }, [
				{ name: 'total', computed: true },
				{ name: 'code', unique: true },
				{ name: 'created_tag', updateable: false },
			]),
			[],
		);
		expect(o).toEqual({ edit: false, delete: false, actions: [] });
		expect(anyBulk(o)).toBe(false);
	});

	it('excludes bulk actions the person lacks permission to run when runtime is provided', () => {
		const viewOnly = rt({ update: false, delete: false });
		const guardedActions = [
			{
				name: 'mark_won',
				recordType: 'deal',
				bulk: true,
				capabilities: { data: { deal: ['read' as const, 'update' as const] } },
			},
			{ name: 'summarize', recordType: 'deal', bulk: true, capabilities: { data: { deal: ['read' as const] } } },
		];
		const o = bulkOptions({}, viewOnly, guardedActions, {
			recordTypes: { deal: viewOnly },
			currentMember: 'mem_1',
		});
		expect(o).toEqual({ edit: false, delete: false, actions: ['summarize'] });
	});
});
