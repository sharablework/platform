/**
 * Compile the filter AST (§5.4) to SQL over `records.values` (jsonb keyed by field id), and sort expressions.
 * Values are always bound as parameters, never interpolated.
 */
import {
	type Condition,
	type FieldDef,
	type Filter,
	type FilterContext,
	isNumeric,
	isParamRef,
	ProblemError,
	resolveFilterValue,
} from '@sharablework/metadata';
import { type RawBuilder, sql } from 'kysely';

type Sql = RawBuilder<unknown>;

const TRUE = sql`true`;

function valuesCol(alias?: string): Sql {
	return alias ? sql`${sql.ref(alias)}.values` : sql`values`;
}

function scalarExpr(f: FieldDef, alias?: string): Sql {
	const key = sql.lit(f.id);
	const col = valuesCol(alias);
	if (f.type === 'reference' && f.reference?.cardinality !== 'many') return sql`(${col} -> ${key} ->> 'id')`;
	if (isNumeric(f.type)) return sql`((${col} ->> ${key})::numeric)`;
	if (f.type === 'boolean') return sql`((${col} ->> ${key})::boolean)`;
	if (f.type === 'datetime') return sql`((${col} ->> ${key})::timestamptz)`;
	if (f.type === 'richText') return sql`(${col} -> ${key} ->> 'value')`;
	return sql`(${col} ->> ${key})`;
}

function jsonExpr(f: FieldDef, alias?: string): Sql {
	return sql`(${valuesCol(alias)} -> ${sql.lit(f.id)})`;
}

function isArrayField(f: FieldDef): boolean {
	return f.type === 'multiSelect' || (f.type === 'reference' && f.reference?.cardinality === 'many');
}

function idOf(v: unknown): unknown {
	return v && typeof v === 'object' && 'id' in v ? (v as { id: unknown }).id : v;
}

function bind(f: FieldDef, v: unknown): Sql {
	const x = idOf(v);
	if (isNumeric(f.type)) return sql`${Number(x)}::numeric`;
	if (f.type === 'boolean') return sql`${Boolean(x)}::boolean`;
	if (f.type === 'datetime') return sql`${String(x)}::timestamptz`;
	return sql`${String(x)}::text`;
}

/** The JSON array element for containment checks on multiSelect / many-reference fields. */
function arrayElement(f: FieldDef, v: unknown): string {
	return f.type === 'multiSelect' ? JSON.stringify([String(v)]) : JSON.stringify([{ id: String(idOf(v)) }]);
}

