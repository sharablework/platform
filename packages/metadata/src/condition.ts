/**
 * Conditions as makers build them: rows of [field] [is / is not / is empty / …] [value], joined by "all" or "any".
 * One shape (the filter language, §5.4) drives list filters, "show when", "required when", rules and row access.
 * Where a definition needs CEL (`visibleWhen`, `requiredWhen`, validation rules), `conditionToCel` writes it and
 * `celToCondition` reads back what it wrote, so a maker never sees an expression. CEL written some other way (by AI,
 * or by hand) reads back as `undefined`: the UI then describes it instead of editing it.
 *
 * CEL targets support fewer operators than filters: dates compare with today (a date field is midnight in the
 * workspace's zone, so a fixed calendar date in CEL could be off by the zone's offset), linked records only check
 * whether they are empty, and the current user is not a CEL variable.
 */
import { assertNever } from './conformance.ts';
import type { FieldType, FilterOp, SelectOption } from './fields.ts';
import { defaultFilterOps } from './fields.ts';
import type { Condition, Filter } from './filter.ts';
import { isContextRef } from './filter.ts';

/** What a condition row needs to know about a field. */
export interface ConditionField {
	name: string;
	label: string;
	type: FieldType;
	options?: SelectOption[];
	reference?: { targets: string[]; cardinality: 'one' | 'many' };
}

export type ConditionTarget = 'filter' | 'cel';

const TEXTUAL: FieldType[] = ['text', 'longText', 'richText', 'email', 'phone', 'url', 'select', 'time'];
const NUMERIC: FieldType[] = ['number', 'currency', 'percent'];
const DATES: FieldType[] = ['date', 'datetime'];

/** The operators a row offers for a field, in the order shown. */
export function conditionOps(field: ConditionField, target: ConditionTarget): FilterOp[] {
	if (target === 'filter') return defaultFilterOps(field.type);
	if (field.type === 'reference' || field.type === 'json' || field.type === 'file') return ['isEmpty', 'isNotEmpty'];
	if (DATES.includes(field.type)) return ['lt', 'eq', 'gt', 'lastDays', 'nextDays', 'isEmpty', 'isNotEmpty'];
	if (field.type === 'boolean') return ['eq'];
	if (field.type === 'multiSelect') return ['contains', 'in', 'notIn', 'isEmpty', 'isNotEmpty'];
	if (field.type === 'select') return ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'];
	if (NUMERIC.includes(field.type)) return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'isEmpty', 'isNotEmpty'];
	return ['eq', 'neq', 'contains', 'startsWith', 'isEmpty', 'isNotEmpty'];
}

/** Operators in plain words, for a field of this type. */
export function opWords(op: FilterOp, type: FieldType): string {
	const date = DATES.includes(type);
	switch (op) {
		case 'eq':
			return type === 'boolean' ? 'is' : 'is';
		case 'neq':
			return 'is not';
		case 'contains':
			return type === 'multiSelect' ? 'includes' : 'contains';
		case 'startsWith':
			return 'starts with';
		case 'gt':
			return date ? 'is after' : 'is more than';
		case 'gte':
			return date ? 'is on or after' : 'is at least';
		case 'lt':
			return date ? 'is before' : 'is less than';
		case 'lte':
			return date ? 'is on or before' : 'is at most';
		case 'between':
			return 'is between';
		case 'in':
			return type === 'multiSelect' ? 'includes any of' : 'is any of';
		case 'notIn':
			return type === 'multiSelect' ? 'includes none of' : 'is none of';
		case 'isEmpty':
			return 'is empty';
		case 'isNotEmpty':
			return 'is not empty';
		case 'lastDays':
			return 'is in the last';
		case 'nextDays':
			return 'is in the next';
	}
}

/** Operators that take no value. */
export function opTakesValue(op: FilterOp): boolean {
	return op !== 'isEmpty' && op !== 'isNotEmpty';
}

/** The conditions at the top level, and whether they all or any must hold. Nested groups aren't edited as rows. */
export function conditionRows(filter: Filter | undefined): { join: 'and' | 'or'; rows: Condition[] } | undefined {
	if (!filter) return { join: 'and', rows: [] };
	if ('field' in filter) return { join: 'and', rows: [filter] };
	if ('and' in filter && filter.and.every((f) => 'field' in f)) return { join: 'and', rows: filter.and as Condition[] };
	if ('or' in filter && filter.or.every((f) => 'field' in f)) return { join: 'or', rows: filter.or as Condition[] };
	return undefined;
}

