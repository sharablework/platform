/** The one filter language (spec §5.4). */
import { z } from 'zod';
import { type FieldDef, type FilterOp, FilterOp as FilterOpSchema, isNumeric, MEMBER_TARGET, Value } from './fields.ts';
import type { PathError } from './problem.ts';

export const CONTEXT_REFS = ['currentUser', 'currentUserGroups', 'today', 'now'] as const;
export type ContextRefKind = (typeof CONTEXT_REFS)[number];
export const ContextRef = z.object({ context: z.enum(CONTEXT_REFS) });
export type ContextRef = z.infer<typeof ContextRef>;
export const ParamRef = z.object({ param: z.string().min(1) });
export type ParamRef = z.infer<typeof ParamRef>;

export type FilterValue = Value | Value[] | ContextRef | ParamRef;
export type Condition = { field: string; op: FilterOp; value?: FilterValue };
export type Filter = { and: Filter[] } | { or: Filter[] } | { not: Filter } | Condition;

const FilterValueSchema = z.union([ContextRef, ParamRef, Value, z.array(Value)]);

export const Filter: z.ZodType<Filter> = z.lazy(() =>
	z.union([
		z.object({ and: z.array(Filter) }).strict(),
		z.object({ or: z.array(Filter) }).strict(),
		z.object({ not: Filter }).strict(),
		z.object({ field: z.string().min(1), op: FilterOpSchema, value: FilterValueSchema.optional() }).strict(),
	]),
);

export function isCondition(f: Filter): f is Condition {
	return 'field' in f;
}
export function isContextRef(v: unknown): v is ContextRef {
	return typeof v === 'object' && v !== null && 'context' in v;
}
export function isParamRef(v: unknown): v is ParamRef {
	return typeof v === 'object' && v !== null && 'param' in v;
}

/** Visit every condition. */
export function walkConditions(filter: Filter, visit: (c: Condition) => void): void {
	if ('and' in filter) for (const f of filter.and) walkConditions(f, visit);
	else if ('or' in filter) for (const f of filter.or) walkConditions(f, visit);
	else if ('not' in filter) walkConditions(filter.not, visit);
	else visit(filter);
}

/** Return a copy with every condition's field rewritten. */
export function mapFilterFields(filter: Filter, map: (field: string) => string): Filter {
	if ('and' in filter) return { and: filter.and.map((f) => mapFilterFields(f, map)) };
	if ('or' in filter) return { or: filter.or.map((f) => mapFilterFields(f, map)) };
	if ('not' in filter) return { not: mapFilterFields(filter.not, map) };
	return { ...filter, field: map(filter.field) };
}

/** Combine filters with AND, dropping undefined ones. */
export function andFilters(...filters: (Filter | undefined)[]): Filter | undefined {
	const present = filters.filter((f): f is Filter => f !== undefined);
	if (present.length === 0) return undefined;
	if (present.length === 1) return present[0];
	return { and: present };
}

const NO_VALUE_OPS: FilterOp[] = ['isEmpty', 'isNotEmpty'];
const LIST_OPS: FilterOp[] = ['in', 'notIn'];

export interface ValidateFilterOptions {
	/** Path prefix for error locations, e.g. 'scope'. */
	path?: string;
	/** Field names resolvable in the filter; defaults to the table's fields by name. */
	byName?: boolean;
	/** Live tables must push every condition down: unsupported operators are errors (§5.3). */
	live?: boolean;
	/** Page parameters allowed in `{ param }` values. */
	params?: string[];
}

/**
 * `validateFilter(filter, fields)` (§5.4): every field exists, supports the operator, and the value fits.
 * Runs in the Studio, the API, the build and before push-down.
 */
