/**
 * The Salesforce connector (§4.7). OAuth 2.0 web-server flow; catalog from describe; live reads as SOQL with keyset
 * paging; summaries as SOQL GROUP BY, so a dashboard on live Salesforce data shows numbers at once; writes through the
 * sObject Collections API with per-record results.
 */
import {
	type AggregateRequest,
	type AggregateRow,
	type CallContext,
	type ChangesPage,
	type ChangesRequest,
	type Connector,
	ConnectorError,
	type Credential,
	defineConnector,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from '@sharablework/connector-sdk';
import { describeObject, listedObjects, type SfDescribe, type SfGlobalObject } from './describe.ts';
import { type FieldTypes, literal, orderBy, quote, select, where } from './soql.ts';

export const API_VERSION = 'v62.0';
const MAX_PAGE = 200;
/** Sync pages stay under SOQL's 2,000-row batch, so one call is one page. */
const MAX_SYNC_PAGE = 1000;
/** Salesforce keeps deleted records for 15 days and answers getDeleted for 30: older cursors read everything again. */
const DELETED_WINDOW_MS = 14 * 24 * 60 * 60_000;

export interface SalesforceConfig {
	clientId: string;
	clientSecret: string;
	/** https://login.salesforce.com, https://test.salesforce.com, or a My Domain. */
	loginUrl?: string;
}

// Describes change rarely; a few minutes in memory saves a call per read. Nothing is stored on disk.
const DESCRIBE_TTL_MS = 5 * 60_000;
const describes = new Map<string, { at: number; d: SfDescribe }>();

function instance(c: Credential): string {
	const url = c.instanceUrl;
	if (typeof url !== 'string' || !url.startsWith('https://'))
		throw new ConnectorError('credentials_expired', 'This Salesforce connection needs to be connected again.');
	return url.replace(/\/$/, '');
}

async function sf<T>(ctx: CallContext, path: string, init: RequestInit = {}): Promise<T> {
	if (!ctx.credential.accessToken)
		throw new ConnectorError('credentials_expired', 'This Salesforce connection needs to be connected again.');
	const res = await ctx.fetch(`${instance(ctx.credential)}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${ctx.credential.accessToken}`,
			accept: 'application/json',
			...(init.body ? { 'content-type': 'application/json' } : {}),
			...(init.headers ?? {}),
		},
	});
	if (res.status === 204) return undefined as T;
	const text = await res.text();
	const body = text ? JSON.parse(text) : undefined;
	if (res.ok) return body as T;
	const err = (Array.isArray(body) ? body[0] : body) as { errorCode?: string; message?: string } | undefined;
	const code = err?.errorCode ?? '';
	const message = err?.message ?? `Salesforce answered ${res.status}.`;
	if (res.status === 401 || code === 'INVALID_SESSION_ID')
		throw new ConnectorError('credentials_expired', 'This Salesforce connection needs to be connected again.');
	if (code === 'REQUEST_LIMIT_EXCEEDED' || res.status === 429)
		throw new ConnectorError('rate_limited', 'Salesforce asked us to slow down. Try again in a minute.');
	if (res.status === 404 || code === 'NOT_FOUND' || code === 'INVALID_TYPE')
		throw new ConnectorError('not_found', message);
	if (res.status === 403) throw new ConnectorError('scope_required', message);
	if (res.status === 400) throw new ConnectorError('bad_request', message);
	throw new ConnectorError('vendor_error', message);
}

/** An object's fields: from memory for a few minutes, or (`fresh`, the catalog) from Salesforce. */
async function describe(ctx: CallContext, object: string, fresh = false): Promise<SfDescribe> {
	if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(object))
		throw new ConnectorError('bad_request', `'${object}' is not an object name.`);
	const key = `${instance(ctx.credential)}|${object}`;
	const hit = describes.get(key);
	if (hit && !fresh && Date.now() - hit.at < DESCRIBE_TTL_MS) return hit.d;
	const d = await sf<SfDescribe>(ctx, `/services/data/${API_VERSION}/sobjects/${object}/describe`);
	describes.set(key, { at: Date.now(), d });
	return d;
}

function typesOf(d: SfDescribe): FieldTypes {
	return new Map(d.fields.map((f) => [f.name, f.type]));
}

async function soql<T>(ctx: CallContext, q: string): Promise<{ records: T[]; done: boolean; totalSize: number }> {
	return sf(ctx, `/services/data/${API_VERSION}/query?q=${encodeURIComponent(q)}`);
}

