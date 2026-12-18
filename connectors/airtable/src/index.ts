/**
 * The Airtable connector (§10.9 "start from a spreadsheet"). OAuth with PKCE (Airtable requires it); bases and their
 * tables from the metadata API, each table an object, its fields by id (so renaming a field in Airtable keeps it);
 * reads with filters and sorts pushed down as Airtable formulas; writes ten records at a time.
 *
 * Syncs read what changed since the last one (`LAST_MODIFIED_TIME()`). Airtable doesn't report deletions, so once a
 * day a sync reads everything again, and the platform removes what is gone.
 */
import { createHash, createHmac } from 'node:crypto';
import {
	type CallContext,
	type CatalogField,
	type CatalogObject,
	type ChangesRequest,
	ConnectorError,
	type Credential,
	defineConnector,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from '@sharablework/connector-sdk';
import { type FieldType, type Filter, type FilterOp, toApiName } from '@sharablework/metadata';

const API = 'https://api.airtable.com/v0';
const SCOPES = ['data.records:read', 'data.records:write', 'schema.bases:read', 'user.email:read'];
const MAX_PAGE = 100;
/** Without a deletions feed, a sync reads everything again at least this often. */
const FULL_READ_MS = 24 * 60 * 60_000;

export interface AirtableConfig {
	clientId: string;
	clientSecret: string;
	/** Where people sign in; Airtable's, unless a fake for local use. */
	authUrl?: string;
}

interface AtField {
	id: string;
	name: string;
	type: string;
	description?: string;
	options?: {
		choices?: { name: string }[];
		precision?: number;
		linkedTableId?: string;
		prefersSingleRecordLink?: boolean;
		result?: { type: string };
	};
}
interface AtTable {
	id: string;
	name: string;
	description?: string;
	primaryFieldId: string;
	fields: AtField[];
}

async function airtable<T>(ctx: CallContext, path: string, init: RequestInit = {}): Promise<T> {
	const res = await ctx.fetch(`${API}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${ctx.credential.accessToken}`,
			'content-type': 'application/json',
			...(init.headers ?? {}),
		},
	});
	if (res.status === 401)
		throw new ConnectorError('credentials_expired', 'This Airtable connection needs to be connected again.');
	if (res.status === 429)
		throw new ConnectorError('rate_limited', 'Airtable asked Sharable to slow down.', { retryAfterSeconds: 30 });
	if (res.status === 404)
		throw new ConnectorError('not_found', 'That base or table is gone, or isn’t shared with this connection.');
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: { type?: string; message?: string } | string };
		const e = typeof body.error === 'string' ? { type: body.error } : body.error;
		throw new ConnectorError(
			res.status === 403 ? 'scope_required' : res.status === 422 ? 'bad_request' : 'vendor_error',
			e?.message ?? e?.type ?? `Airtable answered ${res.status}.`,
		);
	}
	return (await res.json()) as T;
}

function parseObject(object: string): { base: string; table: string } {
	const m = /^(app[A-Za-z0-9]+)\/(tbl[A-Za-z0-9]+)$/.exec(object);
	if (!m) throw new ConnectorError('bad_request', `'${object}' isn't an Airtable table.`);
	return { base: m[1], table: m[2] };
}

async function schema(ctx: CallContext, object: string): Promise<AtTable> {
	const { base, table } = parseObject(object);
	const r = await airtable<{ tables: AtTable[] }>(ctx, `/meta/bases/${base}/tables`);
	const t = r.tables.find((x) => x.id === table);
	if (!t) throw new ConnectorError('not_found', 'That table is no longer in the base.');
	return t;
}