export function validateFilter(filter: unknown, fields: FieldDef[], opts: ValidateFilterOptions = {}): PathError[] {
	const base = opts.path ?? 'filter';
	const parsed = Filter.safeParse(filter);
	if (!parsed.success) {
		return parsed.error.issues.map((i) => ({
			path: [base, ...i.path].join('.'),
			code: 'invalid_filter',
			message: i.message,
		}));
	}
	const errors: PathError[] = [];
	const lookup = new Map(fields.map((f) => [opts.byName === false ? f.id : f.name, f]));
	const visit = (f: Filter, path: string) => {
		if ('and' in f) {
			for (const [i, x] of f.and.entries()) visit(x, `${path}.and.${i}`);
		} else if ('or' in f) {
			for (const [i, x] of f.or.entries()) visit(x, `${path}.or.${i}`);
		} else if ('not' in f) visit(f.not, `${path}.not`);
		else {
			const field = lookup.get(f.field);
			if (!field) {
				errors.push({ path: `${path}.field`, code: 'unknown_field', message: `Unknown field '${f.field}'.` });
				return;
			}
			const supported = field.capabilities.filter.includes(f.op);
			if (!supported) {
				errors.push({
					path: `${path}.op`,
					code: opts.live ? 'not_pushable' : 'unsupported_operator',
					message: opts.live
						? `'${field.name}' cannot be filtered with '${f.op}' on this live table. Switch the table to synced, or rewrite the filter.`
						: `'${field.name}' does not support the '${f.op}' operator.`,
				});
			}
			errors.push(...validateConditionValue(f, field, path, opts.params));
		}
	};
	visit(parsed.data, base);
	return errors;
}

function validateConditionValue(c: Condition, field: FieldDef, path: string, params?: string[]): PathError[] {
	const at = `${path}.value`;
	const err = (message: string): PathError[] => [{ path: at, code: 'invalid_value', message }];
	if (NO_VALUE_OPS.includes(c.op)) return c.value === undefined ? [] : err(`'${c.op}' takes no value.`);
	if (c.value === undefined) return err(`'${c.op}' needs a value.`);
	if (isParamRef(c.value)) {
		if (params && !params.includes(c.value.param)) return err(`Unknown page parameter '${c.value.param}'.`);
		return [];
	}
	if (isContextRef(c.value)) {
		if (c.value.context === 'currentUser') {
			const ok = field.type === 'reference' && field.reference?.targets.includes(MEMBER_TARGET);
			return ok ? [] : err(`'currentUser' only compares with a member reference field.`);
		}
		if (c.value.context === 'currentUserGroups') {
			const ok = ['text', 'select', 'multiSelect'].includes(field.type) && ['in', 'notIn'].includes(c.op);
			return ok ? [] : err(`'currentUserGroups' compares with text or choice fields using 'in' or 'notIn'.`);
		}
		return ['date', 'datetime'].includes(field.type) ? [] : err(`'${c.value.context}' only compares with dates.`);
	}
	if (c.op === 'lastDays' || c.op === 'nextDays') {
		return typeof c.value === 'number' && c.value >= 0 ? [] : err('Give a number of days.');
	}
	if (LIST_OPS.includes(c.op) || c.op === 'between') {
		if (!Array.isArray(c.value)) return err(`'${c.op}' needs a list of values.`);
		if (c.op === 'between' && c.value.length !== 2) return err(`'between' needs exactly two values.`);
		return [];
	}
	if (isNumeric(field.type) && typeof c.value !== 'number') return err(`'${field.name}' compares with a number.`);
	if (field.type === 'boolean' && typeof c.value !== 'boolean')
		return err(`'${field.name}' compares with true or false.`);
	return [];
}

// ---------------------------------------------------------------------------------------------
// In-memory evaluation. Used to re-apply filters on connector results (§5.3), for scope checks on
// writes (§6), and by the in-memory test host. Postgres evaluation lives in core/records.
// ---------------------------------------------------------------------------------------------

export interface FilterContext {
	currentUser?: string;
	/** Group/team names the current user belongs to (Phase 12a). */
	currentUserGroups?: string[];
	params?: Record<string, unknown>;
	now?: Date;
	/** YYYY-MM-DD of today in the workspace time zone. */
	today?: string;
}

