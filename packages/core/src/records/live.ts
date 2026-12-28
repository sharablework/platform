/**
 * Live tables (§5.3): the vendor is the system of record, and every read goes through the connector, as the person
 * (their own connection first, §11.4). Filters, sorts, groups and measures are pushed down with native field names;
 * the platform applies the full filter again to what comes back, as a safety check, never as a way to filter.
 *
 * Writes to live and synced tables go through the connection too (write-through): the vendor first, as the person,
 * then, for a synced table, its copy here (`RecordsService`).
 */
import type { AggregateRow, Filter, VendorRecord, WriteResult } from '@sharablework/connector-sdk';
import { evaluateIn } from '@sharablework/expressions';
import type { Principal } from '@sharablework/metadata';
import {
	andFilters,
	celVars,
	type FieldDef,
	type FilterContext,
	fromCelValue,
	isContextRef,
	isParamRef,
	mapFilterFields,
	matchesFilter,
	ProblemError,
	type QueryDef,
	resolveFilterValue,
	type SortSpec,
	sourcedFields,
	type TableDef,
	titleField,
	validationProblem,
} from '@sharablework/metadata';
import type { ConnectionCall, ConnectionsService } from '../connections.ts';
import { reachFilter } from './access.ts';
import {
	type ListOptions,
	type ListResult,
	maskValue,
	type QueryResult,
	type RecordContext,
	type RecordOutput,
} from './service.ts';

const LIVE_PAGE = 200;

function nativeName(table: TableDef, name: string): string {
	const f = table.fields.find((x) => x.name === name);
	if (!f?.source)
		throw new ProblemError('validation', `'${f?.label ?? name}' doesn't come from ${table.label}'s connection.`);
	if (f.source.unavailable)
		throw new ProblemError('validation', `'${f.label}' can't be used: ${f.source.unavailable.reason.toLowerCase()}.`);
	return f.source.nativeName;
}

/** Resolve "today", "now", "me" and page parameters before a filter leaves the platform. */
function bindValues(filter: Filter | undefined, table: TableDef, ctx: FilterContext): Filter | undefined {
	if (!filter) return undefined;
	if ('and' in filter)
		return { and: filter.and.map((f) => bindValues(f, table, ctx)).filter((f): f is Filter => Boolean(f)) };
	if ('or' in filter)
		return { or: filter.or.map((f) => bindValues(f, table, ctx)).filter((f): f is Filter => Boolean(f)) };
	if ('not' in filter) {
		const inner = bindValues(filter.not, table, ctx);
		return inner ? { not: inner } : undefined;
	}
	const v = filter.value;
	if (isParamRef(v)) {
		const bound = resolveFilterValue(v, ctx);
		return bound === undefined ? undefined : { ...filter, value: bound as never };
	}
	if (isContextRef(v)) {
		if (v.context === 'currentUser')
			throw new ProblemError(
				'validation',
				`"Me" can't be checked against ${table.label}: its people are ${table.label}'s own users, not this workspace's.`,
			);
		return { ...filter, value: resolveFilterValue(v, ctx) as never };
	}
	return filter;
}

export class LiveRecords {
	constructor(private readonly connections: ConnectionsService) {}

	private connection(p: Principal, ctx: Pick<RecordContext, 'table' | 'draft'>): Promise<ConnectionCall> {
		if (!ctx.table.connection) throw new ProblemError('unavailable', `${ctx.table.label} has no connection.`);
		return this.connections.forTable(p, ctx.table.connection.connection, {
			userConnection: ctx.table.connection.userConnection,
			preview: ctx.draft || p.environment !== 'production',
		});
	}

	/**
	 * The person's filters for an operation, with `extra`. `none`: they reach nothing here (a role that sees only the
	 * records shared with them, outside one of those records).
	 */
	private filters(
		ctx: RecordContext,
		extra: Filter | undefined,
		params?: Record<string, unknown>,
		reach: { op: 'read' | 'update' | 'delete'; id?: string } = { op: 'read' },
	) {
		const fctx = { ...ctx.filterCtx, params };
		const reached = reachFilter(ctx.access, ctx.recordType.scope, reach.op, reach.id);
		const all = bindValues(andFilters(reached ?? undefined, extra), ctx.table, fctx);
		return {
			none: reached === null,
			api: all,
			native: all ? mapFilterFields(all, (n) => nativeName(ctx.table, n)) : undefined,
		};
	}

