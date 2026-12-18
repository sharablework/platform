import { check, evaluateIn } from '@sharablework/expressions';
import { describe, expect, it } from 'vitest';
import { celSchemaFor, celTypeFor, celVars } from './cel-values.ts';
import type { ConditionField } from './condition.ts';
import type { FieldDef } from './fields.ts';
import { describeTemplate, type FormulaTemplate, templateToFormula } from './formula-template.ts';

const fields: ConditionField[] = [
	{ name: 'first', label: 'First name', type: 'text' },
	{ name: 'last', label: 'Last name', type: 'text' },
	{ name: 'amount', label: 'Amount', type: 'currency' },
	{ name: 'qty', label: 'Quantity', type: 'number' },
	{ name: 'close', label: 'Close date', type: 'date' },
	{ name: 'stage', label: 'Stage', type: 'select', options: [{ value: 'won', label: 'Won' }] },
];
const defs = fields as unknown as FieldDef[];

function run(t: FormulaTemplate, values: Record<string, unknown>): unknown {
	const { formula, type } = templateToFormula(t, fields);
	const checked = check(formula, celSchemaFor(defs), celTypeFor({ type }));
	expect(checked.valid, `${formula}: ${checked.error?.message}`).toBe(true);
	return evaluateIn('formula', formula, celVars(defs, values, 'UTC'), {
		timeZone: 'UTC',
		now: new Date('2026-06-15T12:00:00Z'),
	});
}

describe('formula templates', () => {
	it('does arithmetic, as money when money is involved, and counts empty as 0 in totals', () => {
		const t: FormulaTemplate = { kind: 'math', a: { field: 'amount' }, op: '*', b: { field: 'qty' } };
		expect(templateToFormula(t, fields).type).toBe('currency');
		expect(run(t, { amount: 10, qty: 3 })).toBe(30);
		expect(run(t, { amount: 10, qty: null })).toBeNull();
		expect(run({ kind: 'math', a: { field: 'qty' }, op: '+', b: { number: 5 } }, { qty: null })).toBe(5);
		expect(run({ kind: 'math', a: { field: 'amount' }, op: '/', b: { field: 'qty' } }, { amount: 9, qty: 0 })).toBe(
			Number.POSITIVE_INFINITY,
		);
	});

	it('counts days between dates', () => {
		expect(run({ kind: 'days', from: { today: true }, to: { field: 'close' } }, { close: '2026-06-25' })).toBe(10);
		expect(run({ kind: 'days', from: { today: true }, to: { field: 'close' } }, { close: null })).toBeNull();
	});

	it('chooses a value by conditions', () => {
		const t: FormulaTemplate = {
			kind: 'choose',
			when: { field: 'amount', op: 'gt', value: 1000 },
			ifTrue: 'Big',
			ifFalse: 'Small',
		};
		expect(run(t, { amount: 5000 })).toBe('Big');
		expect(run(t, { amount: 50 })).toBe('Small');
		expect(describeTemplate(t, fields)).toBe('"Big" when Amount is more than 1,000, otherwise "Small"');
	});

	it('joins text, leaving out what is empty', () => {
		const t: FormulaTemplate = { kind: 'join', parts: [{ field: 'first' }, { text: ' ' }, { field: 'last' }] };
		expect(run(t, { first: 'Ada', last: 'Park' })).toBe('Ada Park');
		expect(run(t, { first: 'Ada', last: null })).toBe('Ada ');
		expect(run({ kind: 'join', parts: [{ field: 'qty' }, { text: ' items' }] }, { qty: 3 })).toBe('3 items');
	});

	it('says what is wrong with an incomplete template', () => {
		expect(() => templateToFormula({ kind: 'math', a: { field: 'first' }, op: '+', b: { number: 1 } }, fields)).toThrow(
			"First name isn't a number.",
		);
		expect(() => templateToFormula({ kind: 'join', parts: [] }, fields)).toThrow('Add something to combine.');
	});
});