/** `values` are keyed the same way the filter's fields are (names or ids). */
export function matchesFilter(
	values: Record<string, unknown>,
	filter: Filter | undefined,
	ctx: FilterContext = {},
): boolean {
	if (!filter) return true;
	if ('and' in filter) return filter.and.every((f) => matchesFilter(values, f, ctx));
	if ('or' in filter) return filter.or.some((f) => matchesFilter(values, f, ctx));
	if ('not' in filter) return !matchesFilter(values, filter.not, ctx);
	return matchesCondition(values[filter.field], filter, ctx);
}

export function resolveFilterValue(v: FilterValue | undefined, ctx: FilterContext): unknown {
	if (isParamRef(v)) return ctx.params?.[v.param];
	if (isContextRef(v)) {
		const now = ctx.now ?? new Date();
		if (v.context === 'currentUser') return ctx.currentUser;
		if (v.context === 'currentUserGroups') return ctx.currentUserGroups ?? [];
		if (v.context === 'now') return now.toISOString();
		return ctx.today ?? now.toISOString().slice(0, 10);
	}
	return v;
}

function scalar(v: unknown): unknown {
	if (v && typeof v === 'object' && !Array.isArray(v) && 'id' in v) return (v as { id: unknown }).id;
	if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) return (v as { value: unknown }).value;
	return v;
}

function isEmptyVal(v: unknown): boolean {
	return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
}

function cmp(a: unknown, b: unknown): number {
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	return String(a).localeCompare(String(b));
}

function matchesCondition(raw: unknown, c: Condition, ctx: FilterContext): boolean {
	if (c.op === 'isEmpty') return isEmptyVal(raw);
	if (c.op === 'isNotEmpty') return !isEmptyVal(raw);
	const target = resolveFilterValue(c.value, ctx);
	if (target === undefined && isParamRef(c.value)) return true; // unbound parameter: no constraint
	if (isEmptyVal(raw)) return c.op === 'neq' || c.op === 'notIn';
	const many = Array.isArray(raw) ? raw.map(scalar) : null;
	const v = scalar(raw);
	const t = Array.isArray(target) ? target.map(scalar) : scalar(target);
	switch (c.op) {
		case 'eq':
			return many ? many.includes(t) : v === t;
		case 'neq':
			return many ? !many.includes(t) : v !== t;
		case 'contains':
			if (many) return Array.isArray(t) ? t.every((x) => many.includes(x)) : many.includes(t);
			return String(v).toLowerCase().includes(String(t).toLowerCase());
		case 'startsWith':
			return String(v).toLowerCase().startsWith(String(t).toLowerCase());
		case 'gt':
			return cmp(v, t) > 0;
		case 'gte':
			return cmp(v, t) >= 0;
		case 'lt':
			return cmp(v, t) < 0;
		case 'lte':
			return cmp(v, t) <= 0;
		case 'between': {
			const [lo, hi] = t as unknown[];
			return cmp(v, lo) >= 0 && cmp(v, hi) <= 0;
		}
		case 'in':
			return many ? many.some((x) => (t as unknown[]).includes(x)) : (t as unknown[]).includes(v);
		case 'notIn':
			return many ? !many.some((x) => (t as unknown[]).includes(x)) : !(t as unknown[]).includes(v);
		case 'lastDays':
		case 'nextDays': {
			const now = ctx.now ?? new Date();
			const days = Number(t) * 86_400_000;
			const at = Date.parse(String(v).length === 10 ? `${v}T00:00:00Z` : String(v));
			return c.op === 'lastDays'
				? at <= now.getTime() && at >= now.getTime() - days
				: at >= now.getTime() - 86_400_000 && at <= now.getTime() + days;
		}
	}
	return false;
}

/**
 * Equality values a scope stamps on create (§6 "Scope works both ways"): top-level AND-ed `eq` conditions
 * with literal values.
 */
export function scopeStamp(scope: Filter | undefined): Record<string, unknown> {
	if (!scope) return {};
	const conds: Filter[] = 'and' in scope ? scope.and : [scope];
	const out: Record<string, unknown> = {};
	for (const c of conds) {
		if (isCondition(c) && c.op === 'eq' && c.value !== undefined && !isContextRef(c.value) && !isParamRef(c.value)) {
			out[c.field] = c.value;
		}
	}
	return out;
}
