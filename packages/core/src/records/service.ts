/**
 * The native data plane (§5.3, §6): every read and write of records goes through here, for the UI, the Data API,
 * MCP and functions alike. One code path means one set of rules:
 *
 * - The record type's operations, the table's capabilities and the principal's app roles (`accessFor`).
 * - Scope and row filters on reads, and on writes before and after the change (§6 "Scope works both ways").
 * - `schemaFor` input validation, defaults, `requiredWhen`, CEL validation rules, references and unique fields.
 * - Non-volatile formulas are materialised on write (so they filter and sort); volatile ones (today(), now()) are
 *   computed on read.
 * - History, audit and usage events in the same transaction as the write.
 *
 * Values are stored keyed by field id and returned keyed by field name (§5.2).
 */
import { createHmac } from 'node:crypto';
import type { Db, Tx } from '@sharablework/database';
import { check, evaluateIn, isEmptyValue, renderTemplate } from '@sharablework/expressions';
import {
	type AppDef,
	allowedTransitionsFrom,
	andFilters,
	assertNever,
	type CapabilityMap,
	type Channel,
	celSchemaFor,
	celVars,
	dateInZone,
	type EffectiveAccess,
	type FieldDef,
	type Filter,
	type FilterContext,
	findTransition,
	fromCelValue,
	isNumeric,
	MEMBER_TARGET,
	matchesFilter,
	mergeClassifications,
	newId,
	type Origin,
	type PathError,
	type Principal,
	ProblemError,
	principalRef,
	principalVars,
	type QueryDef,
	type RecordTypeDef,
	type RecordTypeField,
	type ResolvedField,
	type ResolvedRecordType,
	resolveRecordType,
	type SortSpec,
	schemaForResolved,
	scopeStamp,
	shapeFields,
	type TableDef,
	titleField,
	toPathErrors,
	type ValueSource,
	type ValueSourceKind,
	validationProblem,
} from '@sharablework/metadata';
import { sql } from 'kysely';
import { audit, usage } from '../audit.ts';
import type { ConnectionsService } from '../connections.ts';
import type { HooksService } from '../functions/hooks.ts';
import { effectiveAudience, ownAudience, surfaceOf } from '../governance.ts';
import { Snapshot } from '../snapshot.ts';
import {
	currentTrail,
	principalOf,
	type Trail,
	type TrailLayer,
	type TrailSink,
	traced,
	trailSurfaceOf as trailSurface,
} from '../trails/trail.ts';
import {
	accessFor,
	filterFields,
	isAppBuilder,
	listCounts,
	reachFilter,
	setRecordGrants,
	withRecordGrants,
} from './access.ts';
import { migrateValue } from './convert.ts';
import { LiveRecords } from './live.ts';
import { overlayVendor } from './mirror.ts';
import { applyFormulas, storedFormulas } from './recalculate.ts';
import {
	aggregateExpr,
	type CompileContext,
	compileFilter,
	compileSearch,
	groupExpr,
	measureExpr,
	sortExpr,
} from './sql-filter.ts';

export type RecordPrincipal = Principal & { timeZone?: string };

/** System columns returned with every record, under reserved names. */
export const SYSTEM_FIELDS = [
	'id',
	'version',
	'created_at',
	'updated_at',
	'created_by',
	'updated_by',
	'archived_at',
] as const;

export interface RecordOutput {
	id: string;
	version: number;
	created_at: string;
	updated_at: string;
	created_by: string;
	updated_by: string;
	archived_at: string | null;
	sample?: boolean;
	[field: string]: unknown;
}

export interface CallOptions {
	/** The app the call comes through; absent for builders working on the table directly. */
	app?: string;
	channel?: Channel;
	origin?: Origin;
	/** Serve the app's draft (preview) instead of its live version. Builders of the app only. */
	draft?: boolean;
	/** The app contract major the client asked for (§14.3): the previous one is served until its sunset. */
	contract?: number;
	/** Mark created records as sample data (§10.9). */
	sample?: boolean;
	/** The view the call comes from, for its record trail (§12.9); a hint from the client, never a permission. */
	view?: string;
	/** The id the call's trail gets, when the API tells a builder which trail a change made. */
	trailId?: string;
	/** The surface a call comes through when the channel doesn't say (a form on its own page): `form:<page>`. */
	surface?: string;
	/**
	 * A form on a page shared on its own (§12.4 write-only surface): add a record with these fields only, whoever
	 * the page admits. Set only by core after it has checked the page's audience; never from a request.
	 */
	formGrant?: string[];
	/**
	 * Work out a write without making it (Proposal previews, §10.4). Native writes roll back on their own; a write
	 * to a live or synced table must not reach the vendor at all, so it stops before the connection.
	 */
	dryRun?: boolean;
	/** Set internally by `ApprovalsService` when applying an approved/rejected lifecycle transition. */
	approvedTransition?: { id: string; kind: 'approve' | 'reject'; to: string };
}

/** Chooses the definitions a request runs against: the draft, or an app's live version (§8.9). */
export type SnapshotLoader = (
	tx: Tx,
	p: Principal,
	opts: { app?: string; draft?: boolean; contract?: number },
) => Promise<Snapshot>;

export interface ListOptions extends CallOptions {
	filter?: Filter;
	sort?: SortSpec[];
	search?: string;
	limit?: number;
	cursor?: string;
	params?: Record<string, unknown>;
	includeArchived?: boolean;
	/** Count all matching records (an extra query). */
	count?: boolean;
	/** Totals over all matching records, of numeric fields the principal can see (an extra query). */
	totals?: { field: string; fn: 'sum' | 'avg' | 'min' | 'max' }[];
}

export interface ListResult {
	items: RecordOutput[];
	nextCursor: string | null;
	total?: number;
	/** Keyed `fn:field`, e.g. `sum:amount`; null when no record has a value. */
	totals?: Record<string, number | null>;
}

/** A query's answer (§7.3): one row per group, with its measures; labels for grouped choices and links. */
export interface QueryResult {
	/** The data type the query runs through, for labels and formats. */
	recordType: string;
	columns: {
		name: string;
		label: string;
		type: string;
		kind: 'group' | 'measure';
		field?: string;
		/** For measures: count, countDistinct, sum, avg, min or max. */
		fn?: string;
		/** For date groups: day, week, month, quarter or year. */
		bucket?: string;
	}[];
	rows: Record<string, unknown>[];
	/** For grouped references: id → title, by column name. */
	labels: Record<string, Record<string, string>>;
}

export interface HistoryEntry {
	id: string;
	at: string;
	principal: string;
	channel: string;
	origin: string | null;
	operation: 'create' | 'update' | 'delete' | 'restore';
	changed: string[];
	before: Record<string, unknown> | null;
	after: Record<string, unknown> | null;
	/** The record trail of the change (§12.9), while it is kept. */
	trail?: string;
}

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 50;

/** Everything one call needs about its record type, resolved for the principal. */
export interface RecordContext {
	workspaceId: string;
	snap: Snapshot;
	table: TableDef;
	recordType: RecordTypeDef;
	resolved: ResolvedRecordType;
	access: EffectiveAccess;
	app?: AppDef;
	timeZone: string;
	filterCtx: FilterContext;
	/** Visible fields whose reads are audited (§12.3 `audit`, and all restricted data). */
	audited: string[];
	channel: Channel;
	/** The app's draft (a preview) rather than its live version. */
	draft: boolean;
	/** Which data rules shaped which fields for this channel (§12.3), by field name: for the record trail. */
	shapedBy: Record<string, string[]>;
}

type Row = {
	id: string;
	values: Record<string, unknown>;
	version: number;
	created_at: Date;
	updated_at: Date;
	created_by: string;
	updated_by: string;
	archived_at: Date | null;
	sample: boolean;
};

function encodeCursor(offset: number): string {
	return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
	if (!cursor) return 0;
	try {
		const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')).o;
		if (Number.isInteger(o) && o >= 0) return o;
	} catch {
		// fall through
	}
	throw new ProblemError('badRequest', 'That page link has expired. Start again from the first page.');
}

export class RecordsService {
	private readonly live?: LiveRecords;
	/** Hooks bound to data types (§9.3). Set by core. */
	hooks?: HooksService;
	/** Told when a table's records change, so the pipelines reading it run (§13.3). Set by core. */
	onTableChanged?: (workspaceId: string, environment: string, table: string) => Promise<void>;
	/** Told of each saved change by id (outbound events); set by core. */
	onChanges?: (workspaceId: string, environment: string, table: string, changes: string[]) => Promise<void>;
	/** Live server-push (Phase 11b): notifies subscribed SSE clients after native writes commit. */
	onRealtime?: (
		workspaceId: string,
		appSlug: string,
		event: { recordType: string; id: string; operation: string },
	) => Promise<void>;
	/** Where record trails go (§12.9); set by core. */
	trails?: TrailSink;

	constructor(
		private readonly db: Db,
		private readonly now: () => Date = () => new Date(),
		private readonly loadSnapshot: SnapshotLoader = (tx) => Snapshot.load(tx),
		connections?: ConnectionsService,
	) {
		if (connections) this.live = new LiveRecords(connections);
	}

	/** Live tables (§5.3) read through their connection; everything else through Postgres. */
	private liveFor(ctx: RecordContext): LiveRecords | undefined {
		if (ctx.table.storage !== 'live') return undefined;
		if (!this.live)
			throw new ProblemError('unavailable', `${ctx.table.label} needs its connection, which isn't set up here.`);
		return this.live;
	}

	/** Live and synced tables (§5.3): writes go through the connection first (write-through). */
	private connectedFor(ctx: RecordContext): LiveRecords | undefined {
		if (ctx.table.storage === 'native') return undefined;
		if (!this.live)
			throw new ProblemError('unavailable', `${ctx.table.label} needs its connection, which isn't set up here.`);
		return this.live;
	}

	// ---------------------------------------------------------------------------------------------
	// Context
	// ---------------------------------------------------------------------------------------------

	/** A data type as the person sees it (fields, labels, what they may do). */
	async resolvedType(p: RecordPrincipal, recordTypeName: string, opts: CallOptions = {}): Promise<ResolvedRecordType> {
		return this.db.asMember(p).run(async (tx) => (await this.context(tx, p, recordTypeName, opts)).resolved);
	}

	async context(tx: Tx, p: RecordPrincipal, recordTypeName: string, opts: CallOptions = {}): Promise<RecordContext> {
		return this.contextFrom(await this.snapshot(tx, p, opts), p, recordTypeName, opts);
	}

	/** The definitions a request runs against, with the workspace's data rules attached. */
	async snapshot(tx: Tx, p: Principal, opts: CallOptions = {}): Promise<Snapshot> {
		const snap = await this.loadSnapshot(tx, p, {
			app: opts.app,
			draft: opts.draft,
			...(opts.contract !== undefined ? { contract: opts.contract } : {}),
		});
		const out = await snap.withPolicies(tx, p.workspaceId);
		if (opts.app) await this.loadGrants(tx, p, out, opts.app);
		return out;
	}

	/**
	 * Whether someone reaches one record in an app, to read or to change it (§11.6.3): for sharing, so it leaves no
	 * trail, audit entry or usage. A live table's record is asked of the vendor, as the person.
	 */
	async reaches(
		p: Principal,
		recordTypeName: string,
		id: string,
		app: string,
		op: 'read' | 'update',
	): Promise<boolean> {
		return this.db.asMember(p).run(async (tx) => {
			let ctx: RecordContext;
			try {
				ctx = await this.context(tx, p, recordTypeName, { app, channel: 'ui' });
			} catch {
				return false;
			}
			if (!ctx.resolved.operations[op]) return false;
			if (ctx.table.storage === 'live') {
				// Asked of the vendor, as the person, with the role's own filter: whether a grant would add anything.
				const live = this.liveFor(ctx);
				const reached = reachFilter({ ...ctx.access, granted: undefined }, ctx.recordType.scope, op);
				if (!live || reached === null) return false;
				try {
					const item = await live.current(p, ctx, id);
					const values: Record<string, unknown> = {};
					if (item) overlayVendor(ctx.table, item, values);
					return Boolean(item && matchesFilter(this.allByName(ctx.table, values), reached, ctx.filterCtx));
				} catch {
					return false;
				}
			}
			const where = this.readWhere(ctx, {}, op);
			const r = await sql`select 1 from records where table_id = ${ctx.table.id} and id = ${id} and ${where}`.execute(
				tx,
			);
			return r.rows.length > 0;
		});
	}