/** A Salesforce row → uniform values: links as {id}, multi-picklists as lists. */
function decode(d: SfDescribe, row: Record<string, unknown>, fields: string[]): VendorRecord {
	const byName = new Map(d.fields.map((f) => [f.name, f]));
	const values: Record<string, unknown> = {};
	for (const name of fields) {
		const f = byName.get(name);
		if (!f) continue;
		const v = row[name];
		if (v === null || v === undefined) values[name] = null;
		else if (f.type === 'reference') values[name] = { id: String(v) };
		else if (f.type === 'multipicklist') values[name] = String(v).split(';').filter(Boolean);
		else values[name] = v;
	}
	return { id: String(row.Id), values };
}

/** Uniform values → a Salesforce body: links by id, lists joined. Fields it can't write are reported, not sent. */
function encode(d: SfDescribe, values: Record<string, unknown>, mode: 'create' | 'update') {
	const byName = new Map(d.fields.map((f) => [f.name, f]));
	const out: Record<string, unknown> = {};
	const warnings: string[] = [];
	for (const [name, v] of Object.entries(values)) {
		const f = byName.get(name);
		if (!f) throw new ConnectorError('bad_request', `There is no field '${name}'.`, { fields: [name] });
		if (!(mode === 'create' ? f.createable : f.updateable)) {
			warnings.push(
				`'${f.label}' can't be ${mode === 'create' ? 'set' : 'changed'} in Salesforce, so it was left out.`,
			);
			continue;
		}
		if (v && typeof v === 'object' && !Array.isArray(v) && 'id' in v) out[name] = (v as { id: unknown }).id;
		else if (Array.isArray(v)) out[name] = v.join(';');
		else out[name] = v;
	}
	return { out, warnings };
}

type Cursor = { after?: string; offset?: number };
const readCursor = <T = Cursor>(c?: string): T =>
	(c ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : {}) as T;
