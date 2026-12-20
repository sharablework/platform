/**
 * The `rest` connector kind (§4.8): a connector from a definition, not code. It reads a plain REST API page by page
 * (cursor, offset, page number or `Link` header), filters, sorts and searches what it read (REST APIs have no common
 * query language), maps fields to the uniform types, syncs with an `updated since` filter when the API has one, and
 * writes through the object's create, update and delete endpoints.
 */

import { createHash, createHmac } from 'node:crypto';
import {
	coerceCell,
	defaultCapabilities,
	type Filter,
	matchesFilter,
	RestConnectorDef,
	type RestField,
	type RestObject,
	toApiName,
} from '@sharablework/metadata';
import { defineConnector, filterFields, safeFieldName } from './index.ts';
import {
	type CallContext,
	type CatalogField,
	type ChangesRequest,
	type Connector,
	ConnectorError,
	type Credential,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from './types.ts';

/** At most this many records are read for one live query (REST APIs can't filter for us). */
const MAX_READ = 5000;
const PAGE = 100;

function at(json: unknown, path: string | undefined): unknown {
	if (!path) return json;
	let v: unknown = json;
	for (const k of path.split('.')) {
		if (v === null || v === undefined || typeof v !== 'object') return undefined;
		v = (v as Record<string, unknown>)[k];
	}
	return v;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function setAt(target: Record<string, unknown>, path: string, value: unknown): void {
	const keys = path.split('.');
	for (const k of keys) if (FORBIDDEN_KEYS.has(k)) return;
	let o = target;
	for (const k of keys.slice(0, -1)) {
		if (!Object.hasOwn(o, k) || !o[k] || typeof o[k] !== 'object') o[k] = {};
		o = o[k] as Record<string, unknown>;
	}
	o[keys[keys.length - 1]] = value;
}

const encodeCursor = (c: Record<string, unknown>) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decodeCursor = <T>(c?: string): T => (c ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : {}) as T;

/** A value from the API in the uniform model for its field type. */
function fromApi(v: unknown, f: RestField): unknown {
	if (v === null || v === undefined || v === '') return null;
	if (f.type === 'date' && typeof v === 'string') return v.slice(0, 10);
	if (f.type === 'datetime' && typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v).toISOString();
	if (['number', 'currency', 'percent'].includes(f.type) && typeof v !== 'number') return coerceCell(v, f.type) ?? null;
	if (f.type === 'boolean' && typeof v !== 'boolean') return coerceCell(v, 'boolean') ?? null;
	if (f.type === 'multiSelect' && !Array.isArray(v)) return coerceCell(v, 'multiSelect');
	if (f.type === 'json') return v;
	if (typeof v === 'object' && !Array.isArray(v) && f.type !== 'multiSelect') return JSON.stringify(v);
	return v;
}

function compare(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === null || a === undefined) return 1;
	if (b === null || b === undefined) return -1;
	return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
}

/** A custom connector's name as connections know it: the definition's name in kebab case. */
export function restConnectorName(name: string): string {
	return name.replace(/_/g, '-');
}

export interface RestConnectorOptions {
	/** The OAuth client secret (a workspace secret), for `oauth2` auth. */
	clientSecret?: string;
}

/** A connector from a `rest` definition. Every call goes to `baseUrl`'s host only. */
export function restConnector(raw: RestConnectorDef, opts: RestConnectorOptions = {}): Connector {
	// Defaults (methods, pagination, id field) apply however the definition was stored.
	const def = RestConnectorDef.parse(raw);
	const base = new URL(def.baseUrl);
	const object = (name: string): RestObject => {
		const o = def.objects.find((x) => x.name === name);
		if (!o) throw new ConnectorError('not_found', `${def.label} has no object '${name}'.`);
		return o;
	};
	const fieldOf = (o: RestObject, name: string) => o.fields.find((f) => f.name === name);

	/** One call to the API, with the connection's credential. Only `baseUrl`'s host, over https. */
	async function call(
		ctx: CallContext,
		method: string,
		pathOrUrl: string,
		query: Record<string, string> = {},
		body?: unknown,
	): Promise<{ json: unknown; headers: Headers }> {
		const url = pathOrUrl.startsWith('https://')
			? new URL(pathOrUrl)
			: new URL(`${base.pathname.replace(/\/$/, '')}${pathOrUrl}`, base.origin);
		if (url.host !== base.host) throw new ConnectorError('bad_request', `${def.label} links outside its own address.`);
		for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
		const headers: Record<string, string> = { accept: 'application/json', ...(def.headers ?? {}) };
		if (body !== undefined) headers['content-type'] = 'application/json';
		const a = def.auth;
		const key = typeof ctx.credential.apiKey === 'string' ? ctx.credential.apiKey : undefined;
		if (a.kind === 'apiKey') {
			if (!key) throw new ConnectorError('credentials_expired', `Connect ${def.label} again with its API key.`);
			if (a.in === 'header') headers[a.name.toLowerCase()] = `${a.prefix ?? ''}${key}`;
			else url.searchParams.set(a.name, key);
		} else if (a.kind === 'oauth2') headers.authorization = `Bearer ${ctx.credential.accessToken}`;
		const res = await ctx.fetch(url.toString(), {
			method,
			headers,
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		});
		if (res.status === 401) throw new ConnectorError('credentials_expired', `${def.label} needs connecting again.`);
		if (res.status === 403)
			throw new ConnectorError('scope_required', `${def.label} refused: this connection may not do that.`);
		if (res.status === 404) throw new ConnectorError('not_found', `${def.label} has no such record.`);
		if (res.status === 429)
			throw new ConnectorError('rate_limited', `${def.label} asked to slow down.`, { retryAfterSeconds: 30 });
		const text = await res.text();
		let json: unknown;
		try {
			json = text ? JSON.parse(text) : null;
		} catch {
			json = text;
		}
		if (!res.ok) {
			const message = (at(json, 'error.message') ??
				at(json, 'message') ??
				at(json, 'error') ??
				`${def.label} answered ${res.status}.`) as string;
			throw new ConnectorError(res.status >= 500 ? 'vendor_error' : 'bad_request', String(message));
		}
		return { json, headers: res.headers };
	}

	const record = (o: RestObject, item: Record<string, unknown>, fields?: string[]): VendorRecord => {
		const id = at(item, o.idField);
		const values: Record<string, unknown> = {};
		for (const f of o.fields)
			if (!fields || fields.includes(f.name)) values[f.name] = fromApi(at(item, f.path ?? f.name), f);
		return { id: String(id ?? ''), values };
	};

	/** One page of the list endpoint. */
	async function listPage(
		ctx: CallContext,
		o: RestObject,
		cursor: { c?: string; o?: number; p?: number; u?: string } | undefined,
		extra: Record<string, string> = {},
		limit = PAGE,
	): Promise<{ items: Record<string, unknown>[]; next?: { c?: string; o?: number; p?: number; u?: string } }> {
		const pg = o.pagination;
		const q: Record<string, string> = { ...(o.listQuery ?? {}), ...extra };
		let target = o.list.path;
		if (pg.style === 'cursor') {
			if (cursor?.c) q[pg.param] = cursor.c;
			if (pg.limitParam) q[pg.limitParam] = String(limit);
		} else if (pg.style === 'offset') {
			q[pg.param] = String(cursor?.o ?? 0);
			q[pg.limitParam] = String(limit);
		} else if (pg.style === 'page') {
			q[pg.param] = String(cursor?.p ?? pg.first ?? 1);
			if (pg.limitParam) q[pg.limitParam] = String(limit);
		} else if (pg.style === 'link' && cursor?.u) target = cursor.u;
		const { json, headers } = await call(ctx, 'GET', target, pg.style === 'link' && cursor?.u ? {} : q);
		const raw = at(json, o.list.itemsPath);
		if (!Array.isArray(raw))
			throw new ConnectorError('vendor_error', `${def.label}'s list of ${o.label} isn't where the definition says.`);
		const items = raw.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
		let next: { c?: string; o?: number; p?: number; u?: string } | undefined;
		if (pg.style === 'cursor') {
			const c = at(json, pg.nextPath);
			if (c !== null && c !== undefined && c !== '' && items.length) next = { c: String(c) };
		} else if (pg.style === 'offset') {
			if (items.length >= limit) next = { o: (cursor?.o ?? 0) + items.length };
		} else if (pg.style === 'page') {
			if (items.length) next = { p: (cursor?.p ?? pg.first ?? 1) + 1 };
		} else if (pg.style === 'link') {
			const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(headers.get('link') ?? '');
			if (m) next = { u: m[1] };
		}
		return { items, ...(next ? { next } : {}) };
	}

	async function readAll(ctx: CallContext, o: RestObject, extra: Record<string, string> = {}) {
		const out: Record<string, unknown>[] = [];
		let cursor: Parameters<typeof listPage>[2];
		for (let i = 0; i < 1000 && out.length < MAX_READ; i++) {
			const page = await listPage(ctx, o, cursor, extra);
			out.push(...page.items);
			if (!page.next) break;
			cursor = page.next;
		}
		return out.slice(0, MAX_READ);
	}

	const path = (p: string, id?: string) => (id === undefined ? p : p.replace('{id}', encodeURIComponent(id)));

	const body = (o: RestObject, values: Record<string, unknown>, mode: 'create' | 'update') => {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(values)) {
			const f = fieldOf(o, k);
			if (!f) throw new ConnectorError('bad_request', `${o.label} has no field '${k}'.`, { fields: [k] });
			if (f.readOnly || f.name === o.idField) continue;
			const plain = v && typeof v === 'object' && !Array.isArray(v) && 'id' in v ? (v as { id: unknown }).id : v;
			setAt(out, f.path ?? f.name, plain);
		}
		const wrap = mode === 'create' ? o.create?.bodyPath : o.update?.bodyPath;
		if (!wrap) return out;
		const wrapped: Record<string, unknown> = {};
		setAt(wrapped, wrap, out);
		return wrapped;
	};

	const writable = (key: 'create' | 'update' | 'delete') => def.objects.some((o) => Boolean(o[key]));
	const verifier = (state: string) =>
		createHmac('sha256', opts.clientSecret ?? '')
			.update(state)
			.digest('base64url');

	const auth =
		def.auth.kind === 'oauth2'
			? (() => {
					const a = def.auth;
					const token = async (fetchImpl: typeof fetch, form: Record<string, string>): Promise<Credential> => {
						let res: Response;
						try {
							res = await fetchImpl(a.tokenUrl, {
								method: 'POST',
								headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
								body: new URLSearchParams({ ...form, client_id: a.clientId, client_secret: opts.clientSecret ?? '' }),
							});
						} catch (e) {
							if (e instanceof ConnectorError) throw e;
							throw new ConnectorError(
								'vendor_error',
								e instanceof Error ? e.message : `Could not reach ${def.label} to finish signing in.`,
							);
						}
						const rawText = await res.text();
						let j: {
							access_token?: string;
							refresh_token?: string;
							expires_in?: number;
							error?: string;
							error_description?: string;
						};
						try {
							j = rawText ? (JSON.parse(rawText) as typeof j) : {};
						} catch {
							throw new ConnectorError(
								'vendor_error',
								`${def.label} returned HTTP ${res.status} instead of an OAuth token response.`,
							);
						}
						if (!res.ok || !j.access_token) {
							const detail = j.error_description ?? j.error ?? `${def.label} refused the sign-in (HTTP ${res.status}).`;
							throw new ConnectorError(j.error === 'invalid_grant' ? 'credentials_expired' : 'bad_request', detail);
						}
						return {
							accessToken: j.access_token,
							...(j.refresh_token ? { refreshToken: j.refresh_token } : {}),
							...(j.expires_in ? { expiresAt: new Date(Date.now() + j.expires_in * 1000).toISOString() } : {}),
						};
					};
					return {
						authorizeUrl: ({ redirectUri, state }: { redirectUri: string; state: string }) =>
							`${a.authorizeUrl}?${new URLSearchParams({
								client_id: a.clientId,
								redirect_uri: redirectUri,
								response_type: 'code',
								scope: a.scopes.join(' '),
								state,
								...(a.pkce
									? {
											code_challenge: createHash('sha256').update(verifier(state)).digest('base64url'),
											code_challenge_method: 'S256',
										}
									: {}),
							})}`,
						exchange: (p: { code: string; redirectUri: string; state?: string }, f: typeof fetch) =>
							token(f, {
								grant_type: 'authorization_code',
								code: p.code,
								redirect_uri: p.redirectUri,
								...(a.pkce ? { code_verifier: verifier(p.state ?? '') } : {}),
							}),
						refresh: async (c: Credential, f: typeof fetch) => {
							if (!c.refreshToken) throw new ConnectorError('credentials_expired', `Connect ${def.label} again.`);
							const next = await token(f, { grant_type: 'refresh_token', refresh_token: c.refreshToken });
							return { ...c, ...next, refreshToken: next.refreshToken ?? c.refreshToken };
						},
						check: async () => ({ status: 'ok' as const }),
					};
				})()
			: undefined;

	return defineConnector({
		manifest: {
			name: restConnectorName(def.name),
			label: def.label,
			contractVersion: '1',
			auth: def.auth.kind === 'oauth2' ? { kind: 'oauth2', scopes: def.auth.scopes } : { kind: def.auth.kind },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				changes: 'cursor',
				create: writable('create'),
				update: writable('update'),
				delete: writable('delete'),
				webhooks: false,
				actions: false,
			},
			limits: { maxPageSize: 500, maxBatchWrite: 1 },
		},
		...(auth ? { auth } : {}),
		async catalog(_ctx, req) {
			const objects = req.object ? [object(req.object)] : def.objects;
			return {
				objects: objects.map((o) => ({
					name: o.name,
					label: o.label,
					pluralLabel: o.pluralLabel ?? `${o.label}s`,
					capabilities: {
						create: Boolean(o.create),
						update: Boolean(o.update),
						delete: Boolean(o.delete),
						query: true,
						aggregate: false,
					},
					...(req.object
						? (() => {
								const taken = new Set<string>();
								return {
									fields: o.fields.map((f): CatalogField => {
										const preferred = f.name === o.idField ? `${toApiName(def.label)}_id` : f.label || f.name;
										const name = safeFieldName(preferred, f.name, taken);
										const isChoice = f.type === 'select' || f.type === 'multiSelect';
										const seenOpts = new Set<string>();
										const options = isChoice
											? (f.options ?? []).flatMap((v) => {
													const trimmed = v.trim();
													if (!trimmed || seenOpts.has(trimmed)) return [];
													seenOpts.add(trimmed);
													return [{ value: trimmed, label: trimmed }];
												})
											: undefined;
										return {
											name,
											label: f.label,
											type: f.type,
											...(options?.length ? { options } : {}),
											...(isChoice && !options?.length ? { constraints: { allowCustom: true } } : {}),
											required: Boolean(f.required),
											createable: !f.readOnly && f.name !== o.idField && Boolean(o.create),
											updateable: !f.readOnly && f.name !== o.idField && Boolean(o.update),
											...(f.name === o.idField
												? { role: 'key' as const }
												: f.name === o.titleField
													? { role: 'title' as const }
													: {}),
											capabilities: defaultCapabilities(f.type),
											source: { connector: restConnectorName(def.name), nativeName: f.name, nativeType: f.type },
										} as CatalogField;
									}),
								};
							})()
						: {}),
				})),
			};
		},
		records: {
			async query(ctx, req: QueryRequest) {
				const o = object(req.object);
				const unknown = [...req.fields, ...filterFields(req.filter), ...(req.sort ?? []).map((s) => s.field)].filter(
					(n) => !fieldOf(o, n),
				);
				if (unknown.length)
					throw new ConnectorError('bad_request', `${o.label} has no field ${unknown.join(', ')}.`, {
						fields: unknown,
					});
				let rows = (await readAll(ctx, o)).map((i) => record(o, i));
				if (req.filter) rows = rows.filter((r) => matchesFilter(r.values, req.filter as Filter));
				if (req.search) {
					const q = req.search.toLowerCase();
					rows = rows.filter((r) =>
						Object.values(r.values).some((v) =>
							String(v ?? '')
								.toLowerCase()
								.includes(q),
						),
					);
				}
				for (const s of [...(req.sort ?? [])].reverse())
					rows = [...rows].sort(
						(a, b) => compare(a.values[s.field], b.values[s.field]) * (s.direction === 'desc' ? -1 : 1),
					);
				const size = Math.min(Math.max(req.pageSize, 1), 500);
				const offset = decodeCursor<{ o?: number }>(req.cursor).o ?? 0;
				const more = offset + size < rows.length;
				return {
					items: rows.slice(offset, offset + size).map((r) => ({
						id: r.id,
						values: Object.fromEntries(req.fields.map((f) => [f, r.values[f] ?? null])),
					})),
					pagination: {
						hasMore: more,
						pageSize: size,
						...(more ? { cursor: encodeCursor({ o: offset + size }) } : {}),
					},
				};
			},
			async get(ctx, req) {
				const o = object(req.object);
				if (o.get) {
					const got = o.get;
					const out: VendorRecord[] = [];
					for (const id of req.ids) {
						try {
							const { json } = await call(ctx, 'GET', path(got.path, id));
							const item = at(json, got.itemsPath);
							if (item && typeof item === 'object') out.push(record(o, item as Record<string, unknown>, req.fields));
						} catch (e) {
							if (!(e instanceof ConnectorError) || e.problem !== 'not_found') throw e;
						}
					}
					return out;
				}
				const want = new Set(req.ids);
				return (await readAll(ctx, o)).map((i) => record(o, i, req.fields)).filter((r) => want.has(r.id));
			},
			async changes(ctx, req: ChangesRequest) {
				const o = object(req.object);
				const c = decodeCursor<{ since?: string; full?: string; at?: string; page?: Parameters<typeof listPage>[2] }>(
					req.cursor,
				);
				// Without an `updated since` filter, or a day after the last full read, read everything again.
				if (req.cursor && !c.page && (!o.updatedSince || !c.full || Date.now() - Date.parse(c.full) > 24 * 3600_000))
					return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
				const at0 = c.at ?? new Date().toISOString();
				const incremental = Boolean(req.cursor && o.updatedSince && c.since);
				const extra = incremental && o.updatedSince ? { [o.updatedSince.param]: c.since as string } : {};
				const page = await listPage(ctx, o, c.page, extra, Math.min(Math.max(req.pageSize, 1), PAGE));
				const full = incremental ? c.full : at0;
				return {
					items: page.items.map((i) => record(o, i, req.fields)),
					deletedIds: [],
					cursor: encodeCursor(
						page.next
							? { at: at0, full, page: page.next, ...(incremental ? { since: c.since } : {}) }
							: { since: at0, full },
					),
					hasMore: Boolean(page.next),
				};
			},
			async create(ctx, req): Promise<WriteResult[]> {
				const o = object(req.object);
				const ep = o.create;
				if (!ep) throw new ConnectorError('bad_request', `${o.label} can't be added in ${def.label}.`);
				const out: WriteResult[] = [];
				for (const r of req.records) {
					const { json } = await call(ctx, ep.method, ep.path, {}, body(o, r.values, 'create'));
					const id = at(at(json, ep.itemsPath), o.idField);
					out.push(
						id !== undefined && id !== null
							? { ref: r.clientId, ok: true, id: String(id) }
							: { ref: r.clientId, ok: false, error: { message: `${def.label} didn't say the new record's id.` } },
					);
				}
				return out;
			},
			async update(ctx, req): Promise<WriteResult[]> {
				const o = object(req.object);
				const ep = o.update;
				if (!ep) throw new ConnectorError('bad_request', `${o.label} can't be changed in ${def.label}.`);
				for (const r of req.records) await call(ctx, ep.method, path(ep.path, r.id), {}, body(o, r.values, 'update'));
				return req.records.map((r) => ({ ref: r.id, ok: true, id: r.id }));
			},
			async delete(ctx, req): Promise<WriteResult[]> {
				const o = object(req.object);
				const ep = o.delete;
				if (!ep) throw new ConnectorError('bad_request', `${o.label} can't be deleted in ${def.label}.`);
				for (const id of req.ids) await call(ctx, 'DELETE', path(ep.path, id));
				return req.ids.map((id) => ({ ref: id, ok: true, id }));
			},
		},
	});
}