/** Airtable field types in the uniform model; undefined when there is no good match yet. */
function typeOf(f: AtField): { type: FieldType; readOnly?: boolean } | undefined {
	switch (f.type) {
		case 'singleLineText':
			return { type: 'text' };
		case 'multilineText':
			return { type: 'longText' };
		case 'richText':
			return { type: 'longText' };
		case 'email':
			return { type: 'email' };
		case 'url':
			return { type: 'url' };
		case 'phoneNumber':
			return { type: 'phone' };
		case 'number':
		case 'rating':
		case 'duration':
			return { type: 'number' };
		case 'percent':
			return { type: 'percent' };
		case 'currency':
			return { type: 'currency' };
		case 'checkbox':
			return { type: 'boolean' };
		case 'date':
			return { type: 'date' };
		case 'dateTime':
			return { type: 'datetime' };
		case 'singleSelect':
			return { type: 'select' };
		case 'multipleSelects':
			return { type: 'multiSelect' };
		case 'multipleRecordLinks':
			return { type: 'reference' };
		case 'autoNumber':
		case 'count':
			return { type: 'number', readOnly: true };
		case 'createdTime':
		case 'lastModifiedTime':
			return { type: 'datetime', readOnly: true };
		case 'formula':
		case 'rollup': {
			const r = f.options?.result?.type;
			const inner = r ? typeOf({ ...f, type: r }) : undefined;
			return { type: inner && inner.type !== 'reference' ? inner.type : 'text', readOnly: true };
		}
		default:
			return undefined;
	}
}

const FILTER_OPS: Partial<Record<FieldType, FilterOp[]>> = {
	text: ['eq', 'neq', 'contains', 'startsWith', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
	longText: ['contains', 'isEmpty', 'isNotEmpty'],
	email: ['eq', 'neq', 'contains', 'in', 'isEmpty', 'isNotEmpty'],
	url: ['eq', 'neq', 'contains', 'isEmpty', 'isNotEmpty'],
	phone: ['eq', 'neq', 'contains', 'isEmpty', 'isNotEmpty'],
	number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
	currency: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'isEmpty', 'isNotEmpty'],
	percent: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'isEmpty', 'isNotEmpty'],
	date: ['eq', 'gt', 'gte', 'lt', 'lte', 'between', 'lastDays', 'nextDays', 'isEmpty', 'isNotEmpty'],
	datetime: ['gt', 'gte', 'lt', 'lte', 'between', 'lastDays', 'nextDays', 'isEmpty', 'isNotEmpty'],
	boolean: ['eq', 'neq'],
	select: ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
	multiSelect: ['contains', 'isEmpty', 'isNotEmpty'],
	reference: ['isEmpty', 'isNotEmpty'],
};

function describeTable(object: string, t: AtTable, baseName?: string): CatalogObject {
	const names = new Set<string>();
	const fields: CatalogField[] = [];
	const unsupportedFields: { name: string; type: string }[] = [];
	for (const f of t.fields) {
		const m = typeOf(f);
		if (!m) {
			unsupportedFields.push({ name: f.name, type: f.type });
			continue;
		}
		let name = toApiName(f.name) || 'field';
		for (let i = 2; names.has(name); i++) name = `${toApiName(f.name)}_${i}`;
		names.add(name);
		const { base } = parseObject(object);
		fields.push({
			name,
			label: f.name,
			...(f.description ? { description: f.description } : {}),
			type: m.type,
			...(f.options?.choices?.length
				? { options: f.options.choices.map((c) => ({ value: c.name, label: c.name })) }
				: {}),
			...(m.type === 'reference' && f.options?.linkedTableId
				? {
						reference: {
							targets: [`${base}/${f.options.linkedTableId}`],
							cardinality: f.options.prefersSingleRecordLink ? ('one' as const) : ('many' as const),
						},
					}
				: {}),
			...((m.type === 'number' || m.type === 'currency') && f.options?.precision !== undefined
				? { constraints: { scale: f.options.precision } }
				: {}),
			required: false,
			createable: !m.readOnly,
			updateable: !m.readOnly,
			...(f.id === t.primaryFieldId
				? { role: 'title' as const }
				: f.type === 'createdTime'
					? { role: 'createdAt' as const }
					: f.type === 'lastModifiedTime'
						? { role: 'updatedAt' as const }
						: {}),
			capabilities: {
				filter: FILTER_OPS[m.type] ?? [],
				sort: m.type !== 'reference' && m.type !== 'multiSelect',
				search: f.id === t.primaryFieldId,
				aggregate: false,
			},
			source: { connector: 'airtable', nativeName: f.id, nativeType: f.type },
		} as CatalogField);
	}
	return {
		name: object,
		label: t.name,
		pluralLabel: t.name,
		...(t.description || baseName
			? { description: t.description ?? `A table in the Airtable base "${baseName}".` }
			: {}),
		capabilities: { create: true, update: true, delete: true, query: true, aggregate: false },
		fields,
		...(unsupportedFields.length ? { unsupportedFields } : {}),
	};
}