	/** Fields to read: what the person can see, from the connection (formulas are worked out here). */
	private readable(ctx: RecordContext): FieldDef[] {
		const visible = new Set(ctx.resolved.fields.map((f) => f.name));
		return sourcedFields(ctx.table.fields).filter((f) => visible.has(f.name) || (!f.formula && !f.lookup && !f.rollup));
	}

	async list(p: Principal, ctx: RecordContext, opts: ListOptions): Promise<ListResult> {
		const conn = await this.connection(p, ctx);
		const query = conn.handle.connector.records.query;
		if (!query) throw new ProblemError('unavailable', `${conn.handle.connector.manifest.label} can't be read live.`);
		const { api, native, none } = this.filters(ctx, opts.filter, opts.params);
		if (none) return { items: [], nextCursor: null, ...(opts.count ? { total: 0 } : {}) };
		const fields = this.readable(ctx);
		const sort: SortSpec[] | undefined = opts.sort?.map((s) => ({
			field: nativeName(ctx.table, s.field),
			direction: s.direction,
		}));
		const page = await this.connections.call(p, conn, () =>
			query(conn.ctx, {
				object: ctx.table.connection?.object as string,
				fields: fields.map((f) => f.source?.nativeName as string),
				pageSize: Math.min(opts.limit ?? 50, LIVE_PAGE),
				...(native ? { filter: native } : {}),
				...(sort?.length ? { sort } : {}),
				...(opts.cursor ? { cursor: opts.cursor } : {}),
				...(opts.search ? { search: opts.search } : {}),
			}),
		);
		// Filter on raw values before applying display masking so scope/row filters keep matching properly.
		const filtered = page.items.filter((row) => {
			const raw: Record<string, unknown> = {};
			for (const f of ctx.table.fields) raw[f.name] = null;
			for (const f of sourcedFields(ctx.table.fields)) {
				const nativeNameKey = f.source?.nativeName;
				if (nativeNameKey && nativeNameKey in row.values) raw[f.name] = row.values[nativeNameKey];
			}
			return matchesFilter(raw, api, ctx.filterCtx);
		});
		const safe = await this.output(p, ctx, conn, filtered);
		// The count and totals in one summary call.
		let total: number | undefined;
		let totals: Record<string, number | null> | undefined;
		const aggregate = conn.handle.connector.records.aggregate;
		const wanted = (opts.totals ?? []).filter((t) =>
			ctx.resolved.fields.some((f) => f.name === t.field && !f.mask && !f.volatile),
		);
		if ((opts.count || wanted.length) && aggregate) {
			const [row] = await this.connections.call(p, conn, () =>
				aggregate(conn.ctx, {
					object: ctx.table.connection?.object as string,
					...(native ? { filter: native } : {}),
					groupBy: [],
					measures: [
						{ name: 'n', fn: 'count' },
						...wanted.map((t, i) => ({ name: `t${i}`, fn: t.fn, field: nativeName(ctx.table, t.field) })),
					],
				}),
			);
			if (opts.count) total = Number(row?.n ?? 0);
			if (wanted.length)
				totals = Object.fromEntries(
					wanted.map((t, i) => {
						const v = row?.[`t${i}`];
						return [`${t.fn}:${t.field}`, v === null || v === undefined ? null : Number(v)];
					}),
				);
		}
		return {
			items: safe,
			nextCursor: page.pagination.hasMore ? (page.pagination.cursor ?? null) : null,
			...(total !== undefined ? { total } : {}),
			...(totals ? { totals } : {}),
		};
	}

	async get(p: Principal, ctx: RecordContext, id: string): Promise<RecordOutput> {
		const conn = await this.connection(p, ctx);
		const get = conn.handle.connector.records.get;
		if (!get) throw new ProblemError('unavailable', `${conn.handle.connector.manifest.label} can't read one record.`);
		const fields = this.readable(ctx);
		const [row] = await this.connections.call(p, conn, () =>
			get(conn.ctx, {
				object: ctx.table.connection?.object as string,
				ids: [id],
				fields: fields.map((f) => f.source?.nativeName as string),
			}),
		);
		// A record shared with the person on its own opens whatever their row filter says (§11.6.3).
		const { api, none } = this.filters(ctx, undefined, undefined, { op: 'read', id });
		const [out] = row && !none ? await this.output(p, ctx, conn, [row]) : [];
		if (!out || !matchesFilter(out as unknown as Record<string, unknown>, api, ctx.filterCtx))
			throw new ProblemError('notFound', `There is no ${ctx.resolved.label.toLowerCase()} '${id}'.`);
		return out;
	}

