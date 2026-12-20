/**
 * Connectors in code (§9.6), on the platform's side: the connector contract built from what the code declares
 * (`describe`) and its handlers, each of which runs in the code's sandbox (`call`). Like the `rest` kind, it reads
 * objects page by page and filters, sorts and searches what it read; writes go one record at a time.
 */
import {
	type CodeConnectorDef,
	coerceCell,
	defaultCapabilities,
	type FieldType,
	type Filter,
	matchesFilter,
	toApiName,
} from '@sharablework/metadata';
import { defineConnector, filterFields, safeFieldName } from './index.ts';
import { restConnectorName } from './rest.ts';
import {
	type CatalogField,
	type Connector,
	ConnectorError,
	type ConnectorProblem,
	type Credential,
	type VendorRecord,
	type WriteResult,
} from './types.ts';

/** What the code declares, as its sandbox reports it. */
export interface CodeDescription {
	objects: {
		name: string;
		label: string;
		pluralLabel?: string;
		fields: {
			name: string;
			label: string;
			type: FieldType;
			options?: string[];
			readOnly?: boolean;
			required?: boolean;
			key?: boolean;
			title?: boolean;
		}[];
	}[];
	handlers: string[];
}

/** One handler call in the sandbox. Throws `ConnectorError` when the code reports a problem. */
export type CodeCall = (method: string, credential: Credential, req?: Record<string, unknown>) => Promise<unknown>;

const MAX_READ = 5000;
const PAGE = 100;
const PROBLEMS: ConnectorProblem[] = [
	'credentials_expired',
	'scope_required',
	'bad_request',
	'not_found',
	'rate_limited',
	'vendor_error',
];

/** The error a sandbox reported, as the contract's. */
export function codeError(r: { error?: string; problem?: string }): ConnectorError {
	const problem = PROBLEMS.includes(r.problem as ConnectorProblem) ? (r.problem as ConnectorProblem) : 'vendor_error';
	return new ConnectorError(problem, r.error ?? 'The connector failed.');
}

type Obj = CodeDescription['objects'][number];
type Rec = { id: string; values: Record<string, unknown> };

const encode = (c: Record<string, unknown>) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decode = <T>(c?: string): T => (c ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : {}) as T;

function value(v: unknown, type: FieldType): unknown {
	if (v === null || v === undefined || v === '') return null;
	if (type === 'json') return v;
	if (type === 'date' && typeof v === 'string') return v.slice(0, 10);
	if (['number', 'currency', 'percent'].includes(type) && typeof v !== 'number') return coerceCell(v, type) ?? null;
	if (type === 'boolean' && typeof v !== 'boolean') return coerceCell(v, 'boolean') ?? null;
	if (type === 'multiSelect' && !Array.isArray(v)) return coerceCell(v, 'multiSelect');
	if (typeof v === 'object' && !Array.isArray(v)) return JSON.stringify(v);
	return v;
}

function compare(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === null || a === undefined) return 1;
	if (b === null || b === undefined) return -1;
	return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
}