	/** The records shared one by one with this person in this app (§11.6.3), for this request. */
	async loadGrants(tx: Tx, p: Principal, snap: Snapshot, appRef: string): Promise<void> {
		const email = p.externalUserId ? p.email?.trim().toLowerCase() : undefined;
		if (!p.memberId && !email) return;
		const app = [...snap.apps.values()].find((a) => a.slug === appRef || a.id === appRef);
		if (!app) return;
		const rows = await tx
			.selectFrom('record_grants')
			.select(['record_type', 'record_id', 'level'])
			.where('app_id', '=', app.id)
			.where(p.memberId ? 'member_id' : 'email', '=', (p.memberId ?? email) as string)
			.execute();
		const byType = new Map<string, { view: string[]; edit: string[] }>();
		for (const r of rows) {
			const t = byType.get(r.record_type) ?? { view: [], edit: [] };
			(r.level === 'edit' ? t.edit : t.view).push(r.record_id);
			byType.set(r.record_type, t);
		}
		setRecordGrants(p, { app: app.id, byType });
	}

	contextFrom(snap: Snapshot, p: RecordPrincipal, recordTypeName: string, opts: CallOptions = {}): RecordContext {
		const app = opts.app ? snap.requireApp(opts.app) : undefined;
		const recordType = snap.requireRecordType(recordTypeName);
		const table = snap.requireTable(recordType.table);
		const roles: EffectiveAccess = opts.formGrant
			? {
					operations: { create: true, read: true, update: false, delete: false },
					readOnlyFields: table.fields.map((f) => f.name).filter((n) => !opts.formGrant?.includes(n)),
				}
			: app
				? withRecordGrants(
						p,
						app,
						recordType,
						table,
						accessFor(
							p,
							recordType.name,
							app,
							effectiveAudience(snap, app, surfaceOf(opts.channel)),
							listCounts(app, ownAudience(app, surfaceOf(opts.channel))),
						),
					)
				: accessFor(p, recordType.name);
		// Data rules (§12.3) shape what this channel receives: excluded fields go, masked ones arrive masked.
		// Lookups and rollups inherit the sensitivity of the target field they read from so rules never bypass via links.
		const inType = new Set(recordType.fields.map((f) => f.field));
		const shapedInput = table.fields
			.filter((f) => inType.has(f.id) || inType.has(f.name))
			.map((f) => {
				if (f.lookup) {
					const ref = table.fields.find((x) => x.name === f.lookup?.reference);
					const target = ref?.reference?.targets[0] ? snap.table(ref.reference.targets[0]) : undefined;
					const src = target?.fields.find((x) => x.name === f.lookup?.field);
					if (src) return { ...f, classification: mergeClassifications([f.classification, src.classification]) };
				}
				if (f.rollup?.field) {
					const target = snap.table(f.rollup.table);
					const src = target?.fields.find((x) => x.name === f.rollup?.field);
					if (src) return { ...f, classification: mergeClassifications([f.classification, src.classification]) };
				}
				return f;
			});
		const shaping = shapeFields(snap.policies, shapedInput, {
			channel: opts.channel ?? 'api',
			principal: principalVars(p),
			operation: 'read',
		});
		const access: EffectiveAccess = {
			...roles,
			excluded: [...(roles.excluded ?? []), ...shaping.excluded],
			masks: { ...(roles.masks ?? {}), ...shaping.masks },
		};
		const resolved = resolveRecordType(table, recordType, access);
		const timeZone = p.timeZone ?? 'UTC';
		const now = this.now();
		return {
			workspaceId: p.workspaceId,
			snap,
			table,
			recordType,
			resolved,
			access,
			app,
			timeZone,
			audited: shaping.audited.filter((n) => resolved.fields.some((f) => f.name === n)),
			channel: opts.channel ?? 'api',
			draft: Boolean(opts.draft),
			shapedBy: shaping.because,
			filterCtx: {
				currentUser: p.previewAs?.memberId ?? p.memberId,
				currentUserGroups: p.groups ?? [],
				now,
				today: dateInZone(now, timeZone),
			},
		};
	}

	/** Reads of audited fields go to the audit log (§12.6): one entry per call, naming the fields. */
	private async auditReads(
		tx: Tx,
		p: Principal,
		ctx: RecordContext,
		fields: string[],
		count: number,
		recordId?: string,
		query?: string,
	): Promise<void> {
		if (!fields.length || !count) return;
		await audit(tx, p, {
			action: query ? 'query.read' : 'record.read',
			targetKind: query ? 'query' : 'recordType',
			targetId: query ?? ctx.recordType.name,
			channel: ctx.channel,
			detail: { fields, count, ...(recordId ? { record: recordId } : {}), ...(ctx.app ? { app: ctx.app.slug } : {}) },
		});
	}