	/** One record as the vendor has it now, every field from the connection, by native name. */
	async current(p: Principal, ctx: RecordContext, id: string): Promise<VendorRecord | undefined> {
		const conn = await this.connection(p, ctx);
		const get = conn.handle.connector.records.get;
		if (!get) throw new ProblemError('unavailable', `${conn.handle.connector.manifest.label} can't read one record.`);
		const [row] = await this.connections.call(p, conn, () =>
			get(conn.ctx, {
				object: ctx.table.connection?.object as string,
				ids: [id],
				fields: sourcedFields(ctx.table.fields).map((f) => f.source?.nativeName as string),
			}),
		);
		return row;
	}

	/**
	 * Write one record at the vendor, as the person. `values` are by Sharable field name. What the vendor refuses
	 * comes back as a validation problem on the fields it names. Returns the vendor's id.
	 */
	async write(
		p: Principal,
		ctx: RecordContext,
		op: 'create' | 'update' | 'delete',
		id: string | undefined,
		values: Record<string, unknown>,
	): Promise<string> {
		const conn = await this.connection(p, ctx);
		const { connector } = conn.handle;
		const { create, update, delete: remove } = connector.records;
		const object = ctx.table.connection?.object as string;
		const native = Object.fromEntries(Object.entries(values).map(([k, v]) => [nativeName(ctx.table, k), v]));
		const send: (() => Promise<WriteResult[]>) | undefined =
			op === 'create' && create
				? () => create(conn.ctx, { object, records: [{ clientId: 'new', values: native }] })
				: op === 'update' && update && id
					? () => update(conn.ctx, { object, records: [{ id, values: native }] })
					: op === 'delete' && remove && id
						? () => remove(conn.ctx, { object, ids: [id] })
						: undefined;
		if (!send || !connector.manifest.capabilities[op]) {
			const verbs = { create: 'add', update: 'change', delete: 'delete' } as const;
			throw new ProblemError(
				'unavailable',
				`${connector.manifest.label} doesn't let Sharable ${verbs[op]} ${ctx.resolved.pluralLabel.toLowerCase()}.`,
			);
		}
		const [result] = await this.connections.call(p, conn, send);
		if (!result?.ok || !(result.id ?? id)) {
			const byNative = new Map(sourcedFields(ctx.table.fields).map((f) => [f.source?.nativeName, f]));
			const fields = (result?.error?.fields ?? []).map((n) => byNative.get(n)).filter((f) => f !== undefined);
			const message = result?.error?.message || `${connector.manifest.label} didn't accept the change.`;
			throw validationProblem(
				fields.length
					? fields.map((f) => ({ path: f.name, code: 'vendor', message }))
					: [{ path: '(root)', code: 'vendor', message }],
			);
		}
		return (result.id ?? id) as string;
	}

	/** A query (§7.3) on a live table: the connector's aggregate route, with native names both ways. */
	async aggregate(
		p: Principal,
		ctx: RecordContext,
		query: QueryDef,
		params: Record<string, unknown>,
		columns: QueryResult['columns'],
	): Promise<{ rows: Record<string, unknown>[]; labels: QueryResult['labels'] }> {
		const conn = await this.connection(p, ctx);
		const aggregate = conn.handle.connector.records.aggregate;
		if (!aggregate)
			throw new ProblemError(
				'validation',
				`${conn.handle.connector.manifest.label} can't summarise live. Switch ${ctx.table.label} to synced to use it here.`,
			);
		const { native, none } = this.filters(ctx, query.filter, params);
		if (none) return { rows: [], labels: {} };
		const groupBy = (query.groupBy ?? []).map((g) => ({
			field: nativeName(ctx.table, g.field),
			...(g.bucket ? { bucket: g.bucket } : {}),
		}));
		const measures = query.measures.map((m) => ({
			...m,
			...(m.field ? { field: nativeName(ctx.table, m.field) } : {}),
		}));
		const sort = query.sort?.map((s) => ({
			field: query.measures.some((m) => m.name === s.field) ? s.field : nativeName(ctx.table, s.field),
			direction: s.direction,
		}));
		const rows: AggregateRow[] = await this.connections.call(p, conn, () =>
			aggregate(conn.ctx, {
				object: ctx.table.connection?.object as string,
				...(native ? { filter: native } : {}),
				groupBy,
				measures,
				...(sort?.length ? { sort } : {}),
				...(query.limit ? { limit: query.limit } : {}),
			}),
		);
		const out = rows.map((row) => {
			const o: Record<string, unknown> = {};
			for (const g of query.groupBy ?? []) {
				const v = row[nativeName(ctx.table, g.field)];
				o[g.field] = v && typeof v === 'object' && 'id' in v ? (v as { id: unknown }).id : (v ?? null);
			}
			for (const m of query.measures)
				o[m.name] = row[m.name] === null || row[m.name] === undefined ? null : Number(row[m.name]);
			return o;
		});
		const labels: QueryResult['labels'] = {};
		for (const c of columns) {
			if (c.kind !== 'group' || !c.field) continue;
			const f = ctx.table.fields.find((x) => x.name === c.field);
			if (f?.type !== 'reference') continue;
			const ids = out.map((r) => r[c.field as string]).filter((x): x is string => typeof x === 'string');
			labels[c.field] = Object.fromEntries(await this.titles(p, ctx, conn, f, ids));
		}
		return { rows: out, labels };
	}

