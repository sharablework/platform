/**
 * Pasting a block copied from a spreadsheet into the grid (§7.9.2): tab-separated text becomes values of each
 * column's type. Pure, so it is tested.
 */
import type { ResolvedField } from '@sharablework/metadata';
import { parseDate } from '@sharablework/ui';

/** Tab-separated text as rows of cells, with spreadsheet quoting ("a ""b""", cells with line breaks). */
export function parseTsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	const t = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
	for (let i = 0; i < t.length; i++) {
		const ch = t[i];
		if (quoted) {
			if (ch === '"' && t[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"' && cell === '') quoted = true;
		else if (ch === '\t') {
			row.push(cell);
			cell = '';
		} else if (ch === '\n') {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = '';
		} else cell += ch;
	}
	row.push(cell);
	rows.push(row);
	return rows;
}

export type Coerced = { ok: true; value: unknown } | { ok: false; reason: string };

const TRUE = new Set(['yes', 'y', 'true', '1', 'x', '✓', 'checked']);
const FALSE = new Set(['no', 'n', 'false', '0', '', 'unchecked']);

/** One pasted cell as a value of the column's type, or why it can't be. */
export function coerce(field: ResolvedField, raw: string): Coerced {
	const s = raw.trim();
	if (s === '') return { ok: true, value: null };
	switch (field.type) {
		case 'text':
		case 'longText':
		case 'email':
		case 'phone':
		case 'url':
		case 'time':
			return { ok: true, value: s };
		case 'number':
		case 'currency':
		case 'percent': {
			const negative = /^\(.*\)$/.test(s) || s.startsWith('-');
			const n = Number(s.replace(/[^\d.]/g, ''));
			if (!Number.isFinite(n) || !/\d/.test(s)) return { ok: false, reason: `“${s}” isn't a number` };
			return { ok: true, value: negative ? -n : n };
		}
		case 'boolean': {
			const v = s.toLowerCase();
			if (TRUE.has(v)) return { ok: true, value: true };
			if (FALSE.has(v)) return { ok: true, value: false };
			return { ok: false, reason: `“${s}” isn't yes or no` };
		}
		case 'date':
		case 'datetime': {
			const d = parseDate(s);
			if (!d) return { ok: false, reason: `“${s}” isn't a date` };
			if (field.type === 'date') return { ok: true, value: d.date };
			const [y, m, day] = d.date.split('-').map(Number);
			const [h, mi] = (d.time ?? '00:00').split(':').map(Number);
			return { ok: true, value: new Date(y, m - 1, day, h, mi).toISOString() };
		}
		case 'select': {
			const o = field.options?.find((x) => x.label.toLowerCase() === s.toLowerCase() || x.value === s);
			if (o) return { ok: true, value: o.value };
			return field.allowCustom ? { ok: true, value: s } : { ok: false, reason: `“${s}” isn't one of the choices` };
		}
		case 'multiSelect': {
			const parts = s.split(/\s*[,;]\s*/).filter(Boolean);
			const values: string[] = [];
			for (const p of parts) {
				const o = field.options?.find((x) => x.label.toLowerCase() === p.toLowerCase() || x.value === p);
				if (o) values.push(o.value);
				else if (field.allowCustom) values.push(p);
				else return { ok: false, reason: `“${p}” isn't one of the choices` };
			}
			return { ok: true, value: values };
		}
		default:
			return { ok: false, reason: `${field.label} can't be pasted into` };
	}
}
