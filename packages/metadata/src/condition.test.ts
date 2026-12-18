import { evaluateIn } from '@sharablework/expressions';
import { describe, expect, it } from 'vitest';
import { celVars } from './cel-values.ts';
import { type ConditionField, celToCondition, conditionOps, conditionToCel, describeCondition } from './condition.ts';
import type { FieldDef } from './fields.ts';
import type { Filter } from './filter.ts';

const fields: ConditionField[] = [
	{ name: 'title', label: 'Title', type: 'text' },
	{
		name: 'stage',
		label: 'Stage',
		type: 'select',
		options: [
			{ value: 'lead', label: 'Lead' },
			{ value: 'won', label: 'Won' },
			{ value: 'lost', label: 'Lost' },
		],
	},
	{ name: 'tags', label: 'Tags', type: 'multiSelect' },
	{ name: 'amount', label: 'Amount', type: 'currency' },
	{ name: 'urgent', label: 'Urgent', type: 'boolean' },
	{ name: 'close_date', label: 'Close date', type: 'date' },
	{ name: 'company', label: 'Company', type: 'reference', reference: { targets: ['company'], cardinality: 'one' } },
];

/** Evaluate a written condition over one record, as forms and the server do. */
function holds(filter: Filter, values: Record<string, unknown>, today = '2026-06-15'): boolean {
	const cel = conditionToCel(filter, fields);
	const vars = celVars(fields as unknown as FieldDef[], values, 'UTC');
	const r = evaluateIn('visibility', cel, vars, { timeZone: 'UTC', now: new Date(`${today}T12:00:00Z`) });
	return Boolean(r);
}

describe('conditions', () => {
	const rows: Filter[] = [
		{ field: 'title', op: 'eq', value: 'Acme "deal"' },
		{ field: 'title', op: 'neq', value: 'x' },
		{ field: 'title', op: 'contains', value: 'renew' },
		{ field: 'title', op: 'startsWith', value: 'A' },
		{ field: 'stage', op: 'in', value: ['won', 'lost'] },
		{ field: 'stage', op: 'notIn', value: ['lead'] },
		{ field: 'tags', op: 'contains', value: 'vip' },
		{ field: 'tags', op: 'in', value: ['vip', 'new'] },
		{ field: 'tags', op: 'notIn', value: ['old'] },
		{ field: 'amount', op: 'gt', value: 1000 },
		{ field: 'amount', op: 'lte', value: 2.5 },
		{ field: 'amount', op: 'between', value: [10, 20] },
		{ field: 'urgent', op: 'eq', value: true },
		{ field: 'urgent', op: 'eq', value: false },
		{ field: 'close_date', op: 'lt', value: { context: 'today' } },
		{ field: 'close_date', op: 'lastDays', value: 30 },
		{ field: 'close_date', op: 'nextDays', value: 7 },
		{ field: 'company', op: 'isEmpty' },
		{ field: 'company', op: 'isNotEmpty' },
		{
			and: [
				{ field: 'stage', op: 'eq', value: 'lost' },
				{ field: 'amount', op: 'gte', value: 5 },
			],
		},
		{
			or: [
				{ field: 'urgent', op: 'eq', value: true },
				{ field: 'title', op: 'isEmpty' },
			],
		},
	];

	it('reads back every row it writes, exactly', () => {
		for (const f of rows) expect(celToCondition(conditionToCel(f, fields), fields), JSON.stringify(f)).toEqual(f);
	});

	it('leaves CEL it did not write alone', () => {
		expect(celToCondition('stage == "lost" && amount > 5.0', fields)).toBeUndefined();
		expect(celToCondition('(size(title) > 3)', fields)).toBeUndefined();
		expect(celToCondition('(unknown == "x")', fields)).toBeUndefined();
	});

	it('writes CEL that holds when it should, and copes with empty values', () => {
		expect(holds({ field: 'stage', op: 'eq', value: 'lost' }, { stage: 'lost' })).toBe(true);
		expect(holds({ field: 'stage', op: 'in', value: ['won', 'lost'] }, { stage: 'lead' })).toBe(false);
		expect(holds({ field: 'amount', op: 'gt', value: 1000 }, { amount: 1500 })).toBe(true);
		expect(holds({ field: 'amount', op: 'gt', value: 1000 }, { amount: null })).toBe(false);
		expect(holds({ field: 'amount', op: 'between', value: [10, 20] }, { amount: 10 })).toBe(true);
		expect(holds({ field: 'title', op: 'contains', value: 'new' }, { title: 'Renewal' })).toBe(true);
		expect(holds({ field: 'title', op: 'contains', value: 'new' }, { title: null })).toBe(false);
		expect(holds({ field: 'tags', op: 'contains', value: 'vip' }, { tags: ['vip'] })).toBe(true);
		expect(holds({ field: 'tags', op: 'in', value: ['a', 'vip'] }, { tags: ['vip', 'b'] })).toBe(true);
		expect(holds({ field: 'tags', op: 'notIn', value: ['old'] }, { tags: null })).toBe(true);
		expect(holds({ field: 'urgent', op: 'eq', value: false }, { urgent: null })).toBe(true);
		expect(holds({ field: 'close_date', op: 'lastDays', value: 30 }, { close_date: '2026-06-01' })).toBe(true);
		expect(holds({ field: 'close_date', op: 'lastDays', value: 30 }, { close_date: '2026-04-01' })).toBe(false);
		expect(holds({ field: 'close_date', op: 'nextDays', value: 7 }, { close_date: '2026-06-20' })).toBe(true);
		expect(holds({ field: 'close_date', op: 'eq', value: { context: 'today' } }, { close_date: '2026-06-15' })).toBe(
			true,
		);
		expect(holds({ field: 'company', op: 'isEmpty' }, { company: null })).toBe(true);
	});

	it('describes conditions in plain words', () => {
		expect(
			describeCondition(
				{
					and: [
						{ field: 'stage', op: 'eq', value: 'lost' },
						{ field: 'amount', op: 'gt', value: 1000 },
					],
				},
				fields,
			),
		).toBe('Stage is Lost and Amount is more than 1,000');
		expect(describeCondition({ field: 'close_date', op: 'lastDays', value: 30 }, fields)).toBe(
			'Close date is in the last 30 days',
		);
		expect(describeCondition(undefined, fields)).toBe('Always');
	});

	it('offers only what CEL can express for rules', () => {
		expect(conditionOps(fields[6], 'cel')).toEqual(['isEmpty', 'isNotEmpty']);
		expect(conditionOps(fields[6], 'filter')).toContain('eq');
		expect(() => conditionToCel({ field: 'company', op: 'eq', value: 'rec_1' }, fields)).toThrow(/can't be used/);
	});
});