/** Rows back to a filter: undefined when there are none. */
export function rowsToFilter(join: 'and' | 'or', rows: Condition[]): Filter | undefined {
	if (!rows.length) return undefined;
	if (rows.length === 1) return rows[0];
	return join === 'and' ? { and: rows } : { or: rows };
}

// ---------------------------------------------------------------------------------------------
// Plain words
// ---------------------------------------------------------------------------------------------

function valueWords(field: ConditionField | undefined, v: unknown): string {
	if (isContextRef(v)) {
		switch (v.context) {
			case 'currentUser':
				return 'me';
			case 'currentUserGroups':
				return 'my teams';
			case 'today':
				return 'today';
			case 'now':
				return 'now';
			default:
				return assertNever(v.context, 'Unsupported ContextRef in valueWords');
		}
	}
	if (Array.isArray(v)) return v.map((x) => valueWords(field, x)).join(', ');
	if (typeof v === 'boolean') return v ? 'yes' : 'no';
	if (field?.options && typeof v === 'string') return field.options.find((o) => o.value === v)?.label ?? v;
	if (v && typeof v === 'object' && 'display' in v) return String((v as { display: unknown }).display);
	if (typeof v === 'number') return v.toLocaleString('en-US');
	return v === null || v === undefined ? '' : String(v);
}

/** "Stage is Lost and Amount is more than 1,000". */
export function describeCondition(filter: Filter | undefined, fields: ConditionField[]): string {
	if (!filter) return 'Always';
	const byName = new Map(fields.map((f) => [f.name, f]));
	const one = (f: Filter): string => {
		if ('and' in f) return f.and.map(group).join(' and ');
		if ('or' in f) return f.or.map(group).join(' or ');
		if ('not' in f) return `not (${one(f.not)})`;
		const field = byName.get(f.field);
		const label = field?.label ?? f.field;
		const words = opWords(f.op, field?.type ?? 'text');
		if (!opTakesValue(f.op)) return `${label} ${words}`;
		if (f.op === 'between' && Array.isArray(f.value))
			return `${label} is between ${valueWords(field, f.value[0])} and ${valueWords(field, f.value[1])}`;
		if (f.op === 'lastDays' || f.op === 'nextDays') return `${label} ${words} ${f.value} days`;
		return `${label} ${words} ${valueWords(field, f.value)}`;
	};
	const group = (f: Filter) => ('and' in f || 'or' in f ? `(${one(f)})` : one(f));
	return one(filter);
}

// ---------------------------------------------------------------------------------------------
// CEL
// ---------------------------------------------------------------------------------------------

const str = (v: unknown) => JSON.stringify(String(v));
/** Numbers always as doubles: CEL compares a double field with a double literal. */
const num = (v: unknown) => {
	const n = Number(v);
	if (!Number.isFinite(n)) throw new Error(`'${String(v)}' is not a number.`);
	return Number.isInteger(n) ? n.toFixed(1) : String(n);
};
const list = (v: unknown) => `[${(Array.isArray(v) ? v : [v]).map(str).join(', ')}]`;
const ident = (name: string) => {
	if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`'${name}' is not a field name.`);
	return name;
};

