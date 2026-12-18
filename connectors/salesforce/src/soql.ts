/**
 * SOQL from the filter AST (§4.7), with every value escaped and every field checked against the object's describe.
 * Only fields the object has can be filtered, sorted or grouped; anything else is a bad request.
 */
import { ConnectorError, type Filter, type SortSpec } from '@sharablework/connector-sdk';

/** What SOQL needs to know about a field: its Salesforce type, for literals and functions. */
export type FieldTypes = Map<string, string>;

const DATE_TYPES = new Set(['date']);
const DATETIME_TYPES = new Set(['datetime']);
const NUMBER_TYPES = new Set(['int', 'double', 'currency', 'percent', 'long']);

/** A quoted SOQL string literal: backslashes and quotes escaped, nothing else interpreted. */
export function quote(s: string): string {
	return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

function likeEscape(s: string): string {
	return s.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function field(types: FieldTypes, name: string): string {
	if (!types.has(name))
		throw new ConnectorError('bad_request', `There is no field '${name}' to filter on.`, { fields: [name] });
	return name;
}

/** A literal for a field: numbers bare, booleans TRUE/FALSE, dates as YYYY-MM-DD, date-times as ISO, the rest quoted. */
export function literal(types: FieldTypes, name: string, v: unknown): string {
	if (v === null || v === undefined) return 'null';
	if (v && typeof v === 'object' && 'id' in v) v = (v as { id: unknown }).id;
	const t = types.get(name) ?? 'string';
	if (t === 'boolean') {
		if (typeof v !== 'boolean') throw new ConnectorError('bad_request', `'${name}' compares with yes or no.`);
		return v ? 'TRUE' : 'FALSE';
	}
	if (NUMBER_TYPES.has(t)) {
		const n = Number(v);
		if (!Number.isFinite(n)) throw new ConnectorError('bad_request', `'${name}' compares with a number.`);
		return String(n);
	}
	if (DATE_TYPES.has(t)) {
		const s = String(v);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ConnectorError('bad_request', `'${name}' compares with a date.`);
		return s;
	}
	if (DATETIME_TYPES.has(t)) {
		const d = new Date(String(v));
		if (Number.isNaN(d.getTime())) throw new ConnectorError('bad_request', `'${name}' compares with a date and time.`);
		return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
	}
	return quote(String(v));
}

export function where(filter: Filter | undefined, types: FieldTypes): string | undefined {
	if (!filter) return undefined;
	if ('and' in filter) {
		const parts = filter.and.map((f) => where(f, types)).filter(Boolean);
		return parts.length ? `(${parts.join(' AND ')})` : undefined;
	}
	if ('or' in filter) {
		const parts = filter.or.map((f) => where(f, types)).filter(Boolean);
		return parts.length ? `(${parts.join(' OR ')})` : undefined;
	}
	if ('not' in filter) {
		const inner = where(filter.not, types);
		return inner ? `(NOT ${inner})` : undefined;
	}
	const f = field(types, filter.field);
	const v = filter.value;
	const lit = (x: unknown) => literal(types, f, x);
	switch (filter.op) {
		case 'eq':
			return `${f} = ${lit(v)}`;
		case 'neq':
			return `${f} != ${lit(v)}`;
		case 'gt':
			return `${f} > ${lit(v)}`;
		case 'gte':
			return `${f} >= ${lit(v)}`;
		case 'lt':
			return `${f} < ${lit(v)}`;
		case 'lte':
			return `${f} <= ${lit(v)}`;
		case 'between': {
			const [lo, hi] = v as unknown[];
			return `(${f} >= ${lit(lo)} AND ${f} <= ${lit(hi)})`;
		}
		case 'in':
		case 'notIn': {
			const list = (Array.isArray(v) ? v : [v]).map(lit);
			if (!list.length) return filter.op === 'in' ? `Id = null` : undefined;
			return `${f} ${filter.op === 'in' ? 'IN' : 'NOT IN'} (${list.join(', ')})`;
		}
		case 'contains':
			return `${f} LIKE ${quote(`%${likeEscape(String(v))}%`)}`;
		case 'startsWith':
			return `${f} LIKE ${quote(`${likeEscape(String(v))}%`)}`;
		case 'isEmpty':
			return `${f} = null`;
		case 'isNotEmpty':
			return `${f} != null`;
		case 'lastDays':
		case 'nextDays': {
			const n = Math.trunc(Number(v));
			if (!Number.isFinite(n) || n < 0) throw new ConnectorError('bad_request', `'${f}' needs a number of days.`);
			return `${f} = ${filter.op === 'lastDays' ? 'LAST' : 'NEXT'}_N_DAYS:${n}`;
		}
	}
	throw new ConnectorError('bad_request', `Salesforce can't filter with '${(filter as { op: string }).op}'.`);
}

export function orderBy(sort: SortSpec[] | undefined, types: FieldTypes): string | undefined {
	if (!sort?.length) return undefined;
	return sort
		.map((s) => `${field(types, s.field)} ${s.direction === 'desc' ? 'DESC NULLS LAST' : 'ASC NULLS LAST'}`)
		.join(', ');
}

export function select(fields: string[], types: FieldTypes): string {
	const known = fields.filter((f) => types.has(f));
	return [...new Set(['Id', ...known])].join(', ');
}