	private requireOp(ctx: RecordContext, op: 'create' | 'read' | 'update' | 'delete'): void {
		if (!ctx.resolved.operations[op]) {
			const verbs = { create: 'add', read: 'see', update: 'change', delete: 'delete' } as const;
			const message = `You can't ${verbs[op]} ${ctx.resolved.pluralLabel.toLowerCase()} here.`;
			currentTrail()?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'access',
				outcome: 'stopped',
				title: 'Not allowed',
				detail: { message, operation: op },
			});
			throw new ProblemError('forbidden', message);
		}
	}

	// ---------------------------------------------------------------------------------------------
	// Record trails (§12.9)
	// ---------------------------------------------------------------------------------------------

	/** Run a call with its record trail: where it came from first, then whatever the call adds. */
	private trailed<T>(
		p: RecordPrincipal,
		recordType: string,
		operation: 'create' | 'update' | 'delete' | 'restore' | 'list' | 'get',
		opts: CallOptions,
		id: string | undefined,
		fn: () => Promise<T>,
		after?: (t: Trail, result: T) => void,
	): Promise<T> {
		const channel = opts.channel ?? 'api';
		const surface = trailSurface(p, channel, opts);
		return traced(
			currentTrail() ? undefined : this.trails,
			() => ({
				workspaceId: p.workspaceId,
				environment: p.environment,
				app: opts.app,
				surface,
				channel,
				...principalOf(p),
				recordType,
				recordId: id,
				operation,
				...(opts.trailId ? { id: opts.trailId } : {}),
			}),
			(t) => {
				if (t && !t.steps.length) {
					const layer: TrailLayer = surface.startsWith('function:') ? 'logic' : 'surfaces';
					t.step({
						block: surface,
						layer,
						kind: 'surface',
						outcome: 'ok',
						title: surfaceWords(surface, p),
						detail: { who: p.displayName ?? principalOf(p).principal },
					});
				}
				return fn();
			},
			after,
		);
	}

	/** The view a call came from, once the definitions are known. */
	private noteView(ctx: RecordContext, opts: CallOptions): void {
		const t = currentTrail();
		if (!t || !opts.view || t.steps.some((s) => s.kind === 'view')) return;
		const v = ctx.snap.view(opts.view);
		if (!v) return;
		t.step({ block: `view:${v.name}`, layer: 'views', kind: 'view', outcome: 'ok', title: v.label });
	}

	/** Data rules that shaped this call's fields (§12.3), one step per rule. */
	private noteDataRules(ctx: RecordContext): void {
		const t = currentTrail();
		if (!t) return;
		const byRule = new Map<string, string[]>();
		for (const [field, rules] of Object.entries(ctx.shapedBy))
			for (const r of rules) byRule.set(r, [...(byRule.get(r) ?? []), field]);
		for (const [rule, fields] of byRule) {
			const label = (n: string) => ctx.table.fields.find((f) => f.name === n)?.label ?? n;
			const hidden = fields.filter((f) => ctx.access.excluded?.includes(f));
			const masked = fields.filter((f) => ctx.access.masks?.[f]);
			if (!hidden.length && !masked.length) continue;
			t.step({
				block: `policy:${rule}`,
				layer: 'types',
				kind: 'data_rule',
				outcome: 'ok',
				title: [
					hidden.length ? `Hid ${hidden.map(label).join(', ')}` : '',
					masked.length ? `Masked ${masked.map(label).join(', ')}` : '',
				]
					.filter(Boolean)
					.join('; '),
				detail: { rule, hidden, masked },
			});
		}
	}

	// ---------------------------------------------------------------------------------------------
	// Reads
	// ---------------------------------------------------------------------------------------------

	async list(p: RecordPrincipal, recordTypeName: string, opts: ListOptions = {}): Promise<ListResult> {
		return this.trailed(
			p,
			recordTypeName,
			'list',
			opts,
			undefined,
			() =>
				this.db.asMember(p).run(async (tx) => {
					const ctx = await this.context(tx, p, recordTypeName, opts);
					this.noteView(ctx, opts);
					this.requireOp(ctx, 'read');
					const live = this.liveFor(ctx);
					const result = live
						? await this.traceConnector(ctx, 'read', () => live.list(p, ctx, opts))
						: await this.query(tx, ctx, opts);
					this.noteRead(ctx, result.items.length, Boolean(live));
					await usage(tx, p.workspaceId, 'record.read', result.items.length, { recordType: recordTypeName });
					await this.auditReads(tx, p, ctx, ctx.audited, result.items.length);
					return result;
				}),
			(t, r) => {
				t.recordCount = r.items.length;
				t.summary = `Read ${r.items.length} ${r.items.length === 1 ? 'record' : 'records'}`;
			},
		);
	}

	/** A read's steps: the data rules that shaped it, the table, and where the rows came from. */
	private noteRead(ctx: RecordContext, count: number, live: boolean): void {
		const t = currentTrail();
		if (!t) return;
		this.noteDataRules(ctx);
		t.step({
			block: `table:${ctx.table.name}`,
			layer: 'tables',
			kind: 'read',
			outcome: 'ok',
			title: `Read ${count} ${count === 1 ? 'row' : 'rows'} of ${ctx.table.pluralLabel}`,
			detail: { count },
		});
		if (!live)
			t.step({
				block: 'storage:native',
				layer: 'storage',
				kind: 'read',
				outcome: 'ok',
				title: 'From Sharable storage',
			});
	}

	/** A call to a live or synced table's connection, timed (§12.9). */
	private traceConnector<T>(ctx: RecordContext, what: 'read' | 'write', fn: () => Promise<T>): Promise<T> {
		const t = currentTrail();
		if (!t) return fn();
		const conn = ctx.table.connection?.connection ?? 'connection';
		return t.timed(
			{
				block: `connection:${conn}`,
				layer: 'storage',
				kind: 'connector',
				title:
					what === 'read' ? `Read live from ${ctx.table.label}'s system` : `Written to ${ctx.table.label}'s system`,
				detail: { object: ctx.table.connection?.object },
			},
			fn,
		);
	}

	/** List inside an existing transaction and context (used by the runtime and enrichment). */
	async query(tx: Tx, ctx: RecordContext, opts: ListOptions = {}): Promise<ListResult> {
		const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
		const offset = decodeCursor(opts.cursor);
		const where = this.readWhere(ctx, opts);
		const order = this.orderBy(ctx, opts.sort);
		const rows = (
			await sql<Row>`
			select id, values, version, created_at, updated_at, created_by, updated_by, archived_at, sample
			from records
			where table_id = ${ctx.table.id} and ${where}
			order by ${order}
			limit ${limit + 1} offset ${offset}
		`.execute(tx)
		).rows;
		const page = rows.slice(0, limit);
		const items = await this.output(tx, ctx, page);
		let total: number | undefined;
		if (opts.count) {
			const r = await sql<{
				n: number;
			}>`select count(*)::int as n from records where table_id = ${ctx.table.id} and ${where}`.execute(tx);
			total = r.rows[0]?.n ?? 0;
		}
		let totals: Record<string, number | null> | undefined;
		if (opts.totals?.length) {
			const visible = new Map(ctx.resolved.fields.map((f) => [f.name, f]));
			const stored = new Map(ctx.table.fields.map((f) => [f.name, f]));
			const parts = opts.totals.map((t, i) => {
				const f = visible.get(t.field);
				const def = stored.get(t.field);
				if (!f || !def || !isNumeric(f.type) || f.volatile || f.mask)
					throw new ProblemError('validation', `'${f?.label ?? t.field}' can't be totalled.`);
				return sql`${aggregateExpr(def, t.fn)} as ${sql.ref(`t${i}`)}`;
			});
			const r = await sql<Record<string, string | null>>`
				select ${sql.join(parts)} from records where table_id = ${ctx.table.id} and ${where}
			`.execute(tx);
			const row = r.rows[0] ?? {};
			totals = Object.fromEntries(
				opts.totals.map((t, i) => {
					const v = row[`t${i}`];
					return [`${t.fn}:${t.field}`, v === null || v === undefined ? null : Number(v)];
				}),
			);
		}
		return {
			items,
			nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null,
			...(total !== undefined ? { total } : {}),
			...(totals ? { totals } : {}),
		};
	}

	/**
	 * Run a query (§7.3) as the principal: always through its record type, so scope, role row filters and hidden
	 * fields apply, and no total includes a row the person couldn't see.
	 */
	async aggregate(
		p: RecordPrincipal,
		/** A saved query by name, or one made up on the spot (a shared table's summaries, §13.4). */
		queryRef: string | QueryDef,
		opts: CallOptions & {
			params?: Record<string, unknown>;
			/**
			 * A dashboard's filter bar (§7.3 page parameters): conditions on columns by name. Each applies where the
			 * query's data type has that column, filterable by this person, and is ANDed with the query's own filter.
			 */
			pageFilter?: { field: string; op: string; value?: unknown }[];
		} = {},
	): Promise<QueryResult> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.snapshot(tx, p, opts);
			const queryName = typeof queryRef === 'string' ? queryRef : queryRef.name;
			const query = typeof queryRef === 'string' ? snap.query(queryRef) : queryRef;
			const scope = typeof queryRef === 'string' ? snap.meta.get(`query:${queryName}`)?.scope : undefined;
			const app = opts.app ? snap.requireApp(opts.app) : undefined;
			if (!query || (app && scope && scope !== 'workspace' && scope !== app.id))
				throw new ProblemError('notFound', `There is no query '${queryName}'.`);
			const ctx = this.contextFrom(snap, p, query.recordType, opts);
			this.requireOp(ctx, 'read');
			const visible = new Map(ctx.resolved.fields.map((f) => [f.name, f]));
			const stored = new Map(ctx.table.fields.map((f) => [f.name, f]));

			// Resolve optional cross-table joins (Phase 12b) with full data-rule governance checks per joined table.
			const joins: {
				alias: string;
				sqlAlias: string;
				viaField: FieldDef;
				targetTable: TableDef;
				byName: Map<string, FieldDef>;
				excluded: Set<string>;
				masks: Record<string, string>;
			}[] = [];
			const joinByAlias = new Map<string, (typeof joins)[number]>();
			for (const [idx, j] of (query.joins ?? []).entries()) {
				const alias = j.as ?? j.via;
				const viaField = stored.get(j.via);
				const targetName = viaField?.reference?.targets[0];
				const targetTable = targetName ? snap.table(targetName) : undefined;
				if (!viaField || !targetTable || targetTable.storage === 'live') {
					throw new ProblemError('validation', `Join '${j.via}' cannot be resolved.`);
				}
				const shapedJoin = shapeFields(snap.policies, targetTable.fields, {
					channel: opts.channel ?? 'api',
					principal: principalVars(p),
					operation: 'read',
				});
				const entry = {
					alias,
					sqlAlias: `j${idx}`,
					viaField,
					targetTable,
					byName: new Map(targetTable.fields.map((f) => [f.name, f])),
					excluded: new Set(shapedJoin.excluded),
					masks: shapedJoin.masks,
				};
				joins.push(entry);
				joinByAlias.set(alias, entry);
			}

			const hasJoins = joins.length > 0;
			const baseAlias = hasJoins ? 'r' : undefined;

			const field = (
				name: string,
			): {
				f: { label: string; type: FieldDef['type']; reference?: FieldDef['reference'] };
				def: FieldDef;
				alias?: string;
			} => {
				const dot = name.indexOf('.');
				if (dot > 0) {
					const alias = name.slice(0, dot);
					const fname = name.slice(dot + 1);
					const j = joinByAlias.get(alias);
					const def = j?.byName.get(fname);
					if (!j || !def || j.excluded.has(fname) || j.masks[fname])
						throw new ProblemError('forbidden', "This uses a joined field you can't see.");
					return { f: { label: def.label, type: def.type, reference: def.reference }, def, alias: j.sqlAlias };
				}
				const f = visible.get(name);
				const def = stored.get(name);
				if (!f || !def || f.mask) throw new ProblemError('forbidden', "This uses a field you can't see.");
				if (f.volatile)
					throw new ProblemError('validation', `'${f.label}' changes over time, so it can't be summarised.`);
				return { f, def, alias: baseAlias };
			};
			const params = {
				...Object.fromEntries(
					(query.parameters ?? []).flatMap((x) => (x.default !== undefined ? [[x.name, x.default]] : [])),
				),
				...(opts.params ?? {}),
			};
			const groups = (query.groupBy ?? []).map((g) => ({ ...g, ...field(g.field) }));
			const measures = query.measures.map((m) => ({
				...m,
				...(m.field ? field(m.field) : { f: undefined, def: undefined, alias: baseAlias }),
			}));
			const columns: QueryResult['columns'] = [
				...groups.map((g) => ({
					name: g.field,
					label: g.bucket ? `${g.f.label} (${g.bucket})` : g.f.label,
					type: g.bucket ? 'date' : g.f.type,
					kind: 'group' as const,
					field: g.field,
					...(g.bucket ? { bucket: g.bucket } : {}),
				})),
				...measures.map((m) => ({
					name: m.name,
					label: measureLabel(m.fn, m.f?.label),
					type: m.fn === 'count' || m.fn === 'countDistinct' ? 'number' : (m.f?.type ?? 'number'),
					kind: 'measure' as const,
					fn: m.fn,
					...(m.field ? { field: m.field } : {}),
				})),
			];
			const used = [...groups.map((g) => g.field), ...measures.flatMap((m) => (m.field ? [m.field] : []))];
			await this.auditReads(
				tx,
				p,
				ctx,
				ctx.audited.filter((n) => used.includes(n)),
				1,
				undefined,
				queryName,
			);
			const narrowing = (opts.pageFilter ?? []).filter((c) => {
				const f = visible.get(c.field);
				return f && !f.volatile && !f.mask && f.capabilities.filter.includes(c.op as never);
			}) as Filter[];
			const filter = narrowing.length ? andFilters(query.filter, ...narrowing) : query.filter;
			const live = this.liveFor(ctx);
			if (live) {
				const r = await live.aggregate(p, ctx, { ...query, ...(filter ? { filter } : {}) }, params, columns);
				await usage(tx, p.workspaceId, 'query.run', 1, { query: queryName, live: true });
				return { recordType: query.recordType, columns, ...r };
			}
			const where = this.readWhere(ctx, { filter, params }, 'read', baseAlias);
			const select = [
				...groups.map((g, i) => sql`${groupExpr(g.def, g.bucket, g.alias)} as ${sql.ref(`g${i}`)}`),
				...measures.map((m, i) => sql`${measureExpr(m.fn, m.def, m.alias)} as ${sql.ref(`m${i}`)}`),
			];
			const groupBy = groups.length ? sql`group by ${sql.join(groups.map((_, i) => sql.lit(i + 1)))}` : sql``;
			const sortCol = (name: string) => {
				const gi = groups.findIndex((g) => g.field === name);
				if (gi >= 0) return sql.ref(`g${gi}`);
				const mi = measures.findIndex((m) => m.name === name);
				if (mi >= 0) return sql.ref(`m${mi}`);
				throw new ProblemError('validation', `The query can't be sorted by '${name}'.`);
			};
			const order = query.sort?.length
				? sql`order by ${sql.join(
						query.sort.map(
							(s) => sql`${sortCol(s.field)} ${sql.raw(s.direction === 'desc' ? 'desc' : 'asc')} nulls last`,
						),
					)}`
				: groups.length
					? sql`order by ${sql.join(groups.map((_, i) => sql`${sql.lit(i + 1)} asc nulls last`))}`
					: sql``;
			const limit = Math.min(query.limit ?? 1000, 10_000);
			const fromClause = hasJoins
				? sql`from records as r ${sql.join(
						joins.map(
							(j) =>
								sql`left join records as ${sql.ref(j.sqlAlias)} on ${sql.ref(j.sqlAlias)}.table_id = ${j.targetTable.id} and ${sql.ref(j.sqlAlias)}.archived_at is null and ${sql.ref(j.sqlAlias)}.id = (r.values -> ${sql.lit(j.viaField.id)} ->> 'id')`,
						),
						sql` `,
					)} where r.table_id = ${ctx.table.id} and ${where}`
				: sql`from records where table_id = ${ctx.table.id} and ${where}`;
			const r = await sql<Record<string, unknown>>`
				select ${sql.join(select)} ${fromClause}
				${groupBy} ${order} limit ${limit}
			`.execute(tx);
			const rows = r.rows.map((row) => {
				const out: Record<string, unknown> = {};
				groups.forEach((g, i) => {
					out[g.field] = row[`g${i}`] ?? null;
				});
				measures.forEach((m, i) => {
					const v = row[`m${i}`];
					out[m.name] = v === null || v === undefined ? null : Number(v);
				});
				return out;
			});
			const labels: QueryResult['labels'] = {};
			for (const g of groups) {
				if (g.f.type !== 'reference' || !g.f.reference) continue;
				const ids = rows.map((x) => x[g.field]).filter((x): x is string => typeof x === 'string');
				labels[g.field] = Object.fromEntries(await this.titles(tx, snap, g.f.reference.targets[0] ?? '', ids));
			}
			await usage(tx, p.workspaceId, 'query.run', 1, { query: queryName });
			return { recordType: query.recordType, columns, rows, labels };
		});
	}

	async get(
		p: RecordPrincipal,
		recordTypeName: string,
		id: string,
		opts: CallOptions & { includeArchived?: boolean } = {},
	): Promise<RecordOutput> {
		return this.trailed(p, recordTypeName, 'get', opts, id, () =>
			this.db.asMember(p).run(async (tx) => {
				const ctx = await this.context(tx, p, recordTypeName, opts);
				this.noteView(ctx, opts);
				this.requireOp(ctx, 'read');
				const live = this.liveFor(ctx);
				if (live) {
					await usage(tx, p.workspaceId, 'record.read', 1, { recordType: recordTypeName, live: true });
					const rec = await this.traceConnector(ctx, 'read', () => live.get(p, ctx, id));
					this.noteRead(ctx, 1, true);
					await this.auditReads(tx, p, ctx, ctx.audited, 1, id);
					return rec;
				}
				const row = await this.readRow(tx, ctx, id, opts.includeArchived ?? false);
				this.noteRead(ctx, 1, false);
				await usage(tx, p.workspaceId, 'record.read', 1, { recordType: recordTypeName });
				await this.auditReads(tx, p, ctx, ctx.audited, 1, id);
				const out = (await this.output(tx, ctx, [row]))[0];
				const t = currentTrail();
				if (t) {
					t.recordTitle = titleOf(ctx, out);
					t.summary = `Opened ${t.recordTitle}`;
				}
				return out;
			}),
		);
	}

	async history(
		p: RecordPrincipal,
		recordTypeName: string,
		id: string,
		opts: CallOptions = {},
	): Promise<HistoryEntry[]> {
		return this.db.asMember(p).run(async (tx) => {
			const ctx = await this.context(tx, p, recordTypeName, opts);
			this.requireOp(ctx, 'read');
			await this.readRow(tx, ctx, id, true);
			const rows = await tx
				.selectFrom('record_history')
				.selectAll()
				.where('record_id', '=', id)
				.where('table_id', '=', ctx.table.id)
				.orderBy('at', 'desc')
				.orderBy('id', 'desc')
				.limit(200)
				.execute();
			const visible = new Map(ctx.resolved.fields.map((f) => [f.id, f]));
			const toNames = (v: Record<string, unknown> | null) => {
				if (!v) return null;
				const out: Record<string, unknown> = {};
				for (const [id, val] of Object.entries(v)) {
					const f = visible.get(id);
					if (!f) continue;
					const shown = f.unavailable ? null : val;
					out[f.name] =
						f.mask && shown !== null && shown !== undefined ? maskValue(shown, f.mask, p.workspaceId) : shown;
				}
				return out;
			};
			if (ctx.audited.length) await this.auditReads(tx, p, ctx, ctx.audited, rows.length, id);
			return rows.map((r) => ({
				id: r.id,
				at: new Date(r.at).toISOString(),
				principal: r.principal,
				channel: r.channel,
				origin: r.origin,
				operation: r.operation,
				changed: r.changed.map((fid) => visible.get(fid)?.name).filter((n): n is string => n !== undefined),
				before: toNames(r.before),
				after: toNames(r.after),
				...(r.trail_id ? { trail: r.trail_id } : {}),
			}));
		});
	}

	/** The WHERE clause for reads: not archived, scope, role row filter, then the caller's filter and search. */
	private readWhere(
		ctx: RecordContext,
		opts: ListOptions,
		op: 'read' | 'update' | 'delete' = 'read',
		tableAlias?: string,
	) {
		const fieldsByName = new Map(ctx.table.fields.map((f) => [f.name, f]));
		const visible = new Map(ctx.resolved.fields.map((f) => [f.name, f]));
		// Scope and row filters may reference any field of the table; the caller's filter only visible, filterable ones.
		const internal: CompileContext = {
			...ctx.filterCtx,
			params: opts.params,
			tableAlias,
			field: (n) => fieldsByName.get(n),
		};
		const external: CompileContext = {
			...ctx.filterCtx,
			params: opts.params,
			tableAlias,
			field: (n) => {
				const f = visible.get(n);
				if (!f) return undefined;
				if (f.volatile)
					throw new ProblemError('validation', `'${f.label}' changes over time and can't be filtered on.`);
				if (f.mask) throw new ProblemError('validation', `'${f.label}' is hidden here, so it can't be filtered on.`);
				return fieldsByName.get(n);
			},
		};
		const archivedCol = tableAlias ? sql`${sql.ref(tableAlias)}.archived_at` : sql`archived_at`;
		const archived = opts.includeArchived ? sql`true` : sql`${archivedCol} is null`;
		return sql`${archived}
			and ${this.rowsReached(ctx, internal, op)}
			and ${compileFilter(opts.filter, external)}
			and ${compileSearch(
				opts.search,
				ctx.resolved.fields.filter((f) => f.capabilities.search).map((f) => fieldsByName.get(f.name) as FieldDef),
			)}`;
	}

	private orderBy(ctx: RecordContext, sort: SortSpec[] | undefined) {
		const fieldsByName = new Map(ctx.table.fields.map((f) => [f.name, f]));
		const visible = new Map(ctx.resolved.fields.map((f) => [f.name, f]));
		const parts = [];
		for (const s of sort ?? []) {
			const dir = s.direction === 'desc' ? sql`desc` : sql`asc`;
			if (s.field === 'created_at' || s.field === 'updated_at') {
				parts.push(sql`${sql.ref(s.field)} ${dir}`);
				continue;
			}
			const f = visible.get(s.field);
			if (!f) throw new ProblemError('validation', `Can't sort by unknown field '${s.field}'.`);
			if (!f.capabilities.sort) throw new ProblemError('validation', `Can't sort by '${f.label}'.`);
			parts.push(sortExpr(fieldsByName.get(s.field) as FieldDef, s.direction));
		}
		parts.push(sql`created_at desc`, sql`id desc`);
		return sql.join(parts);
	}

	/**
	 * The rows an operation reaches: the record type's scope, then the role's row filter or the records shared with
	 * the person one by one (§11.6.3). Grants never reach outside the scope, and never reach a delete.
	 */
	private rowsReached(ctx: RecordContext, c: CompileContext, op: 'read' | 'update' | 'delete') {
		const g = ctx.access.granted;
		if (!g) return compileFilter(andFilters(ctx.recordType.scope, ctx.access.rowFilter), c);
		const ids = op === 'read' ? g.read : op === 'update' ? g.update : [];
		const base = op === 'read' ? g.baseRead : op === 'update' ? g.baseUpdate : true;
		const baseSql = base ? compileFilter(ctx.access.rowFilter, c) : sql`false`;
		const grantSql = ids.length ? sql`id = any(${ids}::text[])` : sql`false`;
		return sql`(${compileFilter(ctx.recordType.scope, c)} and (${baseSql} or ${grantSql}))`;
	}

	private async readRow(
		tx: Tx,
		ctx: RecordContext,
		id: string,
		includeArchived: boolean,
		op: 'read' | 'update' | 'delete' = 'read',
	): Promise<Row> {
		const where = this.readWhere(ctx, { includeArchived }, op);
		const row = (
			await sql<Row>`
			select id, values, version, created_at, updated_at, created_by, updated_by, archived_at, sample
			from records where table_id = ${ctx.table.id} and id = ${id} and ${where}
		`.execute(tx)
		).rows[0];
		if (!row) throw new ProblemError('notFound', `There is no ${ctx.resolved.label.toLowerCase()} '${id}'.`);
		return row;
	}

	/** Rows → records keyed by visible field names, with lookups, rollups, volatile formulas, masks and references. */
	async output(tx: Tx, ctx: RecordContext, rows: Row[]): Promise<RecordOutput[]> {
		const volatile = ctx.resolved.fields.filter((f) => f.volatile && f.formula);
		const out = rows.map((r) => {
			const rec: RecordOutput = {
				id: r.id,
				version: r.version,
				created_at: new Date(r.created_at).toISOString(),
				updated_at: new Date(r.updated_at).toISOString(),
				created_by: r.created_by,
				updated_by: r.updated_by,
				archived_at: r.archived_at ? new Date(r.archived_at).toISOString() : null,
				...(r.sample ? { sample: true } : {}),
			};
			// A field gone from its system reads as empty (§8.12), whatever the copy still holds.
			for (const f of ctx.resolved.fields) rec[f.name] = f.unavailable ? null : (r.values[f.id] ?? null);
			return rec;
		});
		await this.computeLookups(tx, ctx, rows, out);
		await this.computeRollups(tx, ctx, rows, out);
		for (let i = 0; i < rows.length; i++) {
			const r = rows[i];
			const rec = out[i];
			if (volatile.length) {
				const allByName = this.allByName(ctx.table, r.values);
				for (const f of ctx.resolved.fields) if (f.lookup || f.rollup) allByName[f.name] = rec[f.name] ?? null;
				const vars = celVars(ctx.table.fields, allByName, ctx.timeZone);
				for (const f of volatile) {
					const v = evaluateIn('formula', f.formula as string, vars, {
						now: ctx.filterCtx.now,
						timeZone: ctx.timeZone,
					});
					rec[f.name] = fromCelValue(f, v, ctx.timeZone);
				}
			}
			for (const f of ctx.resolved.fields)
				if (f.mask && rec[f.name] !== null) rec[f.name] = maskValue(rec[f.name], f.mask, ctx.workspaceId);
		}
		await this.enrichReferences(tx, ctx, out);
		return out;
	}

	/** Batch-compute visible lookup fields across referenced parent tables (1 query per target table, no N+1). */
	private async computeLookups(tx: Tx, ctx: RecordContext, rows: Row[], out: RecordOutput[]): Promise<void> {
		const lookups = ctx.resolved.fields.filter((f) => f.lookup && !f.unavailable);
		if (!lookups.length || !rows.length) return;
		const tableByName = new Map(ctx.table.fields.map((f) => [f.name, f]));
		// Group referenced parent IDs by target table.
		const targetIds = new Map<string, Set<string>>();
		const bindings: { field: ResolvedField; refField: FieldDef; targetTable: TableDef; targetField: FieldDef }[] = [];
		for (const f of lookups) {
			const refField = tableByName.get(f.lookup!.reference);
			const targetName = refField?.reference?.targets[0];
			if (!refField || !targetName || targetName === MEMBER_TARGET) continue;
			const targetTable = ctx.snap.table(targetName);
			if (!targetTable || targetTable.storage === 'live') continue;
			const targetField = targetTable.fields.find((x) => x.name === f.lookup!.field);
			if (!targetField) continue;
			bindings.push({ field: f, refField, targetTable, targetField });
			const set = targetIds.get(targetTable.id) ?? new Set<string>();
			for (const r of rows) {
				const refVal = r.values[refField.id];
				const id = refList(refVal)[0]?.id;
				if (id) set.add(id);
			}
			targetIds.set(targetTable.id, set);
		}
		if (!bindings.length) return;
		const fetched = new Map<string, Map<string, Record<string, unknown>>>();
		for (const [tableId, ids] of targetIds) {
			if (!ids.size) continue;
			const parentRows = await tx
				.selectFrom('records')
				.select(['id', 'values'])
				.where('table_id', '=', tableId)
				.where('id', 'in', [...ids])
				.where('archived_at', 'is', null)
				.execute();
			fetched.set(tableId, new Map(parentRows.map((p) => [p.id, (p.values as Record<string, unknown>) ?? {}])));
		}
		for (const { field, refField, targetTable, targetField } of bindings) {
			const parents = fetched.get(targetTable.id);
			const targetVolatile = Boolean(
				targetField.formula && check(targetField.formula, celSchemaFor(targetTable.fields)).volatile,
			);
			for (let i = 0; i < rows.length; i++) {
				const refId = refList(rows[i].values[refField.id])[0]?.id;
				const parentVals = refId ? parents?.get(refId) : undefined;
				if (!parentVals) {
					out[i][field.name] = null;
					continue;
				}
				if (targetVolatile && targetField.formula) {
					const vars = celVars(targetTable.fields, this.allByName(targetTable, parentVals), ctx.timeZone);
					const v = evaluateIn('formula', targetField.formula, vars, {
						now: ctx.filterCtx.now,
						timeZone: ctx.timeZone,
					});
					out[i][field.name] = fromCelValue(targetField, v, ctx.timeZone);
				} else {
					out[i][field.name] = parentVals[targetField.id] ?? null;
				}
			}
		}
	}

	/** Batch-compute visible rollup fields with one grouped SQL query per rollup field (no N+1). */
	private async computeRollups(tx: Tx, ctx: RecordContext, rows: Row[], out: RecordOutput[]): Promise<void> {
		const rollups = ctx.resolved.fields.filter((f) => f.rollup && !f.unavailable);
		if (!rollups.length || !rows.length) return;
		const parentIds = rows.map((r) => r.id);
		const parentList = sql.join(parentIds.map((id) => sql`${id}`));
		for (const f of rollups) {
			const spec = f.rollup!;
			const targetTable = ctx.snap.table(spec.table);
			if (!targetTable || targetTable.storage === 'live') continue;
			const via = targetTable.fields.find((x) => x.name === spec.via);
			if (via?.type !== 'reference') continue;
			const aggField = spec.field ? targetTable.fields.find((x) => x.name === spec.field) : undefined;
			if (spec.fn !== 'count' && !aggField) continue;
			const aggExpr = rollupAggExpr(spec.fn, aggField);
			const filterSql = spec.filter
				? compileFilter(spec.filter as Filter, {
						...ctx.filterCtx,
						field: (n) => targetTable.fields.find((x) => x.name === n || x.id === n),
					})
				: sql`true`;
			const viaKey = sql.lit(via.id);
			const query =
				via.reference?.cardinality === 'many'
					? sql<{ parent_id: string; val: unknown }>`
						select (elem ->> 'id') as parent_id, ${aggExpr} as val
						from records
						cross join lateral jsonb_array_elements(
							case when jsonb_typeof(values -> ${viaKey}) = 'array' then values -> ${viaKey} else '[]'::jsonb end
						) as elem
						where table_id = ${targetTable.id}
							and archived_at is null
							and (elem ->> 'id') in (${parentList})
							and (${filterSql})
						group by 1
					`
					: sql<{ parent_id: string; val: unknown }>`
						select (values -> ${viaKey} ->> 'id') as parent_id, ${aggExpr} as val
						from records
						where table_id = ${targetTable.id}
							and archived_at is null
							and (values -> ${viaKey} ->> 'id') in (${parentList})
							and (${filterSql})
						group by 1
					`;
			const res = await query.execute(tx);
			const byParent = new Map<string, unknown>(res.rows.map((r) => [r.parent_id, r.val]));
			for (let i = 0; i < rows.length; i++) {
				const raw = byParent.get(rows[i].id);
				if (spec.fn === 'count') {
					out[i][f.name] = raw === null || raw === undefined ? 0 : Number(raw);
				} else if (raw === null || raw === undefined) {
					out[i][f.name] = null;
				} else if (isNumeric(f.type)) {
					out[i][f.name] = Number(raw);
				} else if (f.type === 'datetime') {
					out[i][f.name] = raw instanceof Date ? raw.toISOString() : String(raw);
				} else {
					out[i][f.name] = String(raw);
				}
			}
		}
	}

	private allByName(table: TableDef, values: Record<string, unknown>): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const f of table.fields) out[f.name] = values[f.id] ?? null;
		return out;
	}

	/** Add `display` to reference values: the target's title, or the member's name. */
	private async enrichReferences(tx: Tx, ctx: RecordContext, records: RecordOutput[]): Promise<void> {
		const refFields = ctx.resolved.fields.filter((f) => f.type === 'reference' && f.reference);
		if (!refFields.length || !records.length) return;
		const ids = new Map<string, Set<string>>(); // target → ids
		for (const f of refFields) {
			const target = f.reference?.targets[0] ?? '';
			const set = ids.get(target) ?? new Set();
			for (const r of records) for (const ref of refList(r[f.name])) set.add(ref.id);
			ids.set(target, set);
		}
		const names = new Map<string, Map<string, string>>();
		for (const [target, set] of ids) {
			if (!set.size) continue;
			names.set(target, await this.titles(tx, ctx.snap, target, [...set]));
		}
		for (const f of refFields) {
			const lookup = names.get(f.reference?.targets[0] ?? '');
			for (const r of records) {
				const v = r[f.name];
				if (v === null || v === undefined) continue;
				const enrich = (x: { id: string }) => ({ id: x.id, display: lookup?.get(x.id) ?? null });
				r[f.name] = Array.isArray(v) ? refList(v).map(enrich) : enrich(v as { id: string });
			}
		}
	}

	/** Display titles of records in a target table (or of members), by id. */
	async titles(tx: Tx, snap: Snapshot, target: string, ids: string[]): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		if (!ids.length) return out;
		if (target === MEMBER_TARGET) {
			const rows = await tx.selectFrom('members').select(['id', 'display_name']).where('id', 'in', ids).execute();
			for (const r of rows) out.set(r.id, r.display_name);
			return out;
		}
		const table = snap.table(target);
		if (!table) return out;
		const title = titleField(table);
		const rows = await tx
			.selectFrom('records')
			.select(['id', 'values'])
			.where('table_id', '=', table.id)
			.where('id', 'in', ids)
			.execute();
		for (const r of rows) {
			const v = title ? r.values[title.id] : undefined;
			out.set(
				r.id,
				v === null || v === undefined || v === '' ? 'Untitled' : typeof v === 'object' ? JSON.stringify(v) : String(v),
			);
		}
		return out;
	}

	// ---------------------------------------------------------------------------------------------
	// Writes
	// ---------------------------------------------------------------------------------------------

	async create(
		p: RecordPrincipal,
		recordTypeName: string,
		input: unknown,
		opts: CallOptions = {},
	): Promise<RecordOutput> {
		return this.trailed(
			p,
			recordTypeName,
			'create',
			opts,
			undefined,
			() =>
				this.db.writeAs(p).run(async (tx) => {
					const ctx = await this.context(tx, p, recordTypeName, opts);
					this.noteView(ctx, opts);
					return this.createIn(tx, p, ctx, input, opts);
				}),
			(t, r) => {
				t.recordId = r.id;
				t.summary = `Added ${t.recordTitle ?? 'a record'}`;
			},
		);
	}

	async createIn(
		tx: Tx,
		p: RecordPrincipal,
		ctx: RecordContext,
		input: unknown,
		opts: CallOptions = {},
	): Promise<RecordOutput> {
		this.requireOp(ctx, 'create');
		const parsed = this.parseTraced(ctx, 'create', input);
		const byName: Record<string, unknown> = {};
		for (const f of ctx.table.fields) byName[f.name] = null;
		// Scope stamps first; the caller may not override them with a different value (checked below).
		Object.assign(byName, scopeStamp(ctx.recordType.scope));
		for (const [k, v] of Object.entries(parsed)) byName[k] = v;
		this.applyDefaults(ctx, byName, parsed);
		if (ctx.resolved.lifecycle?.initial && isEmptyValue(byName[ctx.resolved.lifecycle.field])) {
			byName[ctx.resolved.lifecycle.field] = ctx.resolved.lifecycle.initial;
		}
		if (this.hooks && !opts.dryRun)
			Object.assign(byName, await this.hooks.before(p, ctx, 'beforeCreate', byName, null, { draft: ctx.draft }));
		const values = await this.finish(tx, ctx, byName, null, p, opts);
		const connected = this.connectedFor(ctx);
		if (connected)
			return this.traceWrite(
				ctx,
				'create',
				values,
				null,
				await this.writeThrough(tx, p, ctx, connected, null, values, opts),
			);
		const id = newId('rec');
		const who = principalRef(p);
		await tx
			.insertInto('records')
			.values({
				workspace_id: p.workspaceId,
				environment: p.environment,
				id,
				table_id: ctx.table.id,
				values: JSON.stringify(values) as never,
				created_by: who,
				updated_by: who,
				sample: opts.sample ?? false,
			})
			.execute();
		await this.recordHistory(tx, p, ctx, id, 'create', null, values, opts);
		await audit(tx, p, {
			action: 'record.create',
			targetKind: ctx.table.name,
			targetId: id,
			channel: opts.channel ?? 'api',
		});
		await usage(tx, p.workspaceId, 'record.write', 1, { recordType: ctx.recordType.name, op: 'create' });
		return this.traceWrite(
			ctx,
			'create',
			values,
			null,
			(await this.output(tx, ctx, [await this.rowById(tx, ctx, id)]))[0],
		);
	}

	async update(
		p: RecordPrincipal,
		recordTypeName: string,
		id: string,
		input: unknown,
		opts: CallOptions & { expectedVersion?: number } = {},
	): Promise<RecordOutput> {
		return this.trailed(
			p,
			recordTypeName,
			'update',
			opts,
			id,
			() =>
				this.db.writeAs(p).run(async (tx) => {
					const ctx = await this.context(tx, p, recordTypeName, opts);
					this.noteView(ctx, opts);
					return this.updateIn(tx, p, ctx, id, input, opts);
				}),
			(t) => {
				t.summary = `Changed ${t.recordTitle ?? 'a record'}`;
			},
		);
	}

	async updateIn(
		tx: Tx,
		p: RecordPrincipal,
		ctx: RecordContext,
		id: string,
		input: unknown,
		opts: CallOptions & { expectedVersion?: number } = {},
	): Promise<RecordOutput> {
		{
			this.requireOp(ctx, 'update');
			const connected = this.connectedFor(ctx);
			const row =
				connected && ctx.table.storage === 'live'
					? await this.liveRow(p, ctx, connected, id, 'update')
					: await this.readRow(tx, ctx, id, false, 'update');
			if (opts.expectedVersion !== undefined && opts.expectedVersion !== row.version) {
				currentTrail()?.step({
					block: `table:${ctx.table.name}`,
					layer: 'tables',
					kind: 'table',
					outcome: 'stopped',
					title: 'Someone else changed it first',
					detail: { expected: opts.expectedVersion, found: row.version },
				});
				throw new ProblemError('conflict', 'Someone else changed this record. Reload to see their changes.', undefined);
			}
			const parsed = this.parseTraced(ctx, 'update', input);
			const byName = this.allByName(ctx.table, row.values);
			for (const [k, v] of Object.entries(parsed)) byName[k] = v;
			if (this.hooks && !opts.dryRun)
				Object.assign(
					byName,
					await this.hooks.before(p, ctx, 'beforeUpdate', byName, this.allByName(ctx.table, row.values), {
						draft: ctx.draft,
					}),
				);
			const values = await this.finish(tx, ctx, byName, row, p, opts);
			const changed = changedIds(row.values, values);
			if (changed.length === 0)
				return ctx.table.storage === 'live' && connected
					? connected.get(p, ctx, id)
					: (await this.output(tx, ctx, [row]))[0];
			if (connected)
				return this.traceWrite(
					ctx,
					'update',
					values,
					row.values,
					await this.writeThrough(tx, p, ctx, connected, row, values, opts),
				);
			await sql`
				update records set values = ${JSON.stringify(values)}::jsonb, version = version + 1, updated_at = now(),
					updated_by = ${principalRef(p)}
				where table_id = ${ctx.table.id} and id = ${id}
			`.execute(tx);
			await this.recordHistory(tx, p, ctx, id, 'update', row.values, values, opts, changed);
			await audit(tx, p, {
				action: 'record.update',
				targetKind: ctx.table.name,
				targetId: id,
				channel: opts.channel ?? 'api',
			});
			await usage(tx, p.workspaceId, 'record.write', 1, { recordType: ctx.recordType.name, op: 'update' });
			return this.traceWrite(
				ctx,
				'update',
				values,
				row.values,
				(await this.output(tx, ctx, [await this.rowById(tx, ctx, id)]))[0],
			);
		}
	}

	/**
	 * What a write would do, without doing it (Proposals, §10.4): the record before and after, through every check
	 * the real write makes. The write runs in a transaction that is then rolled back.
	 */
	async preview(
		p: RecordPrincipal,
		operation: 'create' | 'update' | 'delete',
		recordTypeName: string,
		id: string | undefined,
		input: unknown,
		opts: CallOptions = {},
	): Promise<{ before: RecordOutput | null; after: RecordOutput | null; resolved: ResolvedRecordType }> {
		const rollback = Symbol('rollback');
		let out: { before: RecordOutput | null; after: RecordOutput | null; resolved: ResolvedRecordType } | undefined;
		try {
			await this.db.writeAs(p).run(async (tx) => {
				const ctx = await this.context(tx, p, recordTypeName, opts);
				this.requireOp(ctx, operation);
				let before: RecordOutput | null = null;
				if (operation !== 'create') {
					const live = this.liveFor(ctx);
					before = live
						? await live.get(p, ctx, id ?? '')
						: (await this.output(tx, ctx, [await this.readRow(tx, ctx, id ?? '', false)]))[0];
				}
				const dry = { ...opts, dryRun: true };
				const after =
					operation === 'create'
						? await this.createIn(tx, p, ctx, input, dry)
						: operation === 'update'
							? await this.updateIn(tx, p, ctx, id ?? '', input, dry)
							: null;
				out = { before, after, resolved: ctx.resolved };
				throw rollback;
			});
		} catch (e) {
			if (e !== rollback) throw e;
		}
		return out as NonNullable<typeof out>;
	}

	/** Soft delete (§5.3): archived records leave lists and can be restored. */
	async delete(p: RecordPrincipal, recordTypeName: string, id: string, opts: CallOptions = {}): Promise<void> {
		await this.trailed(p, recordTypeName, 'delete', opts, id, () => this.deleteNow(p, recordTypeName, id, opts));
	}

	private async deleteNow(p: RecordPrincipal, recordTypeName: string, id: string, opts: CallOptions): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const ctx = await this.context(tx, p, recordTypeName, opts);
			this.noteView(ctx, opts);
			this.requireOp(ctx, 'delete');
			const connected = this.connectedFor(ctx);
			// The vendor first; a synced table's copy is archived after it (the next sync agrees).
			if (connected && ctx.table.storage === 'live') {
				const live = await this.liveRow(p, ctx, connected, id, 'delete');
				const was = this.allByName(ctx.table, live.values);
				await this.hooks?.before(p, ctx, 'beforeDelete', was, was, { draft: ctx.draft });
				await connected.write(p, ctx, 'delete', id, {});
			} else {
				const row = await this.readRow(tx, ctx, id, false, 'delete');
				const was = this.allByName(ctx.table, row.values);
				await this.hooks?.before(p, ctx, 'beforeDelete', was, was, { draft: ctx.draft });
				if (connected) await connected.write(p, ctx, 'delete', id, {});
				await sql`
					update records set archived_at = now(), version = version + 1, updated_at = now(), updated_by = ${principalRef(p)}
					where table_id = ${ctx.table.id} and id = ${id}
				`.execute(tx);
				await this.recordHistory(tx, p, ctx, id, 'delete', row.values, null, opts, []);
			}
			await audit(tx, p, {
				action: 'record.delete',
				targetKind: ctx.table.name,
				targetId: id,
				channel: opts.channel ?? 'api',
			});
			await usage(tx, p.workspaceId, 'record.write', 1, { recordType: ctx.recordType.name, op: 'delete' });
			const t = currentTrail();
			if (t) {
				t.step({
					block: `table:${ctx.table.name}`,
					layer: 'tables',
					kind: 'table',
					outcome: 'ok',
					title: `Deleted from ${ctx.table.pluralLabel}`,
					detail: { restorable: true },
				});
				if (ctx.table.storage === 'native')
					t.step({
						block: 'storage:native',
						layer: 'storage',
						kind: 'storage',
						outcome: 'ok',
						title: 'Kept, restorable for 90 days',
					});
				t.summary = 'Deleted a record';
			}
		});
	}

	async restore(p: RecordPrincipal, recordTypeName: string, id: string, opts: CallOptions = {}): Promise<RecordOutput> {
		return this.trailed(p, recordTypeName, 'restore', opts, id, () => this.restoreNow(p, recordTypeName, id, opts));
	}

	private async restoreNow(
		p: RecordPrincipal,
		recordTypeName: string,
		id: string,
		opts: CallOptions,
	): Promise<RecordOutput> {
		return this.db.writeAs(p).run(async (tx) => {
			const ctx = await this.context(tx, p, recordTypeName, opts);
			this.requireOp(ctx, 'delete');
			if (ctx.table.storage !== 'native')
				throw new ProblemError(
					'validation',
					`${ctx.resolved.pluralLabel} come from ${ctx.table.label}'s connection: restore this one there, and it comes back here.`,
				);
			const row = await this.readRow(tx, ctx, id, true);
			if (!row.archived_at) return (await this.output(tx, ctx, [row]))[0];
			// Unique values may have been taken while the record was archived.
			await this.checkUnique(tx, ctx, row.values, id);
			await sql`
				update records set archived_at = null, version = version + 1, updated_at = now(), updated_by = ${principalRef(p)}
				where table_id = ${ctx.table.id} and id = ${id}
			`.execute(tx);
			await this.recordHistory(tx, p, ctx, id, 'restore', null, row.values, opts, []);
			await audit(tx, p, {
				action: 'record.restore',
				targetKind: ctx.table.name,
				targetId: id,
				channel: opts.channel ?? 'api',
			});
			return (await this.output(tx, ctx, [await this.rowById(tx, ctx, id)]))[0];
		});
	}

	/** Remove sample data in one step (`clear_sample_rows`, §10.9): soft-deletes every sample record of the type. */
	async clearSamples(p: RecordPrincipal, recordTypeName: string, opts: CallOptions = {}): Promise<number> {
		return this.db.writeAs(p).run(async (tx) => {
			const ctx = await this.context(tx, p, recordTypeName, opts);
			this.requireOp(ctx, 'delete');
			const r = await sql<{ id: string }>`
				update records set archived_at = now(), version = version + 1, updated_at = now(), updated_by = ${principalRef(p)}
				where table_id = ${ctx.table.id} and sample and archived_at is null returning id
			`.execute(tx);
			await audit(tx, p, {
				action: 'record.clear-samples',
				targetKind: ctx.table.name,
				targetId: ctx.table.id,
				detail: { count: r.rows.length },
			});
			return r.rows.length;
		});
	}

	/** A live record as a row (values by field id), read from the vendor; only if the person can see it. */
	private async liveRow(
		p: Principal,
		ctx: RecordContext,
		live: LiveRecords,
		id: string,
		op: 'update' | 'delete',
	): Promise<Row> {
		// A record shared with the person to change is reached by its scope alone (§11.6.3).
		const reached = reachFilter(ctx.access, ctx.recordType.scope, op, id);
		const item = reached === null ? undefined : await live.current(p, ctx, id);
		const values: Record<string, unknown> = {};
		if (item) overlayVendor(ctx.table, item, values);
		if (!item || !matchesFilter(this.allByName(ctx.table, values), reached ?? undefined, ctx.filterCtx))
			throw new ProblemError('notFound', `There is no ${ctx.resolved.label.toLowerCase()} '${id}'.`);
		const epoch = new Date(0);
		const who = `connection:${ctx.table.connection?.connection}`;
		return {
			id,
			values,
			version: 1,
			created_at: epoch,
			updated_at: epoch,
			created_by: who,
			updated_by: who,
			archived_at: null,
			sample: false,
		};
	}

	/**
	 * Write-through (§5.3) for a create (`before` null) or a change that passed every check: the vendor first, as
	 * the person, with only the fields it takes (and for a change, only what changed). Then the record is read back,
	 * so what the vendor worked out (numbers, defaults, its own rules) shows at once; a synced table keeps that in its
	 * copy, with history. If the copy can't be written after the vendor said yes, the next sync puts it right.
	 */
	private async writeThrough(
		tx: Tx,
		p: RecordPrincipal,
		ctx: RecordContext,
		live: LiveRecords,
		before: Row | null,
		values: Record<string, unknown>,
		opts: CallOptions,
	): Promise<RecordOutput> {
		const op = before ? 'update' : 'create';
		const send: Record<string, unknown> = {};
		for (const f of ctx.table.fields) {
			if (!f.source || f.source.unavailable || f.formula || f.computed || !(before ? f.updateable : f.createable))
				continue;
			const v = values[f.id] ?? null;
			if (before ? JSON.stringify(before.values[f.id] ?? null) === JSON.stringify(v) : v === null) continue;
			send[f.name] = v;
		}
		const now = new Date();
		const who = principalRef(p);
		if (opts.dryRun) {
			const row: Row = {
				id: before?.id ?? 'new',
				values,
				version: (before?.version ?? 0) + 1,
				created_at: before?.created_at ?? now,
				updated_at: now,
				created_by: before?.created_by ?? who,
				updated_by: who,
				archived_at: null,
				sample: false,
			};
			return (await this.output(tx, ctx, [row]))[0];
		}
		const id =
			before && !Object.keys(send).length
				? before.id
				: await this.traceConnector(ctx, 'write', () => live.write(p, ctx, op, before?.id, send));
		await audit(tx, p, {
			action: `record.${op}`,
			targetKind: ctx.table.name,
			targetId: id,
			channel: opts.channel ?? 'api',
		});
		await usage(tx, p.workspaceId, 'record.write', 1, { recordType: ctx.recordType.name, op });
		if (ctx.table.storage === 'live') return live.get(p, ctx, id);

		const item = await live.current(p, ctx, id);
		const stored = { ...values };
		if (item) overlayVendor(ctx.table, item, stored);
		applyFormulas(ctx.table, storedFormulas(ctx.table), stored, now, ctx.timeZone);
		if (before) {
			await sql`
				update records set values = ${JSON.stringify(stored)}::jsonb, version = version + 1, updated_at = now(),
					updated_by = ${who}
				where table_id = ${ctx.table.id} and id = ${id}
			`.execute(tx);
		} else {
			// A sync may have copied it already, in the moment between: this write wins either way.
			await tx
				.insertInto('records')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					table_id: ctx.table.id,
					external_id: id,
					values: JSON.stringify(stored) as never,
					created_by: who,
					updated_by: who,
				})
				.onConflict((oc) =>
					oc
						.columns(['workspace_id', 'environment', 'id'])
						.doUpdateSet({ values: JSON.stringify(stored) as never, updated_by: who, archived_at: null }),
				)
				.execute();
		}
		await this.recordHistory(tx, p, ctx, id, op, before?.values ?? null, stored, opts);
		return (await this.output(tx, ctx, [await this.rowById(tx, ctx, id)]))[0];
	}

	private async rowById(tx: Tx, ctx: RecordContext, id: string): Promise<Row> {
		const row = await tx
			.selectFrom('records')
			.select([
				'id',
				'values',
				'version',
				'created_at',
				'updated_at',
				'created_by',
				'updated_by',
				'archived_at',
				'sample',
			])
			.where('table_id', '=', ctx.table.id)
			.where('id', '=', id)
			.executeTakeFirstOrThrow();
		return row as Row;
	}

	/** Parse the input, noting refused values on the record trail. */
	private parseTraced(ctx: RecordContext, op: 'create' | 'update', input: unknown): Record<string, unknown> {
		try {
			return this.parse(ctx, op, input);
		} catch (e) {
			const errs = isProblemErrorLike(e) ? (e.problem.errors ?? []) : [];
			currentTrail()?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'input',
				outcome: 'stopped',
				title: errs[0]?.message ?? (e instanceof Error ? e.message : 'The values were refused'),
				detail: { fields: errs.map((x) => x.path) },
			});
			throw e;
		}
	}

	/** A saved write's last steps: the table and where it was stored. Returns the record. */
	private traceWrite(
		ctx: RecordContext,
		op: 'create' | 'update',
		values: Record<string, unknown>,
		before: Record<string, unknown> | null,
		out: RecordOutput,
	): RecordOutput {
		const t = currentTrail();
		if (!t) return out;
		this.noteDataRules(ctx);
		const label = (id: string) => ctx.table.fields.find((f) => f.id === id)?.label ?? id;
		const changed = before ? changedIds(before, values) : Object.keys(values);
		t.recordId ??= out.id;
		t.recordTitle = titleOf(ctx, out);
		t.step({
			block: `table:${ctx.table.name}`,
			layer: 'tables',
			kind: 'table',
			outcome: 'ok',
			title:
				op === 'create'
					? `Row added to ${ctx.table.pluralLabel}`
					: `${changed.length} ${changed.length === 1 ? 'column' : 'columns'} changed`,
			detail: { changed: changed.map(label) },
		});
		if (ctx.table.storage === 'native')
			t.step({
				block: 'storage:native',
				layer: 'storage',
				kind: 'storage',
				outcome: 'ok',
				title: `Stored, version ${out.version}`,
				detail: { version: out.version },
			});
		return out;
	}

	private parse(ctx: RecordContext, op: 'create' | 'update', input: unknown): Record<string, unknown> {
		if (!input || typeof input !== 'object' || Array.isArray(input)) {
			throw new ProblemError('badRequest', 'Send the record as a JSON object of field names and values.');
		}
		// Values for fields gone from their system are left out, not refused: older forms and clients still send them.
		const gone = ctx.resolved.fields.filter((f) => f.unavailable).map((f) => f.name);
		if (gone.length) input = Object.fromEntries(Object.entries(input).filter(([k]) => !gone.includes(k)));
		const result = schemaForResolved(ctx.resolved, op).safeParse(input);
		if (!result.success) throw validationProblem(toPathErrors(result.error, ctx.resolved, input));
		const out = result.data as Record<string, unknown>;
		// Select labels are accepted and stored as values (§6): the AI and people type what they see.
		for (const f of ctx.resolved.fields) {
			if (!(f.name in out) || !f.options) continue;
			const toValue = (x: unknown) => f.options?.find((o) => o.value === x || o.label === x)?.value ?? x;
			const v = out[f.name];
			if (f.type === 'select' && typeof v === 'string') out[f.name] = toValue(v);
			if (f.type === 'multiSelect' && Array.isArray(v)) out[f.name] = v.map(toValue);
		}
		// References are stored as {id}; accept bare ids too.
		for (const f of ctx.resolved.fields) {
			if (f.type !== 'reference' || !(f.name in out) || out[f.name] === null) continue;
			const norm = (x: unknown) => ({ id: typeof x === 'string' ? x : String((x as { id: unknown }).id) });
			const v = out[f.name];
			out[f.name] = Array.isArray(v) ? v.map(norm) : norm(v);
		}
		return out;
	}

	/** Fill values not sent: the record type's default (literal, context, expression, template), then the table's default. */
	private applyDefaults(ctx: RecordContext, byName: Record<string, unknown>, sent: Record<string, unknown>): void {
		applyRecordDefaults(ctx.table.fields, ctx.recordType.fields, ctx.filterCtx, ctx.timeZone, byName, sent);
	}

	/**
	 * Formulas, rules, scope, references and unique checks on the full record (by field name). Returns the stored
	 * values (by field id). All problems are reported together.
	 */
	private async finish(
		tx: Tx,
		ctx: RecordContext,
		byName: Record<string, unknown>,
		before: Row | null,
		p?: RecordPrincipal,
		callOpts?: CallOptions,
	): Promise<Record<string, unknown>> {
		const opts = { now: ctx.filterCtx.now, timeZone: ctx.timeZone };
		// Formulas: in field order, so a formula may use an earlier one.
		for (const f of ctx.table.fields) {
			if (!f.formula) continue;
			const resolved = ctx.resolved.fields.find((r) => r.id === f.id);
			if (resolved?.volatile) {
				byName[f.name] = null; // computed at read time
				continue;
			}
			const vars = celVars(ctx.table.fields, byName, ctx.timeZone);
			byName[f.name] = fromCelValue(f, evaluateIn('formula', f.formula, vars, opts), ctx.timeZone);
			currentTrail()?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'formula',
				outcome: 'ok',
				title: `${f.label} worked out`,
				detail: { field: f.name, label: f.label, formula: f.formula, value: byName[f.name] },
			});
		}
		const vars = celVars(ctx.table.fields, byName, ctx.timeZone);
		const errors: PathError[] = [];
		const labelOf = new Map(ctx.resolved.fields.map((f) => [f.name, f]));

		// Required: always for required fields; conditionally for requiredWhen.
		for (const f of ctx.resolved.fields) {
			if (f.computed || f.unavailable) continue;
			const empty = isEmptyValue(byName[f.name]);
			if (!empty) continue;
			if (f.required) errors.push({ path: f.name, code: 'required', message: `'${f.label}' is required.` });
			else if (f.requiredWhen && evaluateIn('visibility', f.requiredWhen, vars, opts)) {
				errors.push({ path: f.name, code: 'required', message: `'${f.label}' is required.` });
			}
		}

		const trail = currentTrail();
		for (const e of errors)
			trail?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'required',
				outcome: 'stopped',
				title: e.message,
				detail: { field: e.path },
			});
		// Validation rules (§6): each must evaluate to true; errors and non-bool count as failures.
		for (const [i, rule] of ctx.resolved.validations.entries()) {
			const passed = Boolean(evaluateIn('validation', rule.rule, vars, opts));
			const field = rule.fields?.find((n) => labelOf.has(n));
			trail?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'rule',
				outcome: passed ? 'ok' : 'stopped',
				title: rule.message,
				detail: {
					rule: `validations[${i}]`,
					expression: rule.rule,
					passed,
					...(field ? { field, value: byName[field] } : {}),
				},
			});
			if (!passed)
				errors.push({ path: field ?? '(root)', code: 'rule', message: rule.message, ruleId: `validations[${i}]` });
		}

		// Record lifecycle (Phase 10c): state-machine transitions, role gates, required fields, and approval gates.
		const lifecycle = ctx.resolved.lifecycle;
		if (lifecycle) {
			const stateField = lifecycle.field;
			const nextState = typeof byName[stateField] === 'string' ? (byName[stateField] as string) : undefined;
			const prevState = before
				? (() => {
						const v = this.allByName(ctx.table, before.values)[stateField];
						return typeof v === 'string' ? v : undefined;
					})()
				: undefined;
			const logLifecycle = (outcome: 'ok' | 'stopped', title: string, detail: Record<string, unknown>) =>
				trail?.step({
					block: `recordType:${ctx.recordType.name}`,
					layer: 'types',
					kind: 'rule',
					outcome,
					title,
					detail: { lifecycle: true, field: stateField, ...detail },
				});

			if (!before) {
				// Seeded sample rows (`add_sample_rows`) may start in any valid stage so demo dashboards & approval flows have realistic data.
				if (!callOpts?.sample && lifecycle.initial && nextState && nextState !== lifecycle.initial) {
					const msg = `New ${ctx.resolved.pluralLabel} must start in '${lifecycle.initial}'.`;
					logLifecycle('stopped', msg, { initial: lifecycle.initial, attempted: nextState });
					errors.push({ path: stateField, code: 'lifecycle', message: msg });
				}
			} else if (prevState && nextState && prevState !== nextState) {
				const approved = callOpts?.approvedTransition;
				if (approved && approved.kind === 'reject' && approved.to === nextState) {
					logLifecycle('ok', `Rejected → ${nextState}`, { from: prevState, to: nextState, approval: approved.id });
				} else {
					const transition = findTransition(lifecycle, prevState, nextState);
					if (!transition) {
						const nextOptions = allowedTransitionsFrom(lifecycle, prevState).map((t) => t.to);
						const hint = nextOptions.length
							? ` Allowed next steps: ${nextOptions.join(', ')}.`
							: ` '${prevState}' is a final state.`;
						const msg = `Can't move from '${prevState}' to '${nextState}'.${hint}`;
						logLifecycle('stopped', msg, { from: prevState, to: nextState });
						errors.push({ path: stateField, code: 'lifecycle', message: msg });
					} else {
						const isApproving = Boolean(approved && approved.kind === 'approve' && approved.to === nextState);
						if (transition.approval && !isApproving) {
							const msg = `Moving from '${prevState}' to '${nextState}' requires approval. Request approval first.`;
							logLifecycle('stopped', msg, { from: prevState, to: nextState, approvalRequired: true });
							errors.push({ path: stateField, code: 'approval_required', message: msg });
						} else {
							if (transition.roles?.length && !isApproving) {
								const elevated = p?.previewAs
									? Boolean(p.previewAs.builder)
									: p?.workspaceRole === 'owner' ||
										p?.workspaceRole === 'admin' ||
										(ctx.app && isAppBuilder(p!, ctx.app));
								const callerRoles = p?.previewAs?.roles ?? p?.appRoles ?? [];
								if (!elevated && !transition.roles.some((r) => callerRoles.includes(r))) {
									const msg = `Only ${transition.roles.join(' or ')} can move this to '${nextState}'.`;
									logLifecycle('stopped', msg, { from: prevState, to: nextState, roles: transition.roles });
									errors.push({ path: stateField, code: 'forbidden', message: msg });
								}
							}
							for (const rf of transition.requireFields ?? []) {
								if (isEmptyValue(byName[rf])) {
									const fl = labelOf.get(rf)?.label ?? rf;
									const msg = `'${fl}' is required before moving to '${nextState}'.`;
									logLifecycle('stopped', msg, { from: prevState, to: nextState, missingField: rf });
									errors.push({ path: rf, code: 'required', message: msg });
								}
							}
							if (transition.when && !evaluateIn('validation', transition.when, vars, opts)) {
								const msg = transition.message ?? `This record isn't ready to move to '${nextState}'.`;
								logLifecycle('stopped', msg, { from: prevState, to: nextState, expression: transition.when });
								errors.push({ path: stateField, code: 'lifecycle', message: msg });
							}
							if (!errors.some((e) => e.path === stateField || transition.requireFields?.includes(e.path))) {
								logLifecycle('ok', `${prevState} → ${nextState}`, {
									from: prevState,
									to: nextState,
									...(isApproving ? { approval: approved?.id } : {}),
								});
							}
						}
					}
				}
			}
		}

		// Scope and row filter: the record must stay inside what the principal can see (§6).
		// A record changed only through a grant (§11.6.3) stays where it is: its scope holds, and the fields that decide
		// whose it is (those the row filter reads) don't change.
		const g = ctx.access.granted;
		const grantedOnly = Boolean(
			before &&
				g?.update.includes(before.id) &&
				(!g.baseUpdate ||
					!matchesFilter(this.allByName(ctx.table, before.values), ctx.access.rowFilter, ctx.filterCtx)),
		);
		if (grantedOnly && before) {
			const was = this.allByName(ctx.table, before.values);
			for (const f of filterFields(ctx.access.rowFilter))
				if (JSON.stringify(was[f] ?? null) !== JSON.stringify(byName[f] ?? null))
					errors.push({
						path: f,
						code: 'read_only',
						message: 'This was shared with you, so who it belongs to stays as it is.',
					});
		}
		const visibleAfter = matchesFilter(
			byName,
			andFilters(ctx.recordType.scope, grantedOnly ? undefined : ctx.access.rowFilter),
			ctx.filterCtx,
		);
		if (!visibleAfter) {
			trail?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'scope',
				outcome: 'stopped',
				title: `Would leave ${ctx.resolved.pluralLabel}`,
			});
			const stamp = scopeStamp(ctx.recordType.scope);
			const key = Object.keys(stamp).find((k) => JSON.stringify(byName[k]) !== JSON.stringify(stamp[k]));
			errors.push({
				path: key && labelOf.has(key) ? key : '(root)',
				code: 'out_of_scope',
				message: `This change would take it out of ${ctx.resolved.pluralLabel}.`,
			});
		}

		const values: Record<string, unknown> = {};
		for (const f of ctx.table.fields) {
			const v = byName[f.name];
			if (v !== null && v !== undefined) values[f.id] = v;
		}
		// Keep values of fields this record type doesn't know about (another record type may use them).
		if (before)
			for (const [k, v] of Object.entries(before.values)) if (!ctx.table.fields.some((f) => f.id === k)) values[k] = v;

		await this.keepReplacedInStep(tx, ctx, values, byName);
		const refErrors = await this.checkReferences(tx, ctx, values, before);
		for (const e of refErrors)
			trail?.step({
				block: `recordType:${ctx.recordType.name}`,
				layer: 'types',
				kind: 'reference',
				outcome: 'stopped',
				title: e.message,
				detail: { field: e.path },
			});
		errors.push(...refErrors);
		if (errors.length) throw validationProblem(errors);
		await this.checkUnique(tx, ctx, values, before?.id);
		return values;
	}

	/**
	 * A field whose type changed lives next to the field it replaced (§8.12). Writes keep both in step: a write to the
	 * new field flows back to the old one when it has `backward`; a write from an app still on the old table version
	 * (to the old field) flows forward to the new one.
	 */
	private async keepReplacedInStep(
		tx: Tx,
		ctx: RecordContext,
		values: Record<string, unknown>,
		byName: Record<string, unknown>,
	): Promise<void> {
		const now = ctx.filterCtx.now ?? new Date();
		for (const f of ctx.table.fields) {
			const m = f.migration;
			if (!m?.backward || !m.fromType || ctx.table.fields.some((x) => x.id === m.from)) continue;
			const old = { ...f, id: m.from, type: m.fromType } as FieldDef;
			const v = migrateValue(m.backward, values[f.id] ?? null, f, old, byName, ctx.table.fields, ctx.timeZone, now);
			if (v === undefined || v === null) delete values[m.from];
			else values[m.from] = v;
		}
		// Only an app pinned to an older version can be writing an old field.
		if (!ctx.app) return;
		const row = await tx.selectFrom('definitions').select('body').where('id', '=', ctx.table.id).executeTakeFirst();
		const latest = row?.body as unknown as TableDef | undefined;
		if (!latest) return;
		const mine = new Map(ctx.table.fields.map((f) => [f.id, f]));
		for (const f of latest.fields) {
			const old = f.migration ? mine.get(f.migration.from) : undefined;
			if (!old || mine.has(f.id)) continue;
			const v = values[old.id];
			const next =
				v === null || v === undefined
					? null
					: migrateValue(f.migration?.forward, v, old, f, byName, ctx.table.fields, ctx.timeZone, now);
			if (next === undefined || next === null) delete values[f.id];
			else values[f.id] = next;
		}
	}

	/** Referenced records must exist and not be archived (references that did not change are not re-checked). */
	private async checkReferences(
		tx: Tx,
		ctx: RecordContext,
		values: Record<string, unknown>,
		before: Row | null,
	): Promise<PathError[]> {
		const errors: PathError[] = [];
		// A connected table's links are checked by its vendor, which may know records the copy here doesn't yet.
		if (ctx.table.storage !== 'native') return errors;
		for (const f of ctx.table.fields) {
			if (f.type !== 'reference' || !f.reference) continue;
			const refs = refList(values[f.id]);
			const old = new Set(refList(before?.values[f.id]).map((r) => r.id));
			const fresh = [...new Set(refs.map((r) => r.id).filter((id) => !old.has(id)))];
			if (!fresh.length) continue;
			const target = f.reference.targets[0];
			let found: Set<string>;
			if (target === MEMBER_TARGET) {
				const rows = await tx.selectFrom('members').select('id').where('id', 'in', fresh).execute();
				found = new Set(rows.map((r) => r.id));
			} else {
				const table = ctx.snap.table(target);
				if (!table) {
					errors.push({
						path: f.name,
						code: 'invalid_reference',
						message: `'${f.label}' points to a table that no longer exists.`,
					});
					continue;
				}
				if (table.storage === 'live') continue; // nothing here to check against
				const rows = await tx
					.selectFrom('records')
					.select('id')
					.where('table_id', '=', table.id)
					.where('id', 'in', fresh)
					.where('archived_at', 'is', null)
					.execute();
				found = new Set(rows.map((r) => r.id));
			}
			const missing = fresh.filter((id) => !found.has(id));
			if (missing.length) {
				errors.push({
					path: f.name,
					code: 'invalid_reference',
					message: `'${f.label}' points to ${missing.length === 1 ? 'a record' : 'records'} that doesn't exist: ${missing.join(', ')}.`,
				});
			}
		}
		return errors;
	}

	private async checkUnique(
		tx: Tx,
		ctx: RecordContext,
		values: Record<string, unknown>,
		selfId?: string,
	): Promise<void> {
		const errors: PathError[] = [];
		if (ctx.table.storage !== 'native') return; // the vendor's own rules apply
		for (const f of ctx.table.fields) {
			if (!f.unique) continue;
			const v = values[f.id];
			if (isEmptyValue(v)) continue;
			const scalar = typeof v === 'object' && v && 'id' in v ? (v as { id: string }).id : v;
			const key = sql.lit(f.id);
			const expr = f.type === 'reference' ? sql`values -> ${key} ->> 'id'` : sql`values ->> ${key}`;
			// Text compares case-insensitively: "ACME" and "acme" are the same customer.
			const textual = typeof scalar === 'string';
			const hit = (
				await sql<{ id: string }>`
				select id from records
				where table_id = ${ctx.table.id} and archived_at is null and id <> ${selfId ?? ''}
					and ${textual ? sql`lower(${expr}) = lower(${String(scalar)})` : sql`${expr} = ${String(scalar)}`}
				limit 1
			`.execute(tx)
			).rows[0];
			if (hit) {
				const label = ctx.resolved.fields.find((r) => r.id === f.id)?.label ?? f.label;
				errors.push({
					path: f.name,
					code: 'unique',
					message: `Another record already has this ${label.toLowerCase()}.`,
				});
			}
		}
		if (errors.length) throw validationProblem(errors);
	}

	private async recordHistory(
		tx: Tx,
		p: Principal,
		ctx: RecordContext,
		recordId: string,
		operation: HistoryEntry['operation'],
		before: Record<string, unknown> | null,
		after: Record<string, unknown> | null,
		opts: CallOptions,
		changed = changedIds(before ?? {}, after ?? {}),
	): Promise<void> {
		await this.onTableChanged?.(p.workspaceId, p.environment, ctx.table.name);
		const changeId = newId('chg');
		await tx
			.insertInto('record_history')
			.values({
				workspace_id: p.workspaceId,
				environment: p.environment,
				id: changeId,
				record_id: recordId,
				table_id: ctx.table.id,
				principal: principalRef(p),
				channel: opts.channel ?? 'api',
				origin: opts.origin ?? null,
				operation,
				before: (before ? JSON.stringify(before) : null) as never,
				after: (after ? JSON.stringify(after) : null) as never,
				changed,
				trail_id: currentTrail()?.id ?? null,
			})
			.execute();
		// After-hooks run once it's saved (§9.3).
		const event =
			operation === 'create'
				? 'afterCreate'
				: operation === 'update'
					? 'afterUpdate'
					: operation === 'delete'
						? 'afterDelete'
						: undefined;
		for (const h of (ctx.recordType.hooks ?? []).filter((x) => x.event === event)) {
			const fn = ctx.snap.functions.get(h.function);
			currentTrail()?.step({
				block: `function:${h.function}`,
				layer: 'logic',
				kind: 'after',
				outcome: 'info',
				title: `${fn?.label ?? h.function} runs after saving`,
				detail: { event },
			});
		}
		await this.hooks?.changed(p.workspaceId, p.environment, ctx.table.name, [changeId]);
		await this.onChanges?.(p.workspaceId, p.environment, ctx.table.name, [changeId]);
		if (ctx.app) {
			await this.onRealtime?.(p.workspaceId, ctx.app.slug, {
				recordType: ctx.recordType.name,
				id: recordId,
				operation,
			});
		}
	}
}