	/** Vendor rows → records: values by Sharable name, formulas worked out, links titled from their own live table. */
	private async output(
		p: Principal,
		ctx: RecordContext,
		conn: ConnectionCall,
		rows: VendorRecord[],
	): Promise<RecordOutput[]> {
		const byNative = new Map(sourcedFields(ctx.table.fields).map((f) => [f.source?.nativeName as string, f]));
		const roleField = (role: string) => ctx.table.fields.find((f) => f.role === role);
		const out = rows.map((r) => {
			const all: Record<string, unknown> = {};
			for (const f of ctx.table.fields) all[f.name] = null;
			for (const [native, v] of Object.entries(r.values)) {
				const f = byNative.get(native);
				if (f) all[f.name] = v;
			}
			const vars = celVars(ctx.table.fields, all, ctx.timeZone);
			for (const f of ctx.table.fields) {
				if (!f.formula) continue;
				all[f.name] = fromCelValue(
					f,
					evaluateIn('formula', f.formula, vars, { now: ctx.filterCtx.now, timeZone: ctx.timeZone }),
					ctx.timeZone,
				);
			}
			const created = roleField('createdAt');
			const updated = roleField('updatedAt');
			const at = (f?: FieldDef) =>
				f && all[f.name] ? new Date(String(all[f.name])).toISOString() : new Date(0).toISOString();
			const rec: RecordOutput = {
				id: r.id,
				version: 1,
				created_at: at(created),
				updated_at: at(updated ?? created),
				created_by: `connection:${conn.connectionId}`,
				updated_by: `connection:${conn.connectionId}`,
				archived_at: null,
			};
			for (const f of ctx.resolved.fields) {
				const v = f.unavailable ? null : (all[f.name] ?? null);
				rec[f.name] = f.mask && v !== null ? maskValue(v, f.mask, p.workspaceId) : v;
			}
			return rec;
		});
		// Links to another live table on the same connection show that record's title.
		for (const f of ctx.resolved.fields) {
			const def = ctx.table.fields.find((x) => x.name === f.name);
			if (f.type !== 'reference' || !def) continue;
			// One link, or several (`cardinality: 'many'`).
			const refs = (v: unknown): { id: string }[] =>
				(Array.isArray(v) ? v : v ? [v] : []).filter(
					(x): x is { id: string } => Boolean(x) && typeof x === 'object' && 'id' in (x as object),
				);
			const ids = out.flatMap((r) => refs(r[f.name]).map((x) => String(x.id)));
			if (!ids.length) continue;
			const titles = await this.titles(p, ctx, conn, def, ids);
			const named = (x: { id: string }) => ({ id: String(x.id), display: titles.get(String(x.id)) ?? null });
			for (const r of out) {
				const v = r[f.name];
				if (Array.isArray(v)) r[f.name] = refs(v).map(named);
				else if (v) r[f.name] = named(v as { id: string });
			}
		}
		return out;
	}

	/** Titles of linked records in another live table (same connection), read by id. */
	private async titles(
		p: Principal,
		ctx: RecordContext,
		conn: ConnectionCall,
		f: FieldDef,
		ids: string[],
	): Promise<Map<string, string>> {
		const target = ctx.snap.table(f.reference?.targets[0] ?? '');
		const get = conn.handle.connector.records.get;
		const title = target ? titleField(target) : undefined;
		if (
			!target?.connection ||
			target.connection.connection !== ctx.table.connection?.connection ||
			!title?.source ||
			title.source.unavailable ||
			!get
		)
			return new Map();
		const unique = [...new Set(ids)];
		const rows = await this.connections.call(p, conn, () =>
			get(conn.ctx, {
				object: target.connection?.object as string,
				ids: unique,
				fields: [title.source?.nativeName as string],
			}),
		);
		return new Map(rows.map((r) => [r.id, String(r.values[title.source?.nativeName as string] ?? 'Untitled')]));
	}
}
