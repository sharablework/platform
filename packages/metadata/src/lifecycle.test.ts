import { describe, expect, it } from 'vitest';
import {
	allowedTransitionsFrom,
	describeLifecycle,
	findTransition,
	idToName,
	type LifecycleDef,
	makeField,
	mapRecordTypeFields,
	nameToId,
	type RecordTypeDef,
	type TableDef,
	validateLifecycle,
} from './index.ts';

const table: TableDef = {
	id: 'tbl_exp1',
	name: 'expense',
	label: 'Expense',
	pluralLabel: 'Expenses',
	storage: 'native',
	capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
	fields: [
		makeField({ name: 'title', label: 'Title', type: 'text', required: true }),
		makeField({ name: 'amount', label: 'Amount', type: 'currency' }),
		makeField({ name: 'receipt', label: 'Receipt', type: 'url' }),
		makeField({
			name: 'status',
			label: 'Status',
			type: 'select',
			options: ['Draft', 'Submitted', 'Approved', 'Rejected', 'Paid'],
		}),
		makeField({
			name: 'approver',
			label: 'Approver',
			type: 'reference',
			reference: { targets: ['@member'], cardinality: 'one' },
		}),
	],
};

const lifecycle: LifecycleDef = {
	field: 'status',
	initial: 'Draft',
	terminal: ['Paid'],
	transitions: [
		{ from: ['Draft', 'Rejected'], to: 'Submitted', requireFields: ['receipt'], when: 'amount > 0' },
		{
			from: 'Submitted',
			to: 'Approved',
			approval: { approverField: 'approver', roles: ['finance'], onReject: 'Rejected' },
		},
		{ from: 'Approved', to: 'Paid', roles: ['finance'] },
	],
};

describe('record lifecycle metadata', () => {
	it('validates clean lifecycles and catches unknown states, self-loops, and bad approver fields', () => {
		expect(validateLifecycle(lifecycle, table.fields)).toEqual([]);
		expect(findTransition(lifecycle, 'Draft', 'Submitted')?.to).toBe('Submitted');
		expect(findTransition(lifecycle, 'Draft', 'Approved')).toBeUndefined();
		expect(findTransition(lifecycle, 'Paid', 'Draft')).toBeUndefined();
		expect(allowedTransitionsFrom(lifecycle, 'Rejected').map((t) => t.to)).toEqual(['Submitted']);

		// Non-select lifecycle field fails
		expect(validateLifecycle({ ...lifecycle, field: 'title' }, table.fields)[0]?.code).toBe('invalid');
		// Unknown choice fails
		expect(validateLifecycle({ ...lifecycle, initial: 'Unknown' }, table.fields)[0]?.code).toBe('unknown_option');
		// Non-member approverField fails
		expect(
			validateLifecycle(
				{
					...lifecycle,
					transitions: [{ from: 'Submitted', to: 'Approved', approval: { approverField: 'title' } }],
				},
				table.fields,
			)[0]?.code,
		).toBe('invalid');
	});

	it('maps lifecycle field references between names and ids cleanly', () => {
		const rt: RecordTypeDef = {
			id: 'rt_exp1',
			name: 'expense',
			label: 'Expense',
			pluralLabel: 'Expenses',
			table: 'expense',
			operations: { create: true, read: true, update: true, delete: true },
			fields: table.fields.map((f) => ({ field: f.name, visible: true })),
			lifecycle,
			display: { title: { field: 'title' }, cardFields: ['amount', 'status'] },
			ai: { expose: false, guidance: {}, confirmWrites: { create: false, update: false, delete: false } },
		};
		const stored = mapRecordTypeFields(rt, nameToId(table));
		expect(stored.lifecycle?.field).toMatch(/^fld_/);
		expect(stored.lifecycle?.transitions[0]?.requireFields?.[0]).toMatch(/^fld_/);
		expect(stored.lifecycle?.transitions[1]?.approval?.approverField).toMatch(/^fld_/);

		const authored = mapRecordTypeFields(stored, idToName(table));
		expect(authored.lifecycle).toEqual(lifecycle);
		expect(describeLifecycle(lifecycle)).toEqual([
			'Draft / Rejected → Submitted',
			'Submitted → Approved (requires approval)',
			'Approved → Paid',
		]);
	});
});