function refList(v: unknown): { id: string }[] {
	if (v === null || v === undefined) return [];
	const list = Array.isArray(v) ? v : [v];
	return list
		.map((x) =>
			typeof x === 'string'
				? { id: x }
				: x && typeof x === 'object' && 'id' in x
					? { id: String((x as { id: unknown }).id) }
					: null,
		)
		.filter((x): x is { id: string } => x !== null);
}

function changedIds(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys].filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)).sort();
}

export function maskValue(v: unknown, mask: ResolvedField['mask'], workspaceId = 'sharable'): unknown {
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	if (mask === 'partial') return s.length <= 4 ? '••••' : `${'•'.repeat(Math.max(s.length - 4, 4))}${s.slice(-4)}`;
	if (mask === 'hash') {
		const digest = createHmac('sha256', `sharable-mask:${workspaceId}`).update(s).digest('hex').slice(0, 16);
		return `#${digest}`;
	}
	return '••••••';
}

/** A measure in words: "Number of deals" is the caller's; here, "Count", "Total amount". */
function measureLabel(fn: string, field?: string): string {
	const of = field ? ` ${field.toLowerCase()}` : '';
	switch (fn) {
		case 'count':
			return field ? `Count of${of}` : 'Count';
		case 'countDistinct':
			return `Different${of}`;
		case 'sum':
			return `Total${of}`;
		case 'avg':
			return `Average${of}`;
		case 'min':
			return `Lowest${of}`;
		case 'max':
			return `Highest${of}`;
	}
	return fn;
}