const writeCursor = (c: Cursor | SyncCursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

async function query(ctx: CallContext, req: QueryRequest) {
	const d = await describe(ctx, req.object);
	const types = typesOf(d);
	const size = Math.min(Math.max(req.pageSize, 1), MAX_PAGE);
	const cursor = readCursor(req.cursor);
	const conditions = [where(req.filter, types)];
	if (req.search) {
		const nameField = d.fields.find((f) => (f as { nameField?: boolean }).nameField)?.name ?? 'Name';
		if (types.has(nameField))
			conditions.push(`${nameField} LIKE ${quote(`%${req.search.replace(/[%_\\]/g, '\\$&')}%`)}`);
	}
	// Keyset paging on Id when the order is Id's; otherwise the order asked for, with OFFSET (Salesforce allows 2,000).
	const keyset = !req.sort?.length;
	if (keyset && cursor.after) conditions.push(`Id > ${quote(cursor.after)}`);
	const whereClause = conditions.filter(Boolean).join(' AND ');
	const order = keyset ? 'Id ASC' : `${orderBy(req.sort, types)}, Id ASC`;
	const offset = keyset ? 0 : (cursor.offset ?? 0);
	if (offset > 2000) throw new ConnectorError('bad_request', 'Salesforce reads at most 2,000 records in this order.');
	const fields = select(req.fields, types);
	const q = `SELECT ${fields} FROM ${req.object}${whereClause ? ` WHERE ${whereClause}` : ''} ORDER BY ${order} LIMIT ${size + 1}${offset ? ` OFFSET ${offset}` : ''}`;
	const r = await soql<Record<string, unknown>>(ctx, q);
	const rows = r.records.slice(0, size);
	const hasMore = r.records.length > size;
	const items = rows.map((row) => decode(d, row, req.fields));
	const last = rows.at(-1);
	const warnings = req.fields.filter((f) => !types.has(f)).map((f) => `Salesforce has no field '${f}'.`);
	return {
		items,
		pagination: {
			hasMore,
			...(hasMore ? { cursor: writeCursor(keyset ? { after: String(last?.Id) } : { offset: offset + size }) } : {}),
			pageSize: size,
		},
		...(warnings.length ? { metadata: { warnings } } : {}),
	};
}

const FNS: Record<string, string> = {
	count: 'COUNT',
	countDistinct: 'COUNT_DISTINCT',
	sum: 'SUM',
	avg: 'AVG',
	min: 'MIN',
	max: 'MAX',
};

async function aggregate(ctx: CallContext, req: AggregateRequest): Promise<AggregateRow[]> {
	const d = await describe(ctx, req.object);
	const types = typesOf(d);
	const need = (name: string) => {
		if (!types.has(name)) throw new ConnectorError('bad_request', `There is no field '${name}'.`, { fields: [name] });
		return name;
	};
	// Each group is one or more SOQL expressions; date buckets combine calendar functions into a YYYY-MM-DD start.
	const groups = req.groupBy.map((g, i) => {
		const f = need(g.field);
		const dt = types.get(f) === 'datetime';
		const day = dt ? `DAY_ONLY(${f})` : f;
		switch (g.bucket) {
			case 'year':
				return { i, exprs: [`CALENDAR_YEAR(${f})`], build: (y: number) => `${y}-01-01` };
			case 'quarter':
				return {
					i,
					exprs: [`CALENDAR_YEAR(${f})`, `CALENDAR_QUARTER(${f})`],
					build: (y: number, q: number) => `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`,
				};
			case 'month':
				return {
					i,
					exprs: [`CALENDAR_YEAR(${f})`, `CALENDAR_MONTH(${f})`],
					build: (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`,
				};
			case 'week':
			case 'day':
				// Weeks are made from days here: Salesforce's week functions don't give a start date.
				return { i, exprs: [day], build: (v: string) => v, week: g.bucket === 'week' };
			default:
				return { i, exprs: [f], build: (v: unknown) => v };
		}
	});
	const aliases: string[] = [];
	const selectParts: string[] = [];
	const groupParts: string[] = [];
	for (const g of groups)
		g.exprs.forEach((e, j) => {
			const alias = `g${g.i}_${j}`;
			aliases.push(alias);
			selectParts.push(`${e} ${alias}`);
			groupParts.push(e);
		});
	req.measures.forEach((m, i) => {
		const fn = FNS[m.fn];
		const arg = m.field ? need(m.field) : 'Id';
		selectParts.push(`${fn}(${arg}) m${i}`);
	});
	const w = where(req.filter, types);
	const q = `SELECT ${selectParts.join(', ')} FROM ${req.object}${w ? ` WHERE ${w}` : ''}${groupParts.length ? ` GROUP BY ${groupParts.join(', ')}` : ''}${req.limit ? ` LIMIT ${Math.min(req.limit, 2000)}` : ''}`;
	const r = await soql<Record<string, unknown>>(ctx, q);
	const rows = r.records.map((rec) => {
		const out: AggregateRow = {};
		for (const g of groups) {
			const parts = g.exprs.map((_, j) => rec[`g${g.i}_${j}`]);
			const field = req.groupBy[g.i].field;
			if (parts.some((p) => p === null || p === undefined)) out[field] = null;
			else {
				let v = (g.build as (...a: unknown[]) => unknown)(...parts);
				if (g.week && typeof v === 'string') v = weekStart(v);
				out[field] = v;
			}
		}
		req.measures.forEach((m, i) => {
			const v = rec[`m${i}`];
			out[m.name] = v === null || v === undefined ? null : Number(v);
		});
		return out;
	});
	// Weeks from days: add up the days of each week.
	const merged = groups.some((g) => g.week) ? mergeRows(rows, req) : rows;
	return sortRows(merged, req);
}

function weekStart(day: string): string {
	const d = new Date(`${day}T00:00:00Z`);
	const dow = (d.getUTCDay() + 6) % 7; // Monday first, like Postgres date_trunc('week')
	d.setUTCDate(d.getUTCDate() - dow);
	return d.toISOString().slice(0, 10);
}

function mergeRows(rows: AggregateRow[], req: AggregateRequest): AggregateRow[] {
	const byKey = new Map<string, AggregateRow>();
	for (const r of rows) {
		const key = JSON.stringify(req.groupBy.map((g) => r[g.field]));
		const prev = byKey.get(key);
		if (!prev) {
			byKey.set(key, { ...r });
			continue;
		}
		for (const m of req.measures) {
			const a = prev[m.name] as number | null;
			const b = r[m.name] as number | null;
			if (m.fn === 'min') prev[m.name] = a === null ? b : b === null ? a : Math.min(a, b);
			else if (m.fn === 'max') prev[m.name] = a === null ? b : b === null ? a : Math.max(a, b);
			else if (m.fn === 'avg')
				prev[m.name] = null; // can't be combined from daily averages
			else prev[m.name] = (a ?? 0) + (b ?? 0);
		}
	}
	return [...byKey.values()];
}

function sortRows(rows: AggregateRow[], req: AggregateRequest): AggregateRow[] {
	const sort = req.sort?.length ? req.sort : req.groupBy.map((g) => ({ field: g.field, direction: 'asc' as const }));
	return [...rows].sort((a, b) => {
		for (const s of sort) {
			const x = a[s.field];
			const y = b[s.field];
			if (x === y) continue;
			if (x === null || x === undefined) return 1;
			if (y === null || y === undefined) return -1;
			const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
			return s.direction === 'desc' ? -c : c;
		}
		return 0;
	});
}

async function get(ctx: CallContext, req: { object: string; ids: string[]; fields: string[] }) {
	if (!req.ids.length) return [];
	const d = await describe(ctx, req.object);
	const types = typesOf(d);
	const ids = req.ids.map((id) => literal(types, 'Id', id)).join(', ');
	const r = await soql<Record<string, unknown>>(
		ctx,
		`SELECT ${select(req.fields, types)} FROM ${req.object} WHERE Id IN (${ids})`,
	);
	return r.records.map((row) => decode(d, row, req.fields));
}

/** Where a sync carries on from: the last change seen (time, then id), and when deletions were last read up to. */
type SyncCursor = { m?: string; i?: string; d: string; more?: boolean };

/** Salesforce's `2026-12-01T10:00:00.000+0000` as SOQL's date-time literal (UTC, ISO). */
function isoInstant(v: unknown): string {
	return new Date(String(v).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString();
}

/**
 * Changes since the cursor, on SystemModstamp then Id (so records changed in the same instant are never skipped),
 * and deletions from getDeleted once a full read is done. A first read has no cursor and reads every record.
 */
async function changes(ctx: CallContext, req: ChangesRequest): Promise<ChangesPage> {
	const d = await describe(ctx, req.object);
	const types = typesOf(d);
	if (!types.has('SystemModstamp'))
		throw new ConnectorError(
			'bad_request',
			`${d.label} can't be synced: Salesforce doesn't say when its records change.`,
		);
	const now = new Date();
	const c: SyncCursor = req.cursor ? readCursor<SyncCursor>(req.cursor) : { d: now.toISOString() };
	if (now.getTime() - Date.parse(c.d) > DELETED_WINDOW_MS)
		return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
	// Deletions once per sync (not on every page of one), and only once the first full read is done.
	const deletedIds: string[] = [];
	let deletedUpTo = c.d;
	if (req.cursor && !c.more && now.getTime() - Date.parse(c.d) >= 60_000) {
		const r = await sf<{ deletedRecords: { id: string }[]; latestDateCovered?: string }>(
			ctx,
			`/services/data/${API_VERSION}/sobjects/${req.object}/deleted/?${new URLSearchParams({
				start: c.d,
				end: now.toISOString(),
			})}`,
		).catch((e) => {
			if (e instanceof ConnectorError && /INVALID_REPLICATION_DATE/.test(e.message)) return null;
			throw e;
		});
		if (!r) return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
		deletedIds.push(...r.deletedRecords.map((x) => x.id));
		deletedUpTo = r.latestDateCovered ? isoInstant(r.latestDateCovered) : now.toISOString();
	}
	const size = Math.min(Math.max(req.pageSize, 1), MAX_SYNC_PAGE);
	const validCursorTime = c.m ? isoInstant(c.m) : undefined;
	const after = validCursorTime
		? ` WHERE (SystemModstamp > ${validCursorTime} OR (SystemModstamp = ${validCursorTime} AND Id > ${quote(c.i ?? '')}))`
		: '';
	const fields = select([...req.fields, 'SystemModstamp'], types);
	const r = await soql<Record<string, unknown>>(
		ctx,
		`SELECT ${fields} FROM ${req.object}${after} ORDER BY SystemModstamp ASC, Id ASC LIMIT ${size + 1}`,
	);
	const rows = r.records.slice(0, size);
	const hasMore = r.records.length > size;
	const last = rows.at(-1);
	const next: SyncCursor = {
		...(last ? { m: isoInstant(last.SystemModstamp), i: String(last.Id) } : c.m ? { m: c.m, i: c.i } : {}),
		d: deletedUpTo,
		...(hasMore ? { more: true } : {}),
	};
	return {
		items: rows.map((row) => decode(d, row, req.fields)),
		deletedIds,
		cursor: writeCursor(next),
		hasMore,
	};
}

type SaveResult = { id?: string; success: boolean; errors: { message: string; fields?: string[] }[] };

function results(refs: string[], saved: SaveResult[], warnings: string[][]): WriteResult[] {
	return saved.map((s, i) => ({
		ref: refs[i],
		ok: s.success,
		...(s.id ? { id: s.id } : {}),
		...(s.success
			? {}
			: {
					error: { message: s.errors.map((e) => e.message).join(' '), fields: s.errors.flatMap((e) => e.fields ?? []) },
				}),
		...(warnings[i]?.length ? { warnings: warnings[i] } : {}),
	}));
}

/**
 * Where a Salesforce org signs in, from what a person types or pastes: blank for login.salesforce.com, "sandbox"
 * for test.salesforce.com, a My Domain name (`acme`), or any address they see their org at (`acme.my.salesforce.com`,
 * `acme.lightning.force.com`, a Setup URL). Only Salesforce's own hosts are accepted: the client secret goes there.
 */
export function salesforceLoginUrl(input: string): string {
	let host = input.trim().toLowerCase();
	if (!host || host === 'production' || host === 'login.salesforce.com') return 'https://login.salesforce.com';
	if (host === 'sandbox' || host === 'test' || host === 'test.salesforce.com') return 'https://test.salesforce.com';
	host = host.replace(/^https?:\/\//, '').split(/[/?#:]/)[0] ?? '';
	if (/^[a-z0-9-]+$/.test(host)) host = `${host}.my.salesforce.com`;
	host = host
		.replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com')
		.replace(/\.lightning\.force\.com$/, '.my.salesforce.com');
	if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.my\.salesforce\.com$/.test(host)) return `https://${host}`;
	throw new Error(
		"That isn't a Salesforce address. Use the one you open Salesforce at, such as acme.my.salesforce.com.",
	);
}

export function salesforceConnector(config: SalesforceConfig): Connector {
	const fallback = (config.loginUrl ?? 'https://login.salesforce.com').replace(/\/$/, '');
	const token = async (fetchImpl: typeof fetch, params: Record<string, string>, site?: string): Promise<Credential> => {
		const login = (site ?? fallback).replace(/\/$/, '');
		const res = await fetchImpl(`${login}/services/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
			body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
		});
		const body = (await res.json()) as Record<string, string>;
		if (!res.ok) {
			const blocked = ['OAUTH_APPROVAL_ERROR_GENERIC', 'invalid_client', 'inactive_org'].includes(body.error);
			throw new ConnectorError(
				blocked ? 'scope_required' : 'credentials_expired',
				body.error_description ?? 'Salesforce did not accept the sign-in.',
			);
		}
		// Salesforce doesn't say when a session ends; introspection does, when the org allows it.
		let expiresAt = new Date(Date.now() + 2 * 3600_000).toISOString();
		try {
			const intro = await fetchImpl(`${login}/services/oauth2/introspect`, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
				body: new URLSearchParams({
					token: body.access_token,
					token_type_hint: 'access_token',
					client_id: config.clientId,
					client_secret: config.clientSecret,
				}),
			});
			const i = (await intro.json()) as { active?: boolean; exp?: number };
			if (intro.ok && i.active && i.exp) expiresAt = new Date(i.exp * 1000).toISOString();
		} catch {
			// keep the default
		}
		return {
			accessToken: body.access_token,
			...(site ? { loginUrl: login } : {}),
			...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
			instanceUrl: body.instance_url,
			identityUrl: body.id,
			expiresAt,
		};
	};

	return defineConnector({
		manifest: {
			name: 'salesforce',
			label: 'Salesforce',
			contractVersion: '1',
			auth: { kind: 'oauth2', scopes: ['api', 'refresh_token', 'offline_access'] },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: true,
				changes: 'cursor',
				create: true,
				update: true,
				delete: true,
				webhooks: false,
				actions: false,
			},
			classificationHints: true,
			limits: { maxPageSize: MAX_PAGE, maxBatchWrite: 200 },
			adminSetup: {
				blockedErrors: ['OAUTH_APPROVAL_ERROR_GENERIC', 'invalid_client'],
				instructions:
					'Your Salesforce org needs to allow the Sharable connected app before people can connect. In Setup, open ' +
					'**Connected Apps OAuth Usage**, find Sharable, and choose **Install**. Then set who may use it under ' +
					'**Manage Connected Apps → Sharable → Edit Policies**.',
			},
		},
		auth: {
			site: {
				label: 'Your Salesforce address',
				placeholder: 'acme.my.salesforce.com',
				help: 'The address you open Salesforce at. Leave it empty for login.salesforce.com, or type "sandbox" for a sandbox.',
				normalize: salesforceLoginUrl,
			},
			authorizeUrl: ({ redirectUri, state, site }) =>
				`${(site ?? fallback).replace(/\/$/, '')}/services/oauth2/authorize?${new URLSearchParams({
					response_type: 'code',
					client_id: config.clientId,
					redirect_uri: redirectUri,
					scope: 'api refresh_token offline_access',
					state,
					prompt: 'login consent',
				})}`,
			exchange: (p, fetchImpl) =>
				token(fetchImpl, { grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri }, p.site),
			refresh: async (credential, fetchImpl) => {
				if (!credential.refreshToken)
					throw new ConnectorError('credentials_expired', 'This Salesforce connection needs to be connected again.');
				// Refresh where the person signed in: their org may not accept login.salesforce.com.
				const site = typeof credential.loginUrl === 'string' ? credential.loginUrl : undefined;
				const next = await token(
					fetchImpl,
					{ grant_type: 'refresh_token', refresh_token: credential.refreshToken },
					site,
				);
				return { ...credential, ...next, refreshToken: next.refreshToken ?? credential.refreshToken };
			},
			check: async (ctx) => {
				const url = ctx.credential.identityUrl;
				if (typeof url !== 'string') return { status: 'ok' };
				let parsed: URL;
				try {
					parsed = new URL(url);
				} catch {
					throw new ConnectorError('bad_request', 'Invalid Salesforce identity URL.');
				}
				const host = parsed.hostname.toLowerCase();
				if (
					parsed.protocol !== 'https:' ||
					!(
						host === 'login.salesforce.com' ||
						host === 'test.salesforce.com' ||
						host.endsWith('.salesforce.com') ||
						host.endsWith('.force.com')
					)
				)
					throw new ConnectorError('bad_request', 'Salesforce identity URL must point to a Salesforce host.');
				const res = await ctx.fetch(parsed.toString(), {
					headers: { authorization: `Bearer ${ctx.credential.accessToken}` },
				});
				if (res.status === 401 || res.status === 403)
					throw new ConnectorError('credentials_expired', 'This Salesforce connection needs to be connected again.');
				const who = (await res.json()) as { username?: string; display_name?: string };
				return { status: 'ok', account: who.display_name ?? who.username };
			},
		},
		async catalog(ctx, req) {
			if (!req.object) {
				const g = await sf<{ sobjects: SfGlobalObject[] }>(ctx, `/services/data/${API_VERSION}/sobjects`);
				return { objects: listedObjects(g.sobjects) };
			}
			return { objects: [describeObject(await describe(ctx, req.object, true))] };
		},
		records: {
			query,
			aggregate,
			get,
			changes,
			async create(ctx, req) {
				const d = await describe(ctx, req.object);
				const enc = req.records.map((r) => encode(d, r.values, 'create'));
				const saved = await sf<SaveResult[]>(ctx, `/services/data/${API_VERSION}/composite/sobjects`, {
					method: 'POST',
					body: JSON.stringify({
						allOrNone: false,
						records: enc.map((e) => ({ attributes: { type: req.object }, ...e.out })),
					}),
				});
				return results(
					req.records.map((r) => r.clientId),
					saved,
					enc.map((e) => e.warnings),
				);
			},
			async update(ctx, req) {
				const d = await describe(ctx, req.object);
				const enc = req.records.map((r) => encode(d, r.values, 'update'));
				const saved = await sf<SaveResult[]>(ctx, `/services/data/${API_VERSION}/composite/sobjects`, {
					method: 'PATCH',
					body: JSON.stringify({
						allOrNone: false,
						records: enc.map((e, i) => ({ attributes: { type: req.object }, id: req.records[i].id, ...e.out })),
					}),
				});
				return results(
					req.records.map((r) => r.id),
					saved,
					enc.map((e) => e.warnings),
				);
			},
			async delete(ctx, req) {
				const ids = req.ids.map(encodeURIComponent).join(',');
				const saved = await sf<SaveResult[]>(
					ctx,
					`/services/data/${API_VERSION}/composite/sobjects?ids=${ids}&allOrNone=false`,
					{ method: 'DELETE' },
				);
				return results(req.ids, saved, []);
			},
		},
	});
}
