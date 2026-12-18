/**
 * Calculated fields from templates (the maker never writes a formula): arithmetic on two values, days between two
 * dates, a value that depends on conditions, and text joined from fields. Each template writes a CEL formula and the
 * field's type; the template is kept on the field (`formulaTemplate`) so it can be edited again as a template.
 * Formulas written some other way (by AI, or by hand) are described from the field's description instead.
 *
 * A formula that hits an empty value fails, and a failed formula shows as empty, so "empty in, empty out" needs no
 * guards; adding and subtracting count an empty number as 0, which is what people expect of a total.
 */
import type { ConditionField } from './condition.ts';
import { conditionToCel, describeCondition } from './condition.ts';
import type { FieldType } from './fields.ts';
import type { Filter } from './filter.ts';

export type Operand = { field: string } | { number: number } | { today: true };

export type FormulaTemplate =
	| { kind: 'math'; a: Operand; op: '+' | '-' | '*' | '/'; b: Operand }
	| { kind: 'days'; from: Operand; to: Operand }
	| { kind: 'choose'; when: Filter; ifTrue: string | number; ifFalse: string | number }
	| { kind: 'join'; parts: ({ field: string } | { text: string })[] };

export const TEMPLATE_KINDS: { kind: FormulaTemplate['kind']; label: string; hint: string }[] = [
	{ kind: 'math', label: 'Add, subtract, multiply or divide', hint: 'e.g. Amount × Quantity' },
	{ kind: 'days', label: 'Days between two dates', hint: 'e.g. days until the close date' },
	{ kind: 'choose', label: 'A value that depends on conditions', hint: 'e.g. "Big" when Amount is more than 10,000' },
	{ kind: 'join', label: 'Combine text', hint: 'e.g. First name and Last name' },
];

const NUMERIC: FieldType[] = ['number', 'currency', 'percent'];
const DATES: FieldType[] = ['date', 'datetime'];
const OP_WORDS = { '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by' } as const;

/** Fields a template can use as a number, a date, or a piece of text. */
export function templateFields(fields: ConditionField[], use: 'number' | 'date' | 'text'): ConditionField[] {
	if (use === 'number') return fields.filter((f) => NUMERIC.includes(f.type));
	if (use === 'date') return fields.filter((f) => DATES.includes(f.type));
	return fields.filter((f) => ['text', 'email', 'phone', 'url', 'select', ...NUMERIC].includes(f.type));
}

function fieldOf(fields: ConditionField[], name: string): ConditionField {
	const f = fields.find((x) => x.name === name);
	if (!f || !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`There is no field '${name}'.`);
	return f;
}

const num = (n: number) => {
	if (!Number.isFinite(n)) throw new Error('Give a number.');
	return Number.isInteger(n) ? n.toFixed(1) : String(n);
};

function numberOperand(o: Operand, fields: ConditionField[], emptyIsZero: boolean): string {
	if ('number' in o) return num(o.number);
	if ('today' in o) throw new Error('Today is a date, not a number.');
	const f = fieldOf(fields, o.field);
	if (!NUMERIC.includes(f.type)) throw new Error(`${f.label} isn't a number.`);
	return emptyIsZero ? `(isEmpty(${f.name}) ? 0.0 : ${f.name})` : f.name;
}

function dateOperand(o: Operand, fields: ConditionField[]): string {
	if ('today' in o) return 'today()';
	if ('number' in o) throw new Error('Choose a date field or today.');
	const f = fieldOf(fields, o.field);
	if (!DATES.includes(f.type)) throw new Error(`${f.label} isn't a date.`);
	return f.name;
}

/** The CEL formula and the field type a template makes. Throws a plain sentence for an incomplete template. */
export function templateToFormula(t: FormulaTemplate, fields: ConditionField[]): { formula: string; type: FieldType } {
	switch (t.kind) {
		case 'math': {
			const zero = t.op === '+' || t.op === '-';
			const a = numberOperand(t.a, fields, zero);
			const b = numberOperand(t.b, fields, zero);
			const money = [t.a, t.b].some((o) => 'field' in o && fieldOf(fields, o.field).type === 'currency');
			return { formula: `${a} ${t.op} ${b}`, type: money && t.op !== '/' ? 'currency' : 'number' };
		}
		case 'days':
			return {
				formula: `double(daysBetween(${dateOperand(t.from, fields)}, ${dateOperand(t.to, fields)}))`,
				type: 'number',
			};
		case 'choose': {
			const numeric = typeof t.ifTrue === 'number' && typeof t.ifFalse === 'number';
			if (!numeric && (typeof t.ifTrue !== 'string' || typeof t.ifFalse !== 'string'))
				throw new Error('Give both values as words, or both as numbers.');
			const value = (v: string | number) => (numeric ? num(v as number) : JSON.stringify(v));
			return {
				formula: `(${conditionToCel(t.when, fields)}) ? ${value(t.ifTrue)} : ${value(t.ifFalse)}`,
				type: numeric ? 'number' : 'text',
			};
		}
		case 'join': {
			if (!t.parts.length) throw new Error('Add something to combine.');
			const parts = t.parts.map((p) => {
				if ('text' in p) return JSON.stringify(p.text);
				const f = fieldOf(fields, p.field);
				const text =
					f.type === 'text' || f.type === 'email' || f.type === 'phone' || f.type === 'url' || f.type === 'select';
				return `(isEmpty(${f.name}) ? "" : ${text ? f.name : `string(${f.name})`})`;
			});
			return { formula: parts.join(' + '), type: 'text' };
		}
	}
}

/** The template in plain words, for the field's panel and tooltips. */
export function describeTemplate(t: FormulaTemplate, fields: ConditionField[]): string {
	const name = (o: Operand) =>
		'today' in o
			? 'today'
			: 'number' in o
				? o.number.toLocaleString('en-US')
				: (fields.find((f) => f.name === o.field)?.label ?? o.field);
	switch (t.kind) {
		case 'math':
			return `${name(t.a)} ${OP_WORDS[t.op]} ${name(t.b)}`;
		case 'days':
			return `Days from ${name(t.from)} to ${name(t.to)}`;
		case 'choose':
			return `${JSON.stringify(t.ifTrue)} when ${describeCondition(t.when, fields)}, otherwise ${JSON.stringify(t.ifFalse)}`;
		case 'join':
			return t.parts
				.map((p) => ('text' in p ? JSON.stringify(p.text) : (fields.find((f) => f.name === p.field)?.label ?? p.field)))
				.join(' + ');
	}
}
