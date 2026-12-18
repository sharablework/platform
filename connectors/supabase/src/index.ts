/**
 * The Supabase connector: connect existing Supabase Postgres tables **in place** without copying rows.
 *
 * - **Sign-in**: Supabase project URL (`https://<ref>.supabase.co`, normalised so the key only ever goes to a
 *   Supabase host) + `service_role` (or `sb_secret_…`) key, stored encrypted in KMS (`SecretsPort`) and never
 *   exposed to browsers.
 * - **Catalog**: reads PostgREST's OpenAPI schema (`GET /rest/v1/`) to list every `public` table, primary key,
 *   column type, and classification hint in Sharable's uniform model.
 * - **Reads & Writes**: full CRUD (`query`, `get`, `create`, `update`, `delete`) over PostgREST with pushed-down
 *   filters, sorts, search, and pagination.
 * - **Summaries**: `aggregate` computes grouped time-buckets and measures cleanly over filtered records.
 * - **Security**: because Sharable accesses Supabase strictly server-side with `service_role`, customers can run
 *   the generated Lockdown SQL (`./lockdown.ts`) to revoke direct `anon` PostgREST access immediately.
 */
import {
	type AggregateRequest,
	type AggregateRow,
	type Bucket,
	type CallContext,
	type CatalogField,
	type CatalogObject,
	CONTRACT_VERSION,
	type Connector,
	ConnectorError,
	defineConnector,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from '@sharablework/connector-sdk';
import {
	defaultCapabilities,
	type FieldType,
	type Filter,
	type FilterOp,
	humanize,
	RESERVED_FIELD_NAMES,
	suggestClassification,
	toApiName,
} from '@sharablework/metadata';

const MAX_PAGE = 500;
const MAX_AGG_SCAN = 10_000;

/**
 * Normalize a Supabase project reference or URL to `<ref>.supabase.co`.
 * Throws in plain words for anything else so the customer's `service_role` key is never sent to an arbitrary host.
 */
export function normalizeSupabaseSite(input: string): string {
	let host = input.trim().toLowerCase();
	host = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
	if (!host) throw new Error('Enter your Supabase project URL, like https://your-project.supabase.co.');
	if (!host.includes('.')) host = `${host}.supabase.co`;
	if (!/^[a-z0-9][a-z0-9-]*\.supabase\.co$/.test(host)) {
		throw new Error(`'${input}' isn’t a Supabase project URL (expected <project-ref>.supabase.co).`);
	}
	return host;
}

interface SwaggerProperty {
	type?: string;
	format?: string;
	description?: string;
	enum?: string[];
	default?: unknown;
}

interface SwaggerDef {
	required?: string[];
	properties?: Record<string, SwaggerProperty>;
}

interface OpenApiDoc {
	paths?: Record<string, Record<string, unknown>>;
	definitions?: Record<string, SwaggerDef>;
}

interface TableMeta {
	name: string;
	primaryKey: string;
	columns: {
		nativeName: string;
		apiName: string;
		label: string;
		type: FieldType;
		nativeType: string;
		required: boolean;
		options?: string[];
	}[];
}

function mapColumnType(
	colName: string,
	prop: SwaggerProperty,
): { type: FieldType; nativeType: string; options?: string[] } {
	const fmt = (prop.format ?? prop.type ?? 'text').toLowerCase();
	if (prop.enum?.length) return { type: 'select', nativeType: fmt, options: prop.enum };
	if (fmt === 'boolean' || prop.type === 'boolean') return { type: 'boolean', nativeType: fmt };
	if (fmt === 'date') return { type: 'date', nativeType: fmt };
	if (fmt.includes('timestamp') || fmt === 'date-time') return { type: 'datetime', nativeType: fmt };
	if (
		prop.type === 'integer' ||
		prop.type === 'number' ||
		fmt.startsWith('int') ||
		fmt === 'numeric' ||
		fmt === 'double precision' ||
		fmt === 'real' ||
		fmt === 'bigint' ||
		fmt === 'smallint'
	) {
		return { type: 'number', nativeType: fmt };
	}
	if (fmt === 'json' || fmt === 'jsonb' || prop.type === 'object' || prop.type === 'array') {
		return { type: 'json', nativeType: fmt };
	}
	if (/email/i.test(colName)) return { type: 'email', nativeType: fmt };
	if (/phone|mobile|tel/i.test(colName)) return { type: 'phone', nativeType: fmt };
	if (/(^|_)(url|website|link)($|_)/i.test(colName)) return { type: 'url', nativeType: fmt };
	return { type: 'text', nativeType: fmt };
}

function detectPrimaryKey(def: SwaggerDef): string {
	const props = def.properties ?? {};
	for (const [col, p] of Object.entries(props)) {
		if (p.description && /<pk\s*\/>/i.test(p.description)) return col;
	}
	if ('id' in props) return 'id';
	return Object.keys(props)[0] ?? 'id';
}

function safeApiName(tableName: string, nativeCol: string, used: Set<string>): string {
	let name = toApiName(nativeCol) || 'field';
	if (RESERVED_FIELD_NAMES.includes(name)) name = toApiName(`${tableName}_${nativeCol}`) || `col_${name}`;
	let unique = name;
	for (let n = 2; used.has(unique); n++) unique = `${name}_${n}`;
	used.add(unique);
	return unique;
}

function credentialsOf(ctx: CallContext): { host: string; key: string } {
	const rawSite = String(ctx.credential.site ?? '');
	const key = String(ctx.credential.apiKey ?? '');
	if (!rawSite || !key) {
		throw new ConnectorError('credentials_expired', 'Supabase connection is missing its project URL or API key.');
	}
	let host: string;
	try {
		host = normalizeSupabaseSite(rawSite);
	} catch (e) {
		throw new ConnectorError('bad_request', e instanceof Error ? e.message : 'Invalid Supabase project URL.');
	}
	return { host, key };
}

async function pgRest<T>(
	ctx: CallContext,
	path: string,
	init: RequestInit & { extraHeaders?: Record<string, string> } = {},
): Promise<T> {
	const { host, key } = credentialsOf(ctx);
	const res = await ctx.fetch(`https://${host}/rest/v1${path}`, {
		...init,
		headers: {
			apikey: key,
			authorization: `Bearer ${key}`,
			accept: 'application/json',
			...(init.body ? { 'content-type': 'application/json' } : {}),
			...(init.extraHeaders ?? {}),
		},
	});
	if (res.status === 401 || res.status === 403) {
		throw new ConnectorError('credentials_expired', 'Supabase rejected the service_role key. Reconnect in Settings.');
	}
	if (res.status === 404) {
		throw new ConnectorError('not_found', 'That Supabase table no longer exists or is not in the exposed schema.');
	}
	if (res.status === 429) {
		throw new ConnectorError('rate_limited', 'Supabase asked Sharable to slow down.', { retryAfterSeconds: 15 });
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { message?: string; details?: string; hint?: string };
		const msg = body.message ?? body.details ?? `Supabase answered ${res.status}.`;
		throw new ConnectorError(res.status === 400 || res.status === 422 ? 'bad_request' : 'vendor_error', msg);
	}
	if (res.status === 204) return undefined as T;
	const text = await res.text();
	return (text ? JSON.parse(text) : undefined) as T;
}

/** Escape a string inside PostgREST double-quoted syntax (`"..."`). */
function quotePostgrest(raw: string): string {
	if (raw.includes('\0')) throw new ConnectorError('bad_request', 'Filter values cannot contain NUL bytes.');
	return `"${raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Encode a single Sharable filter condition into a PostgREST query expression. */
function postgrestCondition(
	c: { field: string; op: FilterOp; value?: unknown },
	known: Set<string>,
	inLogicTree: boolean,
): string {
	if (!known.has(c.field)) {
		throw new ConnectorError('bad_request', `Field '${c.field}' does not exist on this Supabase table.`);
	}
	const val = c.value;
	const strVal = (v: unknown) => {
		const s = String(v ?? '');
		if (s.includes('\0')) throw new ConnectorError('bad_request', 'Filter values cannot contain NUL bytes.');
		return s;
	};
	const scalar = (s: string) => (inLogicTree ? quotePostgrest(s) : s);
	switch (c.op) {
		case 'eq':
			return `${c.field}.eq.${scalar(strVal(val))}`;
		case 'neq':
			return `${c.field}.neq.${scalar(strVal(val))}`;
		case 'gt':
			return `${c.field}.gt.${scalar(strVal(val))}`;
		case 'gte':
			return `${c.field}.gte.${scalar(strVal(val))}`;
		case 'lt':
			return `${c.field}.lt.${scalar(strVal(val))}`;
		case 'lte':
			return `${c.field}.lte.${scalar(strVal(val))}`;
		case 'contains':
			return `${c.field}.ilike.${scalar(`*${strVal(val).replace(/\*/g, '')}*`)}`;
		case 'startsWith':
			return `${c.field}.ilike.${scalar(`${strVal(val).replace(/\*/g, '')}*`)}`;
		case 'in': {
			const arr = Array.isArray(val) ? val : [val];
			return `${c.field}.in.(${arr.map((x) => quotePostgrest(String(x))).join(',')})`;
		}
		case 'notIn': {
			const arr = Array.isArray(val) ? val : [val];
			return `${c.field}.not.in.(${arr.map((x) => quotePostgrest(String(x))).join(',')})`;
		}
		case 'isEmpty':
			return `${c.field}.is.null`;
		case 'isNotEmpty':
			return `${c.field}.not.is.null`;
		default:
			throw new ConnectorError('bad_request', `Filter operator '${String(c.op)}' is not supported by Supabase.`);
	}
}

function encodeFilter(filter: Filter | undefined, known: Set<string>, params: URLSearchParams): void {
	if (!filter) return;
	if ('and' in filter) {
		const parts = filter.and.map((f) => filterToExpr(f, known));
		if (parts.length) params.append('and', `(${parts.join(',')})`);
		return;
	}
	if ('or' in filter) {
		const parts = filter.or.map((f) => filterToExpr(f, known));
		if (parts.length) params.append('or', `(${parts.join(',')})`);
		return;
	}
	if ('not' in filter) {
		params.append('not', filterToExpr(filter.not, known));
		return;
	}
	const expr = postgrestCondition(filter, known, false);
	const dot = expr.indexOf('.');
	params.append(expr.slice(0, dot), expr.slice(dot + 1));
}

function filterToExpr(filter: Filter, known: Set<string>): string {
	if ('and' in filter) return `and(${filter.and.map((f) => filterToExpr(f, known)).join(',')})`;
	if ('or' in filter) return `or(${filter.or.map((f) => filterToExpr(f, known)).join(',')})`;
	if ('not' in filter) return `not.${filterToExpr(filter.not, known)}`;
	return postgrestCondition(filter, known, true);
}

function bucketDate(raw: unknown, bucket: Bucket): string | null {
	if (raw === null || raw === undefined) return null;
	const d = new Date(String(raw));
	if (Number.isNaN(d.getTime())) return String(raw);
	const y = d.getUTCFullYear();
	const m = d.getUTCMonth();
	const day = d.getUTCDate();
	const pad = (n: number) => String(n).padStart(2, '0');
	switch (bucket) {
		case 'day':
			return `${y}-${pad(m + 1)}-${pad(day)}`;
		case 'week': {
			const dow = d.getUTCDay();
			const mon = new Date(Date.UTC(y, m, day - ((dow + 6) % 7)));
			return `${mon.getUTCFullYear()}-${pad(mon.getUTCMonth() + 1)}-${pad(mon.getUTCDate())}`;
		}
		case 'month':
			return `${y}-${pad(m + 1)}-01`;
		case 'quarter':
			return `${y}-${pad(Math.floor(m / 3) * 3 + 1)}-01`;
		case 'year':
			return `${y}-01-01`;
	}
}

export function supabaseConnector(): Connector {
	const schemaCache = new Map<string, { at: number; tables: Map<string, TableMeta> }>();

	async function loadTables(ctx: CallContext): Promise<Map<string, TableMeta>> {
		const { host } = credentialsOf(ctx);
		const hit = schemaCache.get(host);
		if (hit && Date.now() - hit.at < 30_000) return hit.tables;

		const doc = await pgRest<OpenApiDoc>(ctx, '/', {
			extraHeaders: { accept: 'application/openapi+json, application/json' },
		});
		const tables = new Map<string, TableMeta>();
		const defs = doc.definitions ?? {};
		const exposedPaths = new Set(
			Object.keys(doc.paths ?? {})
				.filter((p) => p !== '/' && !p.startsWith('/rpc/'))
				.map((p) => p.replace(/^\//, '')),
		);

		for (const tableName of exposedPaths) {
			const def = defs[tableName];
			if (!def?.properties) continue;
			const pk = detectPrimaryKey(def);
			const requiredSet = new Set(def.required ?? []);
			const used = new Set<string>();
			const columns = Object.entries(def.properties).map(([colName, prop]) => {
				const mapped = mapColumnType(colName, prop);
				return {
					nativeName: colName,
					apiName: safeApiName(tableName, colName, used),
					label: humanize(colName),
					type: mapped.type,
					nativeType: mapped.nativeType,
					required: requiredSet.has(colName) && prop.default === undefined && colName !== pk,
					...(mapped.options ? { options: mapped.options } : {}),
				};
			});
			tables.set(tableName, { name: tableName, primaryKey: pk, columns });
		}

		schemaCache.set(host, { at: Date.now(), tables });
		return tables;
	}

	async function tableOf(ctx: CallContext, object: string): Promise<TableMeta> {
		const tables = await loadTables(ctx);
		const t = tables.get(object);
		if (!t) throw new ConnectorError('not_found', `Supabase table '${object}' was not found.`);
		return t;
	}

	const toVendorRecord = (t: TableMeta, row: Record<string, unknown>, fields: string[]): VendorRecord => {
		const idVal = row[t.primaryKey];
		const values: Record<string, unknown> = {};
		for (const f of fields) {
			if (f in row) values[f] = row[f];
		}
		return { id: String(idVal ?? ''), values };
	};

	const selectFields = (t: TableMeta, requested: string[]): string[] => {
		const known = new Set(t.columns.map((c) => c.nativeName));
		const valid = requested.filter((f) => known.has(f));
		const set = new Set([t.primaryKey, ...(valid.length ? valid : [...known])]);
		return [...set];
	};

	return defineConnector({
		manifest: {
			name: 'supabase',
			label: 'Supabase',
			contractVersion: CONTRACT_VERSION,
			auth: { kind: 'apiKey' },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: true,
				changes: 'none',
				create: true,
				update: true,
				delete: true,
				webhooks: false,
				actions: false,
			},
			classificationHints: true,
			limits: { maxPageSize: MAX_PAGE, maxBatchWrite: 100 },
		},
		keySite: {
			label: 'Supabase project URL',
			placeholder: 'https://your-project.supabase.co',
			help: 'Found in Supabase Dashboard → Project Settings → API.',
			normalize: normalizeSupabaseSite,
		},
		keyHelp:
			'Paste your Supabase service_role (or sb_secret_…) key from Settings → API. Sharable stores it encrypted in KMS and never sends it to browsers.',

		async catalog(ctx, req) {
			const tables = await loadTables(ctx);
			const selected = req.object
				? [tables.get(req.object)].filter((x): x is TableMeta => Boolean(x))
				: [...tables.values()];
			if (req.object && selected.length === 0) {
				throw new ConnectorError('not_found', `Supabase table '${req.object}' was not found.`);
			}
			const objects: CatalogObject[] = selected.map((t) => {
				const fields: CatalogField[] | undefined = req.object
					? t.columns.map((c) => {
							const isPk = c.nativeName === t.primaryKey;
							return {
								name: c.apiName,
								label: c.label,
								type: c.type,
								required: c.required,
								createable: !isPk,
								updateable: !isPk,
								capabilities: defaultCapabilities(c.type),
								...(c.options ? { options: c.options.map((v) => ({ value: v, label: humanize(v) })) } : {}),
								classification: suggestClassification(c.apiName, c.type),
								source: { connector: 'supabase', nativeName: c.nativeName, nativeType: c.nativeType },
							};
						})
					: undefined;
				return {
					name: t.name,
					label: humanize(t.name),
					capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
					...(fields ? { fields } : {}),
				};
			});
			return { objects };
		},

		records: {
			async query(ctx, req: QueryRequest) {
				const t = await tableOf(ctx, req.object);
				const known = new Set(t.columns.map((c) => c.nativeName));
				const fields = selectFields(t, req.fields);
				const pageSize = Math.min(Math.max(1, req.pageSize), MAX_PAGE);
				const offset = req.cursor ? Math.max(0, Number.parseInt(req.cursor, 10) || 0) : 0;

				const params = new URLSearchParams();
				params.set('select', fields.join(','));
				encodeFilter(req.filter, known, params);

				if (req.search?.trim()) {
					const textCols = t.columns.filter((c) => c.type === 'text' || c.type === 'email').map((c) => c.nativeName);
					if (textCols.length) {
						const term = req.search.trim().replace(/[*,()]/g, '');
						params.append('or', `(${textCols.map((c) => `${c}.ilike.*${term}*`).join(',')})`);
					}
				}

				const orders: string[] = [];
				for (const s of req.sort ?? []) {
					if (known.has(s.field)) orders.push(`${s.field}.${s.direction === 'desc' ? 'desc' : 'asc'}.nullslast`);
				}
				orders.push(`${t.primaryKey}.asc`);
				params.set('order', orders.join(','));
				params.set('limit', String(pageSize + 1));
				params.set('offset', String(offset));

				const rows = await pgRest<Record<string, unknown>[]>(
					ctx,
					`/${encodeURIComponent(t.name)}?${params.toString()}`,
				);
				const hasMore = rows.length > pageSize;
				const slice = hasMore ? rows.slice(0, pageSize) : rows;
				return {
					items: slice.map((r) => toVendorRecord(t, r, req.fields.length ? req.fields : fields)),
					pagination: {
						hasMore,
						...(hasMore ? { cursor: String(offset + pageSize) } : {}),
						pageSize,
					},
				};
			},

			async get(ctx, req) {
				if (req.ids.length === 0) return [];
				const t = await tableOf(ctx, req.object);
				const fields = selectFields(t, req.fields);
				const params = new URLSearchParams();
				params.set('select', fields.join(','));
				params.set(t.primaryKey, `in.(${req.ids.map((id) => quotePostgrest(id)).join(',')})`);
				const rows = await pgRest<Record<string, unknown>[]>(
					ctx,
					`/${encodeURIComponent(t.name)}?${params.toString()}`,
				);
				return rows.map((r) => toVendorRecord(t, r, req.fields.length ? req.fields : fields));
			},

			async aggregate(ctx, req: AggregateRequest): Promise<AggregateRow[]> {
				const t = await tableOf(ctx, req.object);
				const known = new Set(t.columns.map((c) => c.nativeName));
				const needed = new Set<string>([t.primaryKey]);
				for (const g of req.groupBy) {
					if (!known.has(g.field)) throw new ConnectorError('bad_request', `Unknown group field '${g.field}'.`);
					needed.add(g.field);
				}
				for (const m of req.measures) {
					if (m.field) {
						if (!known.has(m.field)) throw new ConnectorError('bad_request', `Unknown measure field '${m.field}'.`);
						needed.add(m.field);
					}
				}

				const params = new URLSearchParams();
				params.set('select', [...needed].join(','));
				encodeFilter(req.filter, known, params);
				params.set('limit', String(MAX_AGG_SCAN));

				const rows = await pgRest<Record<string, unknown>[]>(
					ctx,
					`/${encodeURIComponent(t.name)}?${params.toString()}`,
				);

				const groups = new Map<string, { keyVals: Record<string, unknown>; rows: Record<string, unknown>[] }>();
				for (const row of rows) {
					const keyVals: Record<string, unknown> = {};
					const parts: string[] = [];
					for (const g of req.groupBy) {
						const v = g.bucket ? bucketDate(row[g.field], g.bucket) : (row[g.field] ?? null);
						keyVals[g.field] = v;
						parts.push(JSON.stringify(v));
					}
					const k = parts.join('|');
					let bucket = groups.get(k);
					if (!bucket) {
						bucket = { keyVals, rows: [] };
						groups.set(k, bucket);
					}
					bucket.rows.push(row);
				}

				const result: AggregateRow[] = [];
				for (const { keyVals, rows: grpRows } of groups.values()) {
					const out: AggregateRow = { ...keyVals };
					for (const m of req.measures) {
						if (m.fn === 'count') {
							out[m.name] = grpRows.length;
						} else if (m.fn === 'countDistinct' && m.field) {
							out[m.name] = new Set(grpRows.map((r) => r[m.field!]).filter((v) => v !== null && v !== undefined)).size;
						} else if (m.field) {
							const nums = grpRows.map((r) => Number(r[m.field!])).filter((n) => Number.isFinite(n));
							if (nums.length === 0) out[m.name] = null;
							else if (m.fn === 'sum') out[m.name] = nums.reduce((a, b) => a + b, 0);
							else if (m.fn === 'avg') out[m.name] = nums.reduce((a, b) => a + b, 0) / nums.length;
							else if (m.fn === 'min') out[m.name] = Math.min(...nums);
							else if (m.fn === 'max') out[m.name] = Math.max(...nums);
						}
					}
					result.push(out);
				}

				if (req.sort?.length) {
					result.sort((a, b) => {
						for (const s of req.sort ?? []) {
							const av = a[s.field];
							const bv = b[s.field];
							if (av === bv) continue;
							const dir = s.direction === 'desc' ? -1 : 1;
							if (av === null || av === undefined) return 1;
							if (bv === null || bv === undefined) return -1;
							return av < bv ? -dir : dir;
						}
						return 0;
					});
				}
				return req.limit ? result.slice(0, req.limit) : result;
			},

			async create(ctx, req): Promise<WriteResult[]> {
				const t = await tableOf(ctx, req.object);
				const results: WriteResult[] = [];
				for (const rec of req.records) {
					try {
						const created = await pgRest<Record<string, unknown>[]>(ctx, `/${encodeURIComponent(t.name)}`, {
							method: 'POST',
							body: JSON.stringify(rec.values),
							extraHeaders: { prefer: 'return=representation' },
						});
						const row = created?.[0];
						results.push({ ref: rec.clientId, ok: true, id: String(row?.[t.primaryKey] ?? '') });
					} catch (e) {
						results.push({
							ref: rec.clientId,
							ok: false,
							error: { message: e instanceof Error ? e.message : String(e) },
						});
					}
				}
				return results;
			},

			async update(ctx, req): Promise<WriteResult[]> {
				const t = await tableOf(ctx, req.object);
				const results: WriteResult[] = [];
				for (const rec of req.records) {
					try {
						const params = new URLSearchParams();
						params.set(t.primaryKey, `eq.${rec.id}`);
						await pgRest<Record<string, unknown>[]>(ctx, `/${encodeURIComponent(t.name)}?${params.toString()}`, {
							method: 'PATCH',
							body: JSON.stringify(rec.values),
							extraHeaders: { prefer: 'return=representation' },
						});
						results.push({ ref: rec.id, ok: true, id: rec.id });
					} catch (e) {
						results.push({
							ref: rec.id,
							ok: false,
							error: { message: e instanceof Error ? e.message : String(e) },
						});
					}
				}
				return results;
			},

			async delete(ctx, req): Promise<WriteResult[]> {
				const t = await tableOf(ctx, req.object);
				const results: WriteResult[] = [];
				for (const id of req.ids) {
					try {
						const params = new URLSearchParams();
						params.set(t.primaryKey, `eq.${id}`);
						await pgRest<void>(ctx, `/${encodeURIComponent(t.name)}?${params.toString()}`, {
							method: 'DELETE',
						});
						results.push({ ref: id, ok: true, id });
					} catch (e) {
						results.push({
							ref: id,
							ok: false,
							error: { message: e instanceof Error ? e.message : String(e) },
						});
					}
				}
				return results;
			},
		},
	});
}

export { generateSupabaseLockdownSql, type LockdownOptions } from './lockdown.ts';