function clauseToCel(c: Condition, field: ConditionField): string {
	const f = ident(c.field);
	const v = c.value;
	if (c.op === 'isEmpty') return `isEmpty(${f})`;
	if (c.op === 'isNotEmpty') return `!isEmpty(${f})`;
	if (DATES.includes(field.type)) {
		if (c.op === 'lt') return `!isEmpty(${f}) && ${f} < today()`;
		if (c.op === 'gt') return `!isEmpty(${f}) && ${f} > today()`;
		if (c.op === 'eq') return `!isEmpty(${f}) && daysBetween(${f}, today()) == 0`;
		const days = Math.trunc(Number(v));
		if (!Number.isFinite(days) || days < 0) throw new Error('Give a number of days.');
		if (c.op === 'lastDays')
			return `!isEmpty(${f}) && daysBetween(${f}, today()) >= 0 && daysBetween(${f}, today()) <= ${days}`;
		if (c.op === 'nextDays')
			return `!isEmpty(${f}) && daysBetween(today(), ${f}) >= 0 && daysBetween(today(), ${f}) <= ${days}`;
	}
	if (field.type === 'boolean' && c.op === 'eq') return v === true ? `${f} == true` : `${f} != true`;
	if (field.type === 'multiSelect') {
		if (c.op === 'contains') return `!isEmpty(${f}) && ${str(v)} in ${f}`;
		if (c.op === 'in') return `!isEmpty(${f}) && ${f}.exists(x, x in ${list(v)})`;
		if (c.op === 'notIn') return `isEmpty(${f}) || !${f}.exists(x, x in ${list(v)})`;
	}
	if (NUMERIC.includes(field.type)) {
		const ops: Partial<Record<FilterOp, string>> = { eq: '==', neq: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' };
		if (ops[c.op]) return `!isEmpty(${f}) && ${f} ${ops[c.op]} ${num(v)}`;
		if (c.op === 'between' && Array.isArray(v)) return `!isEmpty(${f}) && ${f} >= ${num(v[0])} && ${f} <= ${num(v[1])}`;
	}
	if (TEXTUAL.includes(field.type)) {
		if (c.op === 'eq') return `${f} == ${str(v)}`;
		if (c.op === 'neq') return `${f} != ${str(v)}`;
		if (c.op === 'contains') return `!isEmpty(${f}) && ${f}.contains(${str(v)})`;
		if (c.op === 'startsWith') return `!isEmpty(${f}) && ${f}.startsWith(${str(v)})`;
		if (c.op === 'in') return `${f} in ${list(v)}`;
		if (c.op === 'notIn') return `!(${f} in ${list(v)})`;
	}
	throw new Error(`"${opWords(c.op, field.type)}" can't be used with ${field.label} here.`);
}

/**
 * Write a condition as CEL over one record. Throws a plain sentence for a row it can't express (the builder only
 * offers what it can). Each clause is parenthesised, so `celToCondition` can split them again.
 */
export function conditionToCel(filter: Filter, fields: ConditionField[]): string {
	const rows = conditionRows(filter);
	if (!rows) throw new Error('Only one level of conditions can be written as a rule.');
	const byName = new Map(fields.map((f) => [f.name, f]));
	const parts = rows.rows.map((c) => {
		const field = byName.get(c.field);
		if (!field) throw new Error(`There is no field '${c.field}'.`);
		return `(${clauseToCel(c, field)})`;
	});
	return parts.join(rows.join === 'and' ? ' && ' : ' || ');
}

/** Split a top-level "(a) && (b)" or "(a) || (b)"; undefined if it isn't one. */
function splitClauses(cel: string): { join: 'and' | 'or'; parts: string[] } | undefined {
	const parts: string[] = [];
	const joins = new Set<string>();
	let depth = 0;
	let start = -1;
	let inString = false;
	for (let i = 0; i < cel.length; i++) {
		const ch = cel[i];
		if (inString) {
			if (ch === '\\') i++;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === '(') {
			if (depth === 0) start = i + 1;
			depth++;
		} else if (ch === ')') {
			depth--;
			if (depth < 0) return undefined;
			if (depth === 0) parts.push(cel.slice(start, i));
		} else if (depth === 0) {
			if (cel.startsWith(' && ', i)) {
				joins.add('and');
				i += 3;
			} else if (cel.startsWith(' || ', i)) {
				joins.add('or');
				i += 3;
			} else if (ch !== ' ') return undefined;
		}
	}
	if (depth !== 0 || joins.size > 1 || !parts.length) return undefined;
	return { join: joins.has('or') ? 'or' : 'and', parts };
}

/** Read back a condition `conditionToCel` wrote. Anything else is undefined: describe it, don't edit it. */
export function celToCondition(cel: string | undefined, fields: ConditionField[]): Filter | undefined {
	if (!cel?.trim()) return undefined;
	const split = splitClauses(cel.trim());
	if (!split) return undefined;
	const rows: Condition[] = [];
	for (const part of split.parts) {
		const row = matchClause(part, fields);
		if (!row) return undefined;
		rows.push(row);
	}
	const filter = rowsToFilter(split.join, rows);
	// Only accept it if writing it again gives the same text: no lossy guesses.
	try {
		return filter && conditionToCel(filter, fields) === cel.trim() ? filter : undefined;
	} catch {
		return undefined;
	}
}

function parseLiteral(s: string): unknown {
	try {
		return JSON.parse(s);
	} catch {
		return undefined;
	}
}

function matchClause(part: string, fields: ConditionField[]): Condition | undefined {
	const STR = '("(?:[^"\\\\]|\\\\.)*")';
	const NUM = '(-?\\d+(?:\\.\\d+)?)';
	const LIST = '(\\[.*\\])';
	const ID = '([a-z][a-z0-9_]*)';
	const tries: [RegExp, (m: RegExpMatchArray) => Condition][] = [
		[new RegExp(`^isEmpty\\(${ID}\\)$`), (m) => ({ field: m[1], op: 'isEmpty' })],
		[new RegExp(`^!isEmpty\\(${ID}\\)$`), (m) => ({ field: m[1], op: 'isNotEmpty' })],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1 < today\\(\\)$`),
			(m) => ({ field: m[1], op: 'lt', value: { context: 'today' } }),
		],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1 > today\\(\\)$`),
			(m) => ({ field: m[1], op: 'gt', value: { context: 'today' } }),
		],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && daysBetween\\(\\1, today\\(\\)\\) == 0$`),
			(m) => ({ field: m[1], op: 'eq', value: { context: 'today' } }),
		],
		[
			new RegExp(
				`^!isEmpty\\(${ID}\\) && daysBetween\\(\\1, today\\(\\)\\) >= 0 && daysBetween\\(\\1, today\\(\\)\\) <= (\\d+)$`,
			),
			(m) => ({ field: m[1], op: 'lastDays', value: Number(m[2]) }),
		],
		[
			new RegExp(
				`^!isEmpty\\(${ID}\\) && daysBetween\\(today\\(\\), \\1\\) >= 0 && daysBetween\\(today\\(\\), \\1\\) <= (\\d+)$`,
			),
			(m) => ({ field: m[1], op: 'nextDays', value: Number(m[2]) }),
		],
		[new RegExp(`^${ID} == true$`), (m) => ({ field: m[1], op: 'eq', value: true })],
		[new RegExp(`^${ID} != true$`), (m) => ({ field: m[1], op: 'eq', value: false })],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && ${STR} in \\1$`),
			(m) => ({ field: m[1], op: 'contains', value: parseLiteral(m[2]) as string }),
		],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1\\.exists\\(x, x in ${LIST}\\)$`),
			(m) => ({ field: m[1], op: 'in', value: parseLiteral(m[2]) as string[] }),
		],
		[
			new RegExp(`^isEmpty\\(${ID}\\) \\|\\| !\\1\\.exists\\(x, x in ${LIST}\\)$`),
			(m) => ({ field: m[1], op: 'notIn', value: parseLiteral(m[2]) as string[] }),
		],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1 >= ${NUM} && \\1 <= ${NUM}$`),
			(m) => ({ field: m[1], op: 'between', value: [Number(m[2]), Number(m[3])] }),
		],
		...(
			[
				['==', 'eq'],
				['!=', 'neq'],
				['>=', 'gte'],
				['<=', 'lte'],
				['>', 'gt'],
				['<', 'lt'],
			] as const
		).map(
			([sym, op]) =>
				[
					new RegExp(`^!isEmpty\\(${ID}\\) && \\1 ${sym.replace(/[=!<>]/g, (x) => `\\${x}`)} ${NUM}$`),
					(m: RegExpMatchArray) => ({ field: m[1], op, value: Number(m[2]) }) as Condition,
				] as [RegExp, (m: RegExpMatchArray) => Condition],
		),
		[new RegExp(`^${ID} == ${STR}$`), (m) => ({ field: m[1], op: 'eq', value: parseLiteral(m[2]) as string })],
		[new RegExp(`^${ID} != ${STR}$`), (m) => ({ field: m[1], op: 'neq', value: parseLiteral(m[2]) as string })],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1\\.contains\\(${STR}\\)$`),
			(m) => ({ field: m[1], op: 'contains', value: parseLiteral(m[2]) as string }),
		],
		[
			new RegExp(`^!isEmpty\\(${ID}\\) && \\1\\.startsWith\\(${STR}\\)$`),
			(m) => ({ field: m[1], op: 'startsWith', value: parseLiteral(m[2]) as string }),
		],
		[new RegExp(`^${ID} in ${LIST}$`), (m) => ({ field: m[1], op: 'in', value: parseLiteral(m[2]) as string[] })],
		[
			new RegExp(`^!\\(${ID} in ${LIST}\\)$`),
			(m) => ({ field: m[1], op: 'notIn', value: parseLiteral(m[2]) as string[] }),
		],
	];
	for (const [re, make] of tries) {
		const m = part.match(re);
		if (!m) continue;
		const row = make(m);
		if (!fields.some((f) => f.name === row.field)) return undefined;
		return row;
	}
	return undefined;
}