export function codeConnector(def: CodeConnectorDef, described: CodeDescription, call: CodeCall): Connector {
	const has = (h: string) => described.handlers.includes(h);
	const object = (name: string): Obj => {
		const o = described.objects.find((x) => x.name === name);
		if (!o) throw new ConnectorError('not_found', `${def.label} has no object '${name}'.`);
		return o;
	};
	const keyOf = (o: Obj) => o.fields.find((f) => f.key)?.name;
	const shape = (o: Obj, r: Rec, fields?: string[]): VendorRecord => {
		const out: Record<string, unknown> = {};
		for (const f of o.fields) if (!fields || fields.includes(f.name)) out[f.name] = value(r.values?.[f.name], f.type);
		const key = keyOf(o);
		if (key && (!fields || fields.includes(key))) out[key] = String(r.id);
		return { id: String(r.id), values: out };
	};
	const page = async (credential: Credential, o: Obj, cursor: string | undefined, pageSize: number) =>
		(await call('list', credential, { object: o.name, pageSize, ...(cursor ? { cursor } : {}) })) as {
			records?: Rec[];
			cursor?: string;
		};
	const readAll = async (credential: Credential, o: Obj): Promise<Rec[]> => {
		const out: Rec[] = [];
		let cursor: string | undefined;
		do {
			const p = await page(credential, o, cursor, PAGE);
			out.push(...(p.records ?? []));
			cursor = p.records?.length ? p.cursor : undefined;
		} while (cursor && out.length < MAX_READ);
		return out;
	};

	return defineConnector({
		manifest: {
			name: restConnectorName(def.name),
			label: def.label,
			contractVersion: '1',
			auth: { kind: def.auth.kind },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				changes: 'cursor',
				create: has('create'),
				update: has('update'),
				delete: has('delete'),
				webhooks: false,
				actions: false,
			},
			limits: { maxPageSize: 500, maxBatchWrite: 1 },
		},
		...(def.auth.kind === 'apiKey'
			? {
					auth: {
						authorizeUrl: () => {
							throw new ConnectorError('bad_request', `${def.label} connects with an API key.`);
						},
						exchange: async () => {
							throw new ConnectorError('bad_request', `${def.label} connects with an API key.`);
						},
						refresh: async (c: Credential) => c,
						check: async (ctx) => {
							if (has('check')) {
								const r = (await call('check', ctx.credential)) as { account?: string } | null;
								return { status: 'ok' as const, ...(r?.account ? { account: r.account } : {}) };
							}
							await page(ctx.credential, described.objects[0], undefined, 1);
							return { status: 'ok' as const };
						},
					},
				}
			: {}),
		async catalog(_ctx, req) {
			const objects = req.object ? [object(req.object)] : described.objects;
			return {
				objects: objects.map((o) => ({
					name: o.name,
					label: o.label,
					pluralLabel: o.pluralLabel ?? `${o.label}s`,
					capabilities: {
						create: has('create'),
						update: has('update'),
						delete: has('delete'),
						query: true,
						aggregate: false,
					},
					...(req.object
						? (() => {
								const taken = new Set<string>();
								return {
									fields: o.fields.map((f): CatalogField => {
										const preferred = f.key ? `${toApiName(def.label)}_id` : f.label || f.name;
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
											createable: !f.readOnly && !f.key && has('create'),
											updateable: !f.readOnly && !f.key && has('update'),
											...(f.key ? { role: 'key' as const } : f.title ? { role: 'title' as const } : {}),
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
			async query(ctx, req) {
				const o = object(req.object);
				const known = new Set(o.fields.map((f) => f.name));
				const unknown = [...req.fields, ...filterFields(req.filter), ...(req.sort ?? []).map((s) => s.field)].filter(
					(n) => !known.has(n),
				);
				if (unknown.length)
					throw new ConnectorError('bad_request', `${o.label} has no field ${unknown.join(', ')}.`, {
						fields: unknown,
					});
				let rows = (await readAll(ctx.credential, o)).map((r) => shape(o, r));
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
				const offset = decode<{ o?: number }>(req.cursor).o ?? 0;
				const more = offset + size < rows.length;
				return {
					items: rows.slice(offset, offset + size).map((r) => ({
						id: r.id,
						values: Object.fromEntries(req.fields.map((f) => [f, r.values[f] ?? null])),
					})),
					pagination: { hasMore: more, pageSize: size, ...(more ? { cursor: encode({ o: offset + size }) } : {}) },
				};
			},
			async get(ctx, req) {
				const o = object(req.object);
				if (has('get')) {
					const out: VendorRecord[] = [];
					for (const id of req.ids) {
						const r = (await call('get', ctx.credential, { object: o.name, id })) as Rec | null;
						if (r) out.push(shape(o, r, req.fields));
					}
					return out;
				}
				const want = new Set(req.ids);
				return (await readAll(ctx.credential, o))
					.filter((r) => want.has(String(r.id)))
					.map((r) => shape(o, r, req.fields));
			},
			async changes(ctx, req) {
				const o = object(req.object);
				const c = decode<{ since?: string; at?: string; page?: string; full?: boolean }>(req.cursor);
				const size = Math.min(Math.max(req.pageSize, 1), PAGE);
				// With `changedSince`, only what changed after the last sync; otherwise everything again each time.
				if (req.cursor && !c.page && !has('changedSince'))
					return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
				const at0 = c.at ?? new Date().toISOString();
				if (c.since && has('changedSince')) {
					const r = (await call('changedSince', ctx.credential, {
						object: o.name,
						since: c.since,
						pageSize: size,
						...(c.page ? { cursor: c.page } : {}),
					})) as { records?: Rec[]; deletedIds?: string[]; cursor?: string };
					const next = r.records?.length ? r.cursor : undefined;
					return {
						items: (r.records ?? []).map((x) => shape(o, x, req.fields)),
						deletedIds: (r.deletedIds ?? []).map(String),
						cursor: encode(next ? { since: c.since, at: at0, page: next } : { since: at0 }),
						hasMore: Boolean(next),
					};
				}
				const p = await page(ctx.credential, o, c.page, size);
				const next = p.records?.length ? p.cursor : undefined;
				return {
					items: (p.records ?? []).map((x) => shape(o, x, req.fields)),
					deletedIds: [],
					cursor: encode(next ? { at: at0, page: next } : { since: at0 }),
					hasMore: Boolean(next),
				};
			},
			async create(ctx, req): Promise<WriteResult[]> {
				const out: WriteResult[] = [];
				for (const r of req.records) {
					const made = (await call('create', ctx.credential, { object: req.object, values: r.values })) as Rec | null;
					out.push(
						made?.id !== undefined
							? { ref: r.clientId, ok: true, id: String(made.id) }
							: { ref: r.clientId, ok: false, error: { message: `${def.label} didn't say the new record's id.` } },
					);
				}
				return out;
			},
			async update(ctx, req): Promise<WriteResult[]> {
				for (const r of req.records)
					await call('update', ctx.credential, { object: req.object, id: r.id, values: r.values });
				return req.records.map((r) => ({ ref: r.id, ok: true, id: r.id }));
			},
			async delete(ctx, req): Promise<WriteResult[]> {
				for (const id of req.ids) await call('delete', ctx.credential, { object: req.object, id });
				return req.ids.map((id) => ({ ref: id, ok: true, id }));
			},
		},
	});
}
