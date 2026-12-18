import type { ResolvedField } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { coerce, parseTsv } from './paste.ts';

const field = (type: string, extra: Partial<ResolvedField> = {}) =>
	({ name: 'f', label: 'Field', type, constraints: {}, allowCustom: false, ...extra }) as unknown as ResolvedField;

describe('pasting from a spreadsheet', () => {
	it('splits rows and cells, with quoting', () => {
		expect(parseTsv('a\tb\nc\td\n')).toEqual([
			['a', 'b'],
			['c', 'd'],
		]);
		expect(parseTsv('"two\nlines"\t"say ""hi"""')).toEqual([['two\nlines', 'say "hi"']]);
		expect(parseTsv('one')).toEqual([['one']]);
	});

	it('reads numbers the way spreadsheets write them', () => {
		expect(coerce(field('currency'), '$1,250.50')).toEqual({ ok: true, value: 1250.5 });
		expect(coerce(field('number'), '(42)')).toEqual({ ok: true, value: -42 });
		expect(coerce(field('percent'), '12%')).toEqual({ ok: true, value: 12 });
		expect(coerce(field('number'), 'n/a').ok).toBe(false);
	});

	it('reads yes and no, dates, and choices by label', () => {
		expect(coerce(field('boolean'), 'Yes')).toEqual({ ok: true, value: true });
		expect(coerce(field('boolean'), 'x')).toEqual({ ok: true, value: true });
		expect(coerce(field('date'), '2027-01-05')).toEqual({ ok: true, value: '2027-01-05' });
		const status = field('select', {
			options: [{ value: 'in_progress', label: 'In progress' }],
		} as Partial<ResolvedField>);
		expect(coerce(status, 'in progress')).toEqual({ ok: true, value: 'in_progress' });
		expect(coerce(status, 'Nope')).toEqual({ ok: false, reason: "“Nope” isn't one of the choices" });
		const tags = field('multiSelect', {
			options: [
				{ value: 'a', label: 'Alpha' },
				{ value: 'b', label: 'Beta' },
			],
		} as Partial<ResolvedField>);
		expect(coerce(tags, 'alpha, beta')).toEqual({ ok: true, value: ['a', 'b'] });
	});

	it('clears a cell with an empty paste', () => {
		expect(coerce(field('text'), '  ')).toEqual({ ok: true, value: null });
	});
});