// -----------------------------------------------------------------------------------------------
// Filters as Airtable formulas
// -----------------------------------------------------------------------------------------------

const str = (v: unknown) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const lit = (v: unknown) =>
	typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE()' : 'FALSE()') : str(v);

/** An Airtable formula for a filter on native field ids; refuses fields and operators it can't push down. */
export function formula(filter: Filter, t: AtTable): string {
	const byId = new Map(t.fields.map((f) => [f.id, f]));
	const walk = (f: Filter): string => {
		if ('and' in f) return `AND(${f.and.map(walk).join(', ')})`;
		if ('or' in f) return `OR(${f.or.map(walk).join(', ')})`;
		if ('not' in f) return `NOT(${walk(f.not)})`;
		const field = byId.get(f.field);
		if (!field) throw new ConnectorError('bad_request', `The table has no field '${f.field}'.`, { fields: [f.field] });
		const type = typeOf(field)?.type ?? 'text';
		if (!(FILTER_OPS[type] ?? []).includes(f.op))
			throw new ConnectorError('bad_request', `Airtable can't filter '${field.name}' with ${f.op}.`, {
				fields: [f.field],
			});
		const ref = `{${field.name.replace(/}/g, '\\}')}}`;
		const v = f.value as unknown;
		const date = type === 'date' || type === 'datetime';
		const cmp = (op: string, x: unknown) =>
			date
				? op === '>'
					? `IS_AFTER(${ref}, ${str(x)})`
					: op === '<'
						? `IS_BEFORE(${ref}, ${str(x)})`
						: op === '>='
							? `NOT(IS_BEFORE(${ref}, ${str(x)}))`
							: op === '<='
								? `NOT(IS_AFTER(${ref}, ${str(x)}))`
								: `IS_SAME(${ref}, ${str(x)}, 'day')`
				: `${ref} ${op} ${lit(x)}`;
		switch (f.op) {
			case 'eq':
				return type === 'boolean' ? (v ? ref : `NOT(${ref})`) : cmp('=', v);
			case 'neq':
				return type === 'boolean' ? (v ? `NOT(${ref})` : ref) : `NOT(${cmp('=', v)})`;
			case 'gt':
				return cmp('>', v);
			case 'gte':
				return cmp('>=', v);
			case 'lt':
				return cmp('<', v);
			case 'lte':
				return cmp('<=', v);
			case 'between': {
				const [a, b] = v as unknown[];
				return `AND(${cmp('>=', a)}, ${cmp('<=', b)})`;
			}
			case 'contains':
				return `FIND(LOWER(${str(v)}), LOWER(${ref} & ''))`;
			case 'startsWith':
				return `LEFT(LOWER(${ref} & ''), ${String(v).length}) = LOWER(${str(v)})`;
			case 'in':
				return `OR(${(v as unknown[]).map((x) => cmp('=', x)).join(', ')})`;
			case 'notIn':
				return `NOT(OR(${(v as unknown[]).map((x) => cmp('=', x)).join(', ')}))`;
			case 'isEmpty':
				return `LEN(${ref} & '') = 0`;
			case 'isNotEmpty':
				return `LEN(${ref} & '') > 0`;
			case 'lastDays': {
				const days = Math.trunc(Number(v));
				if (!Number.isFinite(days) || days < 0 || days > 36_500)
					throw new ConnectorError('bad_request', 'lastDays must be a valid number of days.');
				return `AND(IS_AFTER(${ref}, DATEADD(TODAY(), -${days}, 'days')), NOT(IS_AFTER(${ref}, NOW())))`;
			}
			case 'nextDays': {
				const days = Math.trunc(Number(v));
				if (!Number.isFinite(days) || days < 0 || days > 36_500)
					throw new ConnectorError('bad_request', 'nextDays must be a valid number of days.');
				return `AND(NOT(IS_BEFORE(${ref}, TODAY())), IS_BEFORE(${ref}, DATEADD(TODAY(), ${days + 1}, 'days')))`;
			}
		}
		throw new ConnectorError('bad_request', `Airtable can't filter with ${f.op}.`);
	};
	return walk(filter);
}

