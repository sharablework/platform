import { describe, expect, it } from 'vitest';
import { analyze, check, evaluate, evaluateIn, renameIdentifiers } from './cel.ts';
import { checkTemplate } from './liquid.ts';

const schema = {
	amount: 'double',
	discount: 'double',
	status: 'string',
	resolution: 'string',
	close: 'timestamp',
} as const;

describe('check', () => {
	it('accepts null comparisons on typed fields', () => {
		expect(check("status != 'Closed' || (resolution != null && size(resolution) > 0)", schema).valid).toBe(true);
	});
	it('rejects type mismatches with a message', () => {
		const r = check('amount + status', schema);
		expect(r.valid).toBe(false);
		expect(r.error?.message).toMatch(/overload/);
	});
	it('takes fields named like CEL types (Salesforce Case.Type), in checks and when evaluated', () => {
		const r = check("type == 'Support' && size(string) > 0", { type: 'string', string: 'string' }, 'bool');
		expect(r).toMatchObject({ valid: true, identifiers: ['type', 'string'] });
		expect(evaluate("type == 'Support' && string == 'x'", { type: 'Support', string: 'x' })).toEqual({
			ok: true,
			value: true,
		});
		// CEL's own type() still works next to a field called type.
		expect(evaluate("type(type) == string && type == 'Billing'", { type: 'Billing' }).ok).toBe(true);
	});
	it('rejects unknown fields', () => {
		expect(check('amout > 1.0', schema).valid).toBe(false);
	});
	it('checks the expected type', () => {
		expect(check('amount * 2', schema, 'bool').valid).toBe(false);
		expect(check('amount * 2', schema, 'double').valid).toBe(true);
	});
	it('marks today() and now() as volatile', () => {
		expect(check('daysBetween(today(), close)', schema).volatile).toBe(true);
		expect(check('amount * 2', schema).volatile).toBe(false);
	});
	it('reports syntax errors without throwing', () => {
		expect(check('amount +', schema).valid).toBe(false);
	});
});

describe('analyze and rename', () => {
	it('lists free identifiers, not comprehension variables', () => {
		expect(analyze('tags.exists(t, t == status)').identifiers.map((i) => i.name)).toEqual(['tags', 'status']);
	});
	it('renames identifiers in place', () => {
		expect(renameIdentifiers("status == 'x' && status_note != null", { status: 'stage' })).toBe(
			"stage == 'x' && status_note != null",
		);
	});
});

describe('evaluateIn: §5.5 error rules', () => {
	it('validation errors count as invalid', () => {
		expect(evaluateIn('validation', 'size(x) > 0', { x: null })).toBe(false);
	});
	it('visibility errors count as false', () => {
		expect(evaluateIn('visibility', 'size(x) > 0', { x: null })).toBe(false);
	});
	it('formula errors yield null', () => {
		expect(evaluateIn('formula', 'x * 2.0', { x: null })).toBe(null);
	});
	it('policy errors count as true (the safe side)', () => {
		expect(evaluateIn('policy', 'size(x) > 0', { x: null })).toBe(true);
	});
});

describe('templates', () => {
	it('lists variables', () => {
		expect(checkTemplate('{{ case_number }} · {{ subject | upcase }}').variables).toEqual(['case_number', 'subject']);
	});
});

describe('isEmpty', () => {
	it('treats a date as a value, not an empty container', () => {
		const vars = { due: new Date('2026-06-01T00:00:00Z'), none: null };
		expect(evaluate('isEmpty(due)', vars)).toEqual({ ok: true, value: false });
		expect(evaluate('isEmpty(none)', vars)).toEqual({ ok: true, value: true });
	});
});