function escapeLike(s: string): string {
	return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function emptyCheck(f: FieldDef, alias?: string): Sql {
	if (isArrayField(f))
		return sql`(${jsonExpr(f, alias)} is null or ${jsonExpr(f, alias)} = 'null'::jsonb or ${jsonExpr(f, alias)} = '[]'::jsonb)`;
	return sql`(${jsonExpr(f, alias)} is null or ${jsonExpr(f, alias)} = 'null'::jsonb or (${valuesCol(alias)} ->> ${sql.lit(f.id)}) = '')`;
}

export interface CompileContext extends FilterContext {
	/** Field lookup for the filter's field references (names in authored filters). */
	field(ref: string): FieldDef | undefined;
	/** Optional SQL table alias (e.g. `r`) when compiling filters inside joined queries. */
	tableAlias?: string;
}

export function compileFilter(filter: Filter | undefined, ctx: CompileContext): Sql {
	if (!filter) return TRUE;
	if ('and' in filter)
		return filter.and.length
			? sql`(${sql.join(
					filter.and.map((f) => compileFilter(f, ctx)),
					sql` and `,
				)})`
			: TRUE;
	if ('or' in filter)
		return filter.or.length
			? sql`(${sql.join(
					filter.or.map((f) => compileFilter(f, ctx)),
					sql` or `,
				)})`
			: sql`false`;
	if ('not' in filter) return sql`(not coalesce(${compileFilter(filter.not, ctx)}, false))`;
	return compileCondition(filter, ctx);
}

function compileCondition(c: Condition, ctx: CompileContext): Sql {
	const f = ctx.field(c.field);
	if (!f)
		throw new ProblemError('validation', `Unknown field '${c.field}' in the filter.`, [
			{ path: 'filter', code: 'unknown_field', message: `Unknown field '${c.field}'.` },
		]);
	const alias = ctx.tableAlias;
	if (c.op === 'isEmpty') return emptyCheck(f, alias);
	if (c.op === 'isNotEmpty') return sql`(not ${emptyCheck(f, alias)})`;
	if (isParamRef(c.value) && ctx.params?.[c.value.param] === undefined) return TRUE; // unbound parameter: no constraint
	const v = resolveFilterValue(c.value, ctx);
	if (v === undefined || v === null) {
		throw new ProblemError('validation', `'${c.op}' on '${f.name}' needs a value.`);
	}
	const x = scalarExpr(f, alias);
	if (isArrayField(f)) {
		const j = jsonExpr(f, alias);
		const list = (Array.isArray(v) ? v : [v]) as unknown[];
		if (!list.length) return c.op === 'neq' || c.op === 'notIn' ? TRUE : sql`false`;
		const anyOf = sql`(${sql.join(
			list.map((e) => sql`coalesce(${j} @> ${arrayElement(f, e)}::jsonb, false)`),
			sql` or `,
		)})`;
		switch (c.op) {
			case 'eq':
			case 'in':
				return anyOf;
			case 'contains':
				return sql`coalesce(${j} @> ${JSON.stringify(list.map((e) => (f.type === 'multiSelect' ? String(e) : { id: String(idOf(e)) })))}::jsonb, false)`;
			case 'neq':
			case 'notIn':
				return sql`(not ${anyOf})`;
			default:
				throw new ProblemError('validation', `'${f.name}' does not support '${c.op}'.`);
		}
	}
	switch (c.op) {
		case 'eq':
			return sql`(${x} = ${bind(f, v)})`;
		case 'neq':
			return sql`(${x} is distinct from ${bind(f, v)})`;
		case 'gt':
			return sql`(${x} > ${bind(f, v)})`;
		case 'gte':
			return sql`(${x} >= ${bind(f, v)})`;
		case 'lt':
			return sql`(${x} < ${bind(f, v)})`;
		case 'lte':
			return sql`(${x} <= ${bind(f, v)})`;
		case 'between': {
			const [lo, hi] = v as unknown[];
			return sql`(${x} between ${bind(f, lo)} and ${bind(f, hi)})`;
		}
		case 'in': {
			const arr = v as unknown[];
			if (!arr.length) return sql`false`;
			return sql`(${x} in (${sql.join(arr.map((e) => bind(f, e)))}))`;
		}
		case 'notIn': {
			const arr = v as unknown[];
			if (!arr.length) return TRUE;
			return sql`(${x} is null or ${x} not in (${sql.join(arr.map((e) => bind(f, e)))}))`;
		}
		case 'contains':
			return sql`(${x}::text ilike ${`%${escapeLike(String(v))}%`})`;
		case 'startsWith':
			return sql`(${x}::text ilike ${`${escapeLike(String(v))}%`})`;
		case 'lastDays':
		case 'nextDays': {
			const days = Number(v);
			const now = (ctx.now ?? new Date()).toISOString();
			const today = ctx.today ?? now.slice(0, 10);
			if (f.type === 'date') {
				const col = valuesCol(ctx.tableAlias);
				return c.op === 'lastDays'
					? sql`((${col} ->> ${sql.lit(f.id)})::date between (${today}::date - ${days}::int) and ${today}::date)`
					: sql`((${col} ->> ${sql.lit(f.id)})::date between ${today}::date and (${today}::date + ${days}::int))`;
			}
			return c.op === 'lastDays'
				? sql`(${x} between (${now}::timestamptz - make_interval(days => ${days}::int)) and ${now}::timestamptz)`
				: sql`(${x} between ${now}::timestamptz and (${now}::timestamptz + make_interval(days => ${days}::int)))`;
		}
		default:
			throw new ProblemError('validation', `Unsupported operator '${c.op}'.`);
	}
}

/** Free-text search across fields: case-insensitive substring on any of them. */
export function compileSearch(term: string | undefined, fields: FieldDef[]): Sql {
	if (!term?.trim() || fields.length === 0) return TRUE;
	const pattern = `%${escapeLike(term.trim())}%`;
	return sql`(${sql.join(
		fields.map((f) => sql`(${scalarExpr(f)}::text ilike ${pattern})`),
		sql` or `,
	)})`;
}

export function sortExpr(f: FieldDef, direction: 'asc' | 'desc'): Sql {
	const dir = direction === 'desc' ? sql`desc` : sql`asc`;
	return sql`${scalarExpr(f)} ${dir} nulls last`;
}

/** An aggregate over a numeric field, for list totals. */
export function aggregateExpr(f: FieldDef, fn: 'sum' | 'avg' | 'min' | 'max', alias?: string): Sql {
	const v = sql`((${valuesCol(alias)} ->> ${sql.lit(f.id)})::numeric)`;
	switch (fn) {
		case 'sum':
			return sql`sum(${v})`;
		case 'avg':
			return sql`avg(${v})`;
		case 'min':
			return sql`min(${v})`;
		case 'max':
			return sql`max(${v})`;
	}
}

export type Bucket = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** A group-by expression: dates truncated to a bucket (as YYYY-MM-DD), references by id, others as stored. */
export function groupExpr(f: FieldDef, bucket?: Bucket, alias?: string): Sql {
	const key = sql.lit(f.id);
	if (bucket && (f.type === 'date' || f.type === 'datetime'))
		return sql`to_char(date_trunc(${sql.lit(bucket)}, (${valuesCol(alias)} ->> ${key})::timestamp), 'YYYY-MM-DD')`;
	return scalarExpr(f, alias);
}

/** A query measure: counts, or aggregates over a number field. */
export function measureExpr(
	fn: 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max',
	f?: FieldDef,
	alias?: string,
): Sql {
	if (fn === 'count') return f ? sql`count(${scalarExpr(f, alias)})` : sql`count(*)`;
	if (!f) throw new Error(`'${fn}' needs a field`);
	if (fn === 'countDistinct') return sql`count(distinct ${scalarExpr(f, alias)})`;
	return aggregateExpr(f, fn, alias);
}