/** Airtable values in the uniform model. */
function fromAirtable(v: unknown, f: AtField): unknown {
	if (v === undefined || v === null) return null;
	const t = typeOf(f)?.type;
	if (t === 'reference' && Array.isArray(v)) {
		const refs = (v as string[]).map((id) => ({ id }));
		return f.options?.prefersSingleRecordLink ? (refs[0] ?? null) : refs;
	}
	return v;
}

function toAirtable(v: unknown, f: AtField): unknown {
	if (v === null || v === undefined) return null;
	if (typeOf(f)?.type === 'reference') {
		const list = Array.isArray(v) ? v : [v];
		return list.map((x) => (x && typeof x === 'object' && 'id' in x ? String((x as { id: unknown }).id) : String(x)));
	}
	return v;
}

function records(
	rows: { id: string; fields: Record<string, unknown> }[],
	t: AtTable,
	fields: string[],
): VendorRecord[] {
	const byId = new Map(t.fields.map((f) => [f.id, f]));
	return rows.map((r) => ({
		id: r.id,
		values: Object.fromEntries(
			fields.map((id) => [id, byId.get(id) ? fromAirtable(r.fields[id], byId.get(id) as AtField) : null]),
		),
	}));
}

async function list(
	ctx: CallContext,
	object: string,
	t: AtTable,
	p: {
		fields: string[];
		pageSize: number;
		offset?: string;
		formula?: string;
		sort?: { field: string; direction: string }[];
	},
) {
	const { base, table } = parseObject(object);
	const q = new URLSearchParams({
		pageSize: String(Math.min(Math.max(p.pageSize, 1), MAX_PAGE)),
		returnFieldsByFieldId: 'true',
	});
	for (const f of p.fields) q.append('fields[]', f);
	if (p.offset) q.set('offset', p.offset);
	if (p.formula) q.set('filterByFormula', p.formula);
	for (const [i, s] of (p.sort ?? []).entries()) {
		q.set(`sort[${i}][field]`, s.field);
		q.set(`sort[${i}][direction]`, s.direction);
	}
	const r = await airtable<{ records: { id: string; fields: Record<string, unknown> }[]; offset?: string }>(
		ctx,
		`/${base}/${table}?${q}`,
	);
	return { items: records(r.records, t, p.fields), offset: r.offset };
}

function checkFields(t: AtTable, ids: string[]): void {
	const known = new Set(t.fields.map((f) => f.id));
	const unknown = ids.filter((id) => !known.has(id));
	if (unknown.length)
		throw new ConnectorError('bad_request', `The table has no field ${unknown.join(', ')}.`, { fields: unknown });
}

async function query(ctx: CallContext, req: QueryRequest) {
	const t = await schema(ctx, req.object);
	checkFields(t, req.fields);
	const parts = [req.filter ? formula(req.filter, t) : ''];
	if (req.search) {
		const primary = t.fields.find((f) => f.id === t.primaryFieldId) as AtField;
		const safeField = primary.name.replace(/\\/g, '\\\\').replace(/\}/g, '\\}');
		parts.push(`FIND(LOWER(${str(req.search)}), LOWER({${safeField}} & ''))`);
	}
	const f = parts.filter(Boolean);
	const r = await list(ctx, req.object, t, {
		fields: req.fields,
		pageSize: req.pageSize,
		...(req.cursor ? { offset: req.cursor } : {}),
		...(f.length ? { formula: f.length > 1 ? `AND(${f.join(', ')})` : f[0] } : {}),
		...(req.sort?.length ? { sort: req.sort } : {}),
	});
	return {
		items: r.items,
		pagination: {
			hasMore: Boolean(r.offset),
			pageSize: Math.min(req.pageSize, MAX_PAGE),
			...(r.offset ? { cursor: r.offset } : {}),
		},
	};
}

const encodeCursor = (c: Record<string, unknown>) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decodeCursor = <T>(c?: string): T => (c ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : {}) as T;

/** Airtable's whole-request answers as per-record results (ten at a time). */
async function batched<T extends { ref: string }>(
	items: T[],
	send: (chunk: T[]) => Promise<string[]>,
): Promise<WriteResult[]> {
	const out: WriteResult[] = [];
	for (let i = 0; i < items.length; i += 10) {
		const chunk = items.slice(i, i + 10);
		try {
			const ids = await send(chunk);
			for (const [j, c] of chunk.entries()) out.push({ ref: c.ref, ok: true, id: ids[j] });
		} catch (e) {
			const message = e instanceof Error ? e.message : 'Airtable didn’t accept the change.';
			for (const c of chunk) out.push({ ref: c.ref, ok: false, error: { message } });
		}
	}
	return out;
}