function isProblemErrorLike(e: unknown): e is ProblemError {
	return e instanceof ProblemError || (e instanceof Error && e.name === 'ProblemError' && 'problem' in e);
}

/** SQL aggregate expression for a rollup field over `records.values`. */
function rollupAggExpr(fn: 'count' | 'sum' | 'avg' | 'min' | 'max', field: FieldDef | undefined) {
	if (fn === 'count') {
		if (!field) return sql`count(*)`;
		const key = sql.lit(field.id);
		return sql`count(nullif(values ->> ${key}, ''))`;
	}
	const key = sql.lit((field as FieldDef).id);
	const expr = isNumeric((field as FieldDef).type)
		? sql`((values ->> ${key})::numeric)`
		: (field as FieldDef).type === 'datetime'
			? sql`((values ->> ${key})::timestamptz)`
			: sql`(nullif(values ->> ${key}, ''))`;
	switch (fn) {
		case 'sum':
			return sql`sum(${expr})`;
		case 'avg':
			return sql`avg(${expr})`;
		case 'min':
			return sql`min(${expr})`;
		case 'max':
			return sql`max(${expr})`;
	}
}

/** A record's title for its trail: the data type's title field, if it is one, else nothing. */
function titleOf(ctx: RecordContext, out: RecordOutput): string | undefined {
	const t = ctx.recordType.display.title;
	if ('field' in t) {
		const v = out[t.field];
		if (typeof v === 'string' || typeof v === 'number') return String(v).slice(0, 200);
	}
	return undefined;
}

