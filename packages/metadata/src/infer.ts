/**
 * Column type inference for pasted spreadsheet data and imports (spec §7.8, §13.2). New columns get a type inferred
 * from their values; the maker can change it from a short list.
 */
import type { FieldType } from './fields.ts';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/\S+$/i;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/;
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const CURRENCY = /^[-+]?[$€£¥]\s?[\d,]+(\.\d+)?$|^[-+]?[\d,]+(\.\d+)?\s?[$€£¥]$/;
const PERCENT = /^[-+]?\d+(\.\d+)?\s?%$/;
const NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const BOOL = /^(true|false|yes|no|y|n)$/i;

export interface Inferred {
	type: FieldType;
	options?: string[];
}

/** Infer a field type from sample string values. Empty cells are ignored. */
export function inferFieldType(samples: unknown[]): Inferred {
	const values = samples.map((v) => (v === null || v === undefined ? '' : String(v).trim())).filter((v) => v !== '');
	if (values.length === 0) return { type: 'text' };
	const all = (re: RegExp) => values.every((v) => re.test(v));
	if (all(BOOL) && values.some((v) => /^(true|false|yes|no)$/i.test(v))) return { type: 'boolean' };
	if (all(EMAIL)) return { type: 'email' };
	if (all(URL_RE)) return { type: 'url' };
	if (all(DATE) || all(SLASH_DATE)) return { type: 'date' };
	if (all(DATETIME)) return { type: 'datetime' };
	if (all(TIME)) return { type: 'time' };
	if (all(PERCENT)) return { type: 'percent' };
	if (all(CURRENCY)) return { type: 'currency' };
	if (all(NUMBER)) return { type: 'number' };
	if (all(PHONE) && values.some((v) => /\d{3}.*\d{3}/.test(v))) return { type: 'phone' };
	const distinct = [...new Set(values)];
	const longest = Math.max(...values.map((v) => v.length));
	if (
		values.length >= 4 &&
		distinct.length <= Math.max(2, Math.min(12, Math.floor(values.length / 2))) &&
		longest <= 40
	) {
		return { type: 'select', options: distinct };
	}
	if (longest > 120 || values.some((v) => v.includes('\n'))) return { type: 'longText' };
	return { type: 'text' };
}

/** Convert one raw cell to a typed value for `type`; returns undefined when it does not parse. */
export function coerceCell(raw: unknown, type: FieldType): unknown {
	if (raw === null || raw === undefined) return null;
	const s = String(raw).trim();
	if (s === '') return null;
	switch (type) {
		case 'number':
		case 'currency':
		case 'percent': {
			const n = Number(s.replace(/[$€£¥%,\s]/g, ''));
			return Number.isFinite(n) ? n : undefined;
		}
		case 'boolean':
			if (/^(true|yes|y|1)$/i.test(s)) return true;
			if (/^(false|no|n|0)$/i.test(s)) return false;
			return undefined;
		case 'date': {
			if (DATE.test(s)) return s;
			const m = SLASH_DATE.exec(s);
			if (m) {
				const year = m[3].length === 2 ? `20${m[3]}` : m[3];
				return `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
			}
			const d = new Date(s);
			return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
		}
		case 'datetime': {
			const d = new Date(s);
			return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
		}
		case 'multiSelect':
			return s
				.split(/[;,]/)
				.map((x) => x.trim())
				.filter(Boolean);
		case 'richText':
			return { format: 'markdown', value: s };
		default:
			return s;
	}
}