export function airtableConnector(config: AirtableConfig) {
	const auth = (config.authUrl ?? 'https://airtable.com').replace(/\/$/, '');
	// PKCE: the verifier is derived from the sign-in's state with the client secret, so nothing extra is stored.
	const verifier = (state: string) => createHmac('sha256', config.clientSecret).update(state).digest('base64url');
	const challenge = (state: string) => createHash('sha256').update(verifier(state)).digest('base64url');
	const token = async (fetchImpl: typeof fetch, form: Record<string, string>): Promise<Credential> => {
		const res = await fetchImpl('https://airtable.com/oauth2/v1/token', {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
			},
			body: new URLSearchParams(form),
		});
		const body = (await res.json()) as {
			access_token?: string;
			refresh_token?: string;
			expires_in?: number;
			error?: string;
			error_description?: string;
		};
		if (!res.ok || !body.access_token)
			throw new ConnectorError(
				body.error === 'invalid_grant' ? 'credentials_expired' : 'bad_request',
				body.error_description ?? body.error ?? 'Airtable refused the sign-in.',
			);
		return {
			accessToken: body.access_token,
			...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
			expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000).toISOString(),
		};
	};

	return defineConnector({
		manifest: {
			name: 'airtable',
			label: 'Airtable',
			contractVersion: '1',
			auth: { kind: 'oauth2', scopes: SCOPES },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				changes: 'cursor',
				create: true,
				update: true,
				delete: true,
				webhooks: false,
				actions: false,
			},
			classificationHints: false,
			limits: { maxPageSize: MAX_PAGE, maxBatchWrite: 10 },
			adminSetup: {
				blockedErrors: ['access_denied_by_admin', 'integration_not_allowed'],
				instructions:
					'Your Airtable Enterprise account only lets integrations an admin allows connect. In the **Admin panel**, open **Settings → Integrations**, and allow Sharable (or turn off the restriction for third-party integrations). Then people can connect.',
			},
		},
		auth: {
			authorizeUrl: ({ redirectUri, state }) =>
				`${auth}/oauth2/v1/authorize?${new URLSearchParams({
					client_id: config.clientId,
					redirect_uri: redirectUri,
					response_type: 'code',
					scope: SCOPES.join(' '),
					state,
					code_challenge: challenge(state),
					code_challenge_method: 'S256',
				})}`,
			exchange: (p, fetchImpl) =>
				token(fetchImpl, {
					grant_type: 'authorization_code',
					code: p.code,
					redirect_uri: p.redirectUri,
					code_verifier: verifier(p.state ?? ''),
				}),
			refresh: async (credential, fetchImpl) => {
				if (!credential.refreshToken)
					throw new ConnectorError('credentials_expired', 'This Airtable connection needs to be connected again.');
				// Airtable hands out a new refresh token each time; the old one stops working.
				const next = await token(fetchImpl, { grant_type: 'refresh_token', refresh_token: credential.refreshToken });
				return { ...credential, ...next };
			},
			check: async (ctx) => {
				const r = await airtable<{ id: string; email?: string }>(ctx, '/meta/whoami');
				return { status: 'ok', account: r.email ?? r.id };
			},
		},
		async catalog(ctx, req) {
			if (req.object) return { objects: [describeTable(req.object, await schema(ctx, req.object))] };
			const bases = await airtable<{ bases: { id: string; name: string }[] }>(ctx, '/meta/bases');
			const all = await Promise.all(
				bases.bases.map((b) =>
					airtable<{ tables: AtTable[] }>(ctx, `/meta/bases/${b.id}/tables`).then((r) => ({ b, tables: r.tables })),
				),
			);
			return {
				objects: all.flatMap(({ b, tables }) =>
					tables.map((t) => ({
						name: `${b.id}/${t.id}`,
						label: t.name,
						pluralLabel: t.name,
						description: `In the base "${b.name}".`,
						capabilities: { create: true, update: true, delete: true, query: true, aggregate: false },
					})),
				),
			};
		},
		records: {
			query,
			async get(ctx, req) {
				const t = await schema(ctx, req.object);
				checkFields(t, req.fields);
				const out: VendorRecord[] = [];
				for (let i = 0; i < req.ids.length; i += 50) {
					const ids = req.ids.slice(i, i + 50);
					let offset: string | undefined;
					do {
						const r = await list(ctx, req.object, t, {
							fields: req.fields,
							pageSize: MAX_PAGE,
							formula: `OR(${ids.map((id) => `RECORD_ID() = ${str(id)}`).join(', ')})`,
							...(offset ? { offset } : {}),
						});
						out.push(...r.items);
						offset = r.offset;
					} while (offset);
				}
				return out;
			},
			async changes(ctx, req: ChangesRequest) {
				const t = await schema(ctx, req.object);
				checkFields(t, req.fields);
				const c = decodeCursor<{ s?: string; f?: string; o?: string; at?: string; since?: string }>(req.cursor);
				const now = new Date().toISOString();
				// Once a day, everything again: the only way to see what was deleted.
				if (req.cursor && !c.o && c.f && Date.now() - Date.parse(c.f) > FULL_READ_MS)
					return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
				const full = !req.cursor || (Boolean(c.o) && !c.since);
				const at = c.at ?? now;
				const since = c.o ? c.since : c.s;
				const r = await list(ctx, req.object, t, {
					fields: req.fields,
					pageSize: req.pageSize,
					...(c.o ? { offset: c.o } : {}),
					...(!full && since ? { formula: `IS_AFTER(LAST_MODIFIED_TIME(), ${str(since)})` } : {}),
				});
				const fullAt = full ? at : (c.f ?? at);
				return {
					items: r.items,
					deletedIds: [],
					cursor: encodeCursor(
						r.offset ? { o: r.offset, at, f: fullAt, ...(since && !full ? { since } : {}) } : { s: at, f: fullAt },
					),
					hasMore: Boolean(r.offset),
				};
			},
			async create(ctx, req) {
				const t = await schema(ctx, req.object);
				const byId = new Map(t.fields.map((f) => [f.id, f]));
				const { base, table } = parseObject(req.object);
				return batched(
					req.records.map((r) => ({ ref: r.clientId, values: r.values })),
					async (chunk) => {
						for (const c of chunk) checkFields(t, Object.keys(c.values));
						const res = await airtable<{ records: { id: string }[] }>(ctx, `/${base}/${table}`, {
							method: 'POST',
							body: JSON.stringify({
								typecast: true,
								records: chunk.map((c) => ({
									fields: Object.fromEntries(
										Object.entries(c.values).map(([k, v]) => [k, toAirtable(v, byId.get(k) as AtField)]),
									),
								})),
							}),
						});
						return res.records.map((x) => x.id);
					},
				);
			},
			async update(ctx, req) {
				const t = await schema(ctx, req.object);
				const byId = new Map(t.fields.map((f) => [f.id, f]));
				const { base, table } = parseObject(req.object);
				return batched(
					req.records.map((r) => ({ ref: r.id, id: r.id, values: r.values })),
					async (chunk) => {
						for (const c of chunk) checkFields(t, Object.keys(c.values));
						const res = await airtable<{ records: { id: string }[] }>(ctx, `/${base}/${table}`, {
							method: 'PATCH',
							body: JSON.stringify({
								typecast: true,
								records: chunk.map((c) => ({
									id: c.id,
									fields: Object.fromEntries(
										Object.entries(c.values).map(([k, v]) => [k, toAirtable(v, byId.get(k) as AtField)]),
									),
								})),
							}),
						});
						return res.records.map((x) => x.id);
					},
				);
			},
			async delete(ctx, req) {
				const { base, table } = parseObject(req.object);
				return batched(
					req.ids.map((id) => ({ ref: id })),
					async (chunk) => {
						const q = new URLSearchParams();
						for (const c of chunk) q.append('records[]', c.ref);
						const res = await airtable<{ records: { id: string; deleted: boolean }[] }>(ctx, `/${base}/${table}?${q}`, {
							method: 'DELETE',
						});
						return res.records.map((x) => x.id);
					},
				);
			},
		},
	});
}