/** Where a call came from, in words, for the first step of its trail. */
function surfaceWords(surface: string, p: Principal): string {
	const [kind, name] = [surface.split(':')[0], surface.split(':').slice(1).join(':')];
	if (kind === 'function') return `From the automation ${name}`;
	switch (name) {
		case 'web':
			return p.actor === 'public' ? 'From the app, not signed in' : 'From the app';
		case 'api':
			return 'Through the data API';
		case 'mcp':
			return 'From an AI assistant';
		case 'studio':
			return 'In the Studio';
		case 'pipeline':
			return 'From a data flow';
		case 'export':
			return 'For an export';
		case 'share':
			return 'From another workspace';
		default:
			return name.startsWith('form:') ? 'Sent from a form' : 'From the app';
	}
}

/** Declared data-plane default support across all canonical ValueSourceKind variants (ADR 0004). */
export const VALUE_SOURCE_CAPABILITIES: CapabilityMap<ValueSourceKind> = {
	literal: 'full',
	context: 'full',
	expression: 'full',
	template: 'full',
	generated: {
		level: 'unsupported',
		reason:
			'AI-generated defaults execute asynchronously via workflow/action AI steps, not synchronous create defaults.',
	},
};

function defaultContextValue(filterCtx: FilterContext, f: FieldDef, ref: 'currentUser' | 'today' | 'now'): unknown {
	if (ref === 'currentUser') return filterCtx.currentUser ? { id: filterCtx.currentUser } : null;
	if (ref === 'today') return filterCtx.today ?? null;
	const now = (filterCtx.now ?? new Date()).toISOString();
	return f.type === 'date' ? filterCtx.today : now;
}

/**
 * Fill unsent values on create: record type defaults (`literal`, `context`, `expression`, `template`), then table
 * defaults. Extracted as a pure helper so it is unit-tested across all `VALUE_SOURCE_KINDS` without Postgres.
 */
export function applyRecordDefaults(
	tableFields: FieldDef[],
	rtFields: Pick<RecordTypeField, 'field' | 'default'>[],
	filterCtx: FilterContext,
	timeZone: string,
	byName: Record<string, unknown>,
	sent: Record<string, unknown>,
): void {
	const defaults = new Map<string, ValueSource>();
	for (const rf of rtFields) if (rf.default) defaults.set(rf.field, rf.default);
	const pendingExpr: [FieldDef, Extract<ValueSource, { kind: 'expression' }>][] = [];
	const pendingTpl: [FieldDef, Extract<ValueSource, { kind: 'template' }>][] = [];
	for (const f of tableFields) {
		if (f.name in sent || (byName[f.name] !== null && byName[f.name] !== undefined)) continue;
		const src = defaults.get(f.name);
		if (!src) {
			if (f.defaultValue !== undefined) byName[f.name] = f.defaultValue;
			continue;
		}
		switch (src.kind) {
			case 'literal':
				byName[f.name] = src.value;
				break;
			case 'context':
				byName[f.name] = defaultContextValue(filterCtx, f, src.ref);
				break;
			case 'expression':
				pendingExpr.push([f, src]);
				break;
			case 'template':
				pendingTpl.push([f, src]);
				break;
			case 'generated':
				// Explicitly declared unsupported for synchronous create defaults in VALUE_SOURCE_CAPABILITIES.
				if (f.defaultValue !== undefined) byName[f.name] = f.defaultValue;
				break;
			default:
				assertNever(src, 'Unhandled ValueSource kind in applyRecordDefaults');
		}
	}
	// Expressions see the record with literal and context defaults applied.
	if (pendingExpr.length) {
		const vars = celVars(tableFields, byName, timeZone);
		for (const [f, src] of pendingExpr) {
			const v = evaluateIn('default', src.cel, vars, { now: filterCtx.now, timeZone });
			byName[f.name] = fromCelValue(f, v, timeZone);
		}
	}
	// Liquid templates see the record with literal, context, and expression defaults applied.
	if (pendingTpl.length) {
		for (const [f, src] of pendingTpl) {
			byName[f.name] = renderTemplate(src.template, byName, { timeZone });
		}
	}
}
