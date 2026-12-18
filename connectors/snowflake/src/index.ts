/**
 * The Snowflake connector (spec §4, phase 6 "warehouse connectors with aggregate push-down").
 *
 * - **Sign-in**: a programmatic access token of a Snowflake user, at the customer's account address
 *   (`<account>.snowflakecomputing.com`, normalised and checked: the token goes nowhere else). Reads run as that
 *   user, with their role and default warehouse.
 * - **Catalog**: the tables and views the user can see (`SHOW … IN ACCOUNT`), as `DATABASE.SCHEMA.TABLE`; columns from
 *   the database's INFORMATION_SCHEMA, mapped to the uniform types.
 * - **Reads**: the SQL API (`/api/v2/statements`), with filters, sorts and search as SQL and every value bound, never
 *   spliced in. A record's id is the table's primary key when it has a single-column one, else a hash of the row.
 * - **Summaries** run in Snowflake as `GROUP BY` queries (push-down): only the answer comes back.
 * - Read-only: warehouses are for reading here.
 */
import {
	type AggregateRequest,
	type CallContext,
	type CatalogField,
	type CatalogObject,
	CONTRACT_VERSION,
	type Connector,
	ConnectorError,
	type QueryRequest,
	type VendorRecord,
} from '@sharablework/connector-sdk';
import {
	defaultCapabilities,
	type FieldType,
	type Filter,
	humanize,
	RESERVED_FIELD_NAMES,
	toApiName,
} from '@sharablework/metadata';

/** Databases that are Snowflake's own, not the customer's data. */
const SYSTEM_DATABASES = new Set(['SNOWFLAKE']);
const MAX_OBJECTS = 500;
const ID = '__UL_ID';

/** `xy12345.us-east-2.aws`, `orgname-account`, or a full URL → `<that>.snowflakecomputing.com`. */
export function normaliseAccount(input: string): string {
	let host = input.trim().toLowerCase();
	host = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
	if (!host.endsWith('.snowflakecomputing.com')) host = `${host}.snowflakecomputing.com`;
	if (!/^[a-z0-9][a-z0-9._-]*\.snowflakecomputing\.com$/.test(host))
		throw new Error(`'${input}' isn't a Snowflake account address, like xy12345.us-east-2.aws or myorg-myaccount.`);
	return host;
}

const quote = (id: string) => `"${id.replace(/"/g, '""')}"`;
/** `DB.SCHEMA.TABLE` → `"DB"."SCHEMA"."TABLE"` (names may contain dots only when quoted; split on the first two). */
function objectParts(object: string): [string, string, string] {
	const a = object.indexOf('.');
	const b = object.indexOf('.', a + 1);
	if (a < 1 || b < 0) throw new ConnectorError('not_found', `'${object}' isn't DATABASE.SCHEMA.TABLE.`);
	return [object.slice(0, a), object.slice(a + 1, b), object.slice(b + 1)];
}
const qualified = (object: string) => objectParts(object).map(quote).join('.');

interface RowType {
	name: string;
	type: string;
	scale?: number;
}

interface StatementResult {
	columns: RowType[];
	rows: Record<string, unknown>[];
}

type Binding = { type: 'TEXT' | 'FIXED' | 'REAL' | 'BOOLEAN'; value: string };

/** One value from the SQL API (always a string or null) in the uniform model. */
export function decode(v: unknown, col: RowType): unknown {
	if (v === null || v === undefined) return null;
	const s = String(v);
	switch (col.type.toLowerCase()) {
		case 'fixed':
		case 'real':
			return Number(s);
		case 'boolean':
			return s === 'true' || s === '1';
		case 'date':
			return new Date(Number(s) * 86_400_000).toISOString().slice(0, 10);
		case 'timestamp_ntz':
		case 'timestamp_ltz':
			return new Date(Math.round(Number(s) * 1000)).toISOString();
		case 'timestamp_tz': {
			// "<seconds> <offset minutes + 1440>"
			const [sec] = s.split(' ');
			return new Date(Math.round(Number(sec) * 1000)).toISOString();
		}
		case 'time': {
			const t = Math.floor(Number(s));
			const p = (n: number) => String(n).padStart(2, '0');
			return `${p(Math.floor(t / 3600))}:${p(Math.floor((t % 3600) / 60))}:${p(t % 60)}`;
		}
		case 'variant':
		case 'object':
		case 'array':
			try {
				return JSON.parse(s);
			} catch {
				return s;
			}
		default:
			return s;
	}
}

/** A column's Snowflake type → the uniform type, or undefined when it has none yet. */
export function uniformType(dataType: string, scale: number | null): FieldType | undefined {
	const t = dataType.toUpperCase();
	if (['NUMBER', 'DECIMAL', 'NUMERIC', 'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'BYTEINT'].includes(t))
		return 'number';
	if (['FLOAT', 'FLOAT4', 'FLOAT8', 'DOUBLE', 'DOUBLE PRECISION', 'REAL'].includes(t)) return 'number';
	if (['TEXT', 'VARCHAR', 'STRING', 'CHAR', 'CHARACTER', 'NCHAR', 'NVARCHAR'].includes(t)) return 'text';
	if (t === 'BOOLEAN') return 'boolean';
	if (t === 'DATE') return 'date';
	if (t.startsWith('TIMESTAMP') || t === 'DATETIME') return 'datetime';
	if (t === 'TIME') return 'time';
	if (['VARIANT', 'OBJECT', 'ARRAY'].includes(t)) return 'json';
	void scale;
	return undefined;
}

class Sql {
	readonly bindings: Record<string, Binding> = {};
	private n = 0;
	bind(v: unknown): string {
		this.n++;
		const value = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
		this.bindings[String(this.n)] = {
			type:
				typeof v === 'number' ? (Number.isInteger(v) ? 'FIXED' : 'REAL') : typeof v === 'boolean' ? 'BOOLEAN' : 'TEXT',
			value,
		};
		return '?';
	}
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** A filter (native field names) as SQL with bound values. */
export function whereSql(filter: Filter | undefined, sql: Sql, types: Map<string, FieldType>): string {
	if (!filter) return 'TRUE';
	if ('and' in filter)
		return filter.and.length ? `(${filter.and.map((f) => whereSql(f, sql, types)).join(' AND ')})` : 'TRUE';
	if ('or' in filter)
		return filter.or.length ? `(${filter.or.map((f) => whereSql(f, sql, types)).join(' OR ')})` : 'FALSE';
	if ('not' in filter) return `(NOT ${whereSql(filter.not, sql, types)})`;
	if (!types.has(filter.field))
		throw new ConnectorError('bad_request', `There is no column ${filter.field} to filter on.`, {
			fields: [filter.field],
		});
	const col = quote(filter.field);
	const v = filter.value as unknown;
	const text = types.get(filter.field) === 'text';
	switch (filter.op) {
		case 'eq':
			return `${col} = ${sql.bind(v)}`;
		case 'neq':
			return `(${col} <> ${sql.bind(v)} OR ${col} IS NULL)`;
		case 'contains':
			return `${col} ILIKE ${sql.bind(`%${likeEscape(String(v))}%`)}`;
		case 'startsWith':
			return `${col} ILIKE ${sql.bind(`${likeEscape(String(v))}%`)}`;
		case 'gt':
			return `${col} > ${sql.bind(v)}`;
		case 'gte':
			return `${col} >= ${sql.bind(v)}`;
		case 'lt':
			return `${col} < ${sql.bind(v)}`;
		case 'lte':
			return `${col} <= ${sql.bind(v)}`;
		case 'between': {
			const [a, b] = Array.isArray(v) ? v : [];
			return `${col} BETWEEN ${sql.bind(a)} AND ${sql.bind(b)}`;
		}
		case 'in':
		case 'notIn': {
			const list = Array.isArray(v) ? v : [v];
			if (!list.length) return filter.op === 'in' ? 'FALSE' : 'TRUE';
			return `${col} ${filter.op === 'in' ? 'IN' : 'NOT IN'} (${list.map((x) => sql.bind(x)).join(', ')})`;
		}
		case 'isEmpty':
			return text ? `(${col} IS NULL OR ${col} = '')` : `${col} IS NULL`;
		case 'isNotEmpty':
			return text ? `(${col} IS NOT NULL AND ${col} <> '')` : `${col} IS NOT NULL`;
		case 'lastDays':
			return `(${col} >= CURRENT_DATE - ${sql.bind(Number(v))} AND ${col} <= CURRENT_DATE)`;
		case 'nextDays':
			return `(${col} >= CURRENT_DATE AND ${col} <= CURRENT_DATE + ${sql.bind(Number(v))})`;
		default:
			throw new ConnectorError('bad_request', `Snowflake can't filter with '${filter.op}'.`);
	}
}

interface TableInfo {
	columns: { name: string; type: FieldType; nativeType: string; required: boolean; description?: string }[];
	/** The single-column primary key, when there is one. */
	key?: string;
}

export function snowflakeConnector(): Connector {
	const info = new Map<string, { at: number; info: TableInfo }>();

	async function run(
		ctx: CallContext,
		statement: string,
		bindings: Record<string, Binding> = {},
	): Promise<StatementResult> {
		const host = String(ctx.credential.site ?? '');
		const token = String(ctx.credential.apiKey ?? '');
		if (!host || !token) throw new ConnectorError('credentials_expired', 'Connect Snowflake again.');
		const headers = {
			authorization: `Bearer ${token}`,
			'x-snowflake-authorization-token-type': 'PROGRAMMATIC_ACCESS_TOKEN',
			'content-type': 'application/json',
			accept: 'application/json',
			'user-agent': 'Sharable/1',
		};
		let res = await ctx.fetch(`https://${host}/api/v2/statements`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				statement,
				timeout: 60,
				...(Object.keys(bindings).length ? { bindings } : {}),
				// Dates and times in ISO-friendly forms; the connector decodes them.
				parameters: { TIMEZONE: 'UTC' },
			}),
		});
		let body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		// Still running: ask again until it is done (the SQL API answers 202 with where to look).
		for (let i = 0; res.status === 202 && i < 60; i++) {
			await new Promise((r) => setTimeout(r, Math.min(250 * (i + 1), 2000)));
			res = await ctx.fetch(`https://${host}${String(body.statementStatusUrl ?? '')}`, { headers });
			body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		}
		if (res.status === 401 || res.status === 403)
			throw new ConnectorError('credentials_expired', String(body.message ?? 'Snowflake refused the token.'));
		if (res.status === 429) throw new ConnectorError('rate_limited', 'Snowflake asks to slow down.');
		if (!res.ok)
			throw new ConnectorError(
				res.status === 422 || res.status === 400 ? 'bad_request' : 'vendor_error',
				String(body.message ?? `Snowflake answered ${res.status}.`),
			);
		const meta = body.resultSetMetaData as
			| { rowType: { name: string; type: string; scale?: number }[]; partitionInfo?: unknown[] }
			| undefined;
		const columns = meta?.rowType ?? [];
		let data = (body.data as unknown[][] | undefined) ?? [];
		// Big answers come in partitions.
		for (let part = 1; part < (meta?.partitionInfo?.length ?? 1); part++) {
			const r = await ctx.fetch(`https://${host}/api/v2/statements/${String(body.statementHandle)}?partition=${part}`, {
				headers,
			});
			const more = (await r.json()) as { data?: unknown[][] };
			data = [...data, ...(more.data ?? [])];
		}
		return {
			columns,
			rows: data.map((row) => Object.fromEntries(columns.map((c, i) => [c.name, decode(row[i], c)]))),
		};
	}

	async function describe(ctx: CallContext, object: string): Promise<TableInfo> {
		const key = `${String(ctx.credential.site)}:${object}`;
		const hit = info.get(key);
		if (hit && Date.now() - hit.at < 60_000) return hit.info;
		const [db, schema, table] = objectParts(object);
		const sql = new Sql();
		const cols = await run(
			ctx,
			`select column_name, data_type, is_nullable, numeric_scale, comment from ${quote(db)}.information_schema.columns where table_schema = ${sql.bind(schema)} and table_name = ${sql.bind(table)} order by ordinal_position`,
			sql.bindings,
		);
		if (!cols.rows.length) throw new ConnectorError('not_found', `${object} isn't there, or this user can't see it.`);
		const columns = cols.rows.flatMap((r) => {
			const type = uniformType(
				String(r.DATA_TYPE ?? r.data_type),
				(r.NUMERIC_SCALE ?? r.numeric_scale) as number | null,
			);
			if (!type) return [];
			const comment = (r.COMMENT ?? r.comment) as string | null;
			return [
				{
					name: String(r.COLUMN_NAME ?? r.column_name),
					type,
					nativeType: String(r.DATA_TYPE ?? r.data_type),
					required: String(r.IS_NULLABLE ?? r.is_nullable) === 'NO',
					...(comment ? { description: comment } : {}),
				},
			];
		});
		const pk = await run(ctx, `show primary keys in table ${qualified(object)}`).catch(() => ({
			rows: [],
			columns: [],
		}));
		const keys = pk.rows.map((r) => String(r.column_name ?? r.COLUMN_NAME));
		const result: TableInfo = { columns, ...(keys.length === 1 ? { key: keys[0] } : {}) };
		info.set(key, { at: Date.now(), info: result });
		return result;
	}

	const idExpr = (t: TableInfo) => (t.key ? `CAST(t.${quote(t.key)} AS VARCHAR)` : 'CAST(HASH(t.*) AS VARCHAR)');

	async function select(
		ctx: CallContext,
		object: string,
		a: {
			fields: string[];
			filter?: Filter;
			extra?: (sql: Sql) => string;
			sort?: { field: string; direction?: string }[];
			limit: number;
			offset?: number;
			search?: string;
		},
	): Promise<VendorRecord[]> {
		const t = await describe(ctx, object);
		const known = new Map(t.columns.map((c) => [c.name, c.type]));
		const fields = a.fields.filter((f) => known.has(f));
		const sql = new Sql();
		const conds = [whereSql(a.filter, sql, known)];
		if (a.extra) conds.push(a.extra(sql));
		if (a.search?.trim()) {
			const text = t.columns.filter((c) => c.type === 'text').map((c) => quote(c.name));
			if (text.length) {
				const term = `%${likeEscape(a.search.trim())}%`;
				conds.push(`(${text.map((c) => `${c} ILIKE ${sql.bind(term)}`).join(' OR ')})`);
			}
		}
		const order = (a.sort ?? [])
			.filter((s) => known.has(s.field))
			.map((s) => `${quote(s.field)} ${s.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`);
		order.push(`${ID} ASC`);
		const r = await run(
			ctx,
			`select ${[...fields.map((f) => `t.${quote(f)}`), `${idExpr(t)} as ${ID}`].join(', ')} from ${qualified(object)} as t where ${conds.join(' AND ')} order by ${order.join(', ')} limit ${Math.max(1, Math.min(a.limit, 10_000))} offset ${Math.max(0, a.offset ?? 0)}`,
			sql.bindings,
		);
		return r.rows.map((row) => {
			const { [ID]: id, ...values } = row;
			return { id: String(id), values };
		});
	}

	return {
		manifest: {
			name: 'snowflake',
			label: 'Snowflake',
			contractVersion: CONTRACT_VERSION,
			auth: { kind: 'apiKey' },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: true,
				changes: 'none',
				create: false,
				update: false,
				delete: false,
				webhooks: false,
				actions: false,
			},
			limits: { maxPageSize: 1000, maxBatchWrite: 0 },
		},
		keySite: {
			label: 'Snowflake account',
			placeholder: 'xy12345.us-east-2.aws or myorg-myaccount',
			help: 'The start of the address you open Snowflake at, before .snowflakecomputing.com.',
			normalize: normaliseAccount,
		},
		keyHelp:
			'In Snowflake: your user menu → Settings → Authentication → Programmatic access tokens → Generate new token. The connection reads with that user’s role and default warehouse.',
		async catalog(ctx, req) {
			if (req.object) {
				const t = await describe(ctx, req.object);
				const [db, schema, table] = objectParts(req.object);
				const label = humanize(toApiName(table));
				const fields: CatalogField[] = [];
				const names = new Set<string>();
				const prefix = toApiName(table.toLowerCase()) || 'row';
				for (const c of t.columns) {
					let base = toApiName(c.name.toLowerCase()) || 'column';
					// Names Sharable keeps for every record (id, created_at…) get the table's name in front.
					if ((RESERVED_FIELD_NAMES as readonly string[]).includes(base)) base = `${prefix}_${base}`;
					let name = base;
					for (let i = 2; names.has(name); i++) name = `${base}_${i}`;
					names.add(name);
					fields.push({
						name,
						label: humanize(name),
						...(c.description ? { description: c.description } : {}),
						type: c.type,
						// The record id is the key already; a text key is also shown as the record's key.
						...(c.name === t.key && c.type === 'text' ? { role: 'key' as const } : {}),
						required: false,
						createable: false,
						updateable: false,
						capabilities: defaultCapabilities(c.type),
						source: { connector: 'snowflake', nativeName: c.name, nativeType: c.nativeType },
					});
				}
				const object: CatalogObject = {
					name: req.object,
					label,
					pluralLabel: label,
					description: `${db}.${schema}.${table} in Snowflake`,
					capabilities: { create: false, update: false, delete: false, query: true, aggregate: true },
					fields,
				};
				return { objects: [object] };
			}
			const list: CatalogObject[] = [];
			for (const kind of ['tables', 'views'] as const) {
				const r = await run(ctx, `show ${kind} in account`).catch((e) => {
					if (kind === 'views') return { rows: [], columns: [] };
					throw e;
				});
				for (const row of r.rows) {
					const db = String(row.database_name ?? '');
					if (!db || SYSTEM_DATABASES.has(db.toUpperCase())) continue;
					const name = `${db}.${String(row.schema_name)}.${String(row.name)}`;
					if (String(row.schema_name).toUpperCase() === 'INFORMATION_SCHEMA') continue;
					const label = humanize(toApiName(String(row.name)));
					list.push({
						name,
						label,
						pluralLabel: label,
						description: `${db}.${String(row.schema_name)} in Snowflake${kind === 'views' ? ' (a view)' : ''}`,
						capabilities: { create: false, update: false, delete: false, query: true, aggregate: true },
						...(row.rows !== undefined && row.rows !== null ? { recordCount: Number(row.rows) } : {}),
					});
					if (list.length >= MAX_OBJECTS) break;
				}
			}
			return { objects: list };
		},
		records: {
			async query(ctx, req: QueryRequest) {
				const offset = Number(req.cursor ?? 0) || 0;
				const rows = await select(ctx, req.object, {
					fields: req.fields,
					...(req.filter ? { filter: req.filter } : {}),
					...(req.sort ? { sort: req.sort } : {}),
					...(req.search ? { search: req.search } : {}),
					limit: req.pageSize + 1,
					offset,
				});
				const hasMore = rows.length > req.pageSize;
				return {
					items: rows.slice(0, req.pageSize),
					pagination: {
						hasMore,
						...(hasMore ? { cursor: String(offset + req.pageSize) } : {}),
						pageSize: req.pageSize,
					},
				};
			},
			async get(ctx, req) {
				if (!req.ids.length) return [];
				const t = await describe(ctx, req.object);
				return select(ctx, req.object, {
					fields: req.fields,
					extra: (sql) => `${idExpr(t)} in (${req.ids.map((id) => sql.bind(id)).join(', ')})`,
					limit: req.ids.length,
				});
			},
			// Summaries run in Snowflake (push-down): only the groups and their measures come back.
			async aggregate(ctx, req: AggregateRequest) {
				const t = await describe(ctx, req.object);
				const known = new Map(t.columns.map((c) => [c.name, c.type]));
				const sql = new Sql();
				const ALLOWED_BUCKETS = new Set(['day', 'week', 'month', 'quarter', 'year']);
				const ALLOWED_FNS: Record<string, string> = {
					sum: 'SUM',
					avg: 'AVG',
					min: 'MIN',
					max: 'MAX',
				};
				const groups = req.groupBy.map((g, i) => {
					if (!known.has(g.field)) throw new ConnectorError('bad_request', `There is no column ${g.field}.`);
					if (g.bucket && !ALLOWED_BUCKETS.has(g.bucket))
						throw new ConnectorError('bad_request', `Unsupported date bucket '${String(g.bucket)}'.`);
					const col = `t.${quote(g.field)}`;
					return { alias: `G${i}`, field: g.field, expr: g.bucket ? `DATE_TRUNC('${g.bucket}', ${col})` : col };
				});
				const measures = req.measures.map((m, i) => {
					if (m.field && !known.has(m.field)) throw new ConnectorError('bad_request', `There is no column ${m.field}.`);
					const col = m.field ? `t.${quote(m.field)}` : '*';
					let expr: string;
					if (m.fn === 'count') expr = m.field ? `COUNT(${col})` : 'COUNT(*)';
					else if (m.fn === 'countDistinct') expr = `COUNT(DISTINCT ${col})`;
					else if (m.fn in ALLOWED_FNS) expr = `${ALLOWED_FNS[m.fn]}(${col})`;
					else throw new ConnectorError('bad_request', `Unsupported aggregate function '${String(m.fn)}'.`);
					return { alias: `M${i}`, name: m.name, expr };
				});
				const order = (req.sort ?? []).flatMap((s) => {
					const g = groups.find((x) => x.field === s.field);
					const m = measures.find((x) => x.name === s.field);
					const alias = g?.alias ?? m?.alias;
					return alias ? [`${alias} ${s.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`] : [];
				});
				if (!order.length) order.push(...groups.map((g) => `${g.alias} ASC NULLS LAST`));
				const statement = `select ${[...groups.map((g) => `${g.expr} as ${g.alias}`), ...measures.map((m) => `${m.expr} as ${m.alias}`)].join(', ')} from ${qualified(req.object)} as t where ${whereSql(req.filter, sql, known)}${groups.length ? ` group by ${groups.map((g) => g.expr).join(', ')}` : ''}${order.length ? ` order by ${order.join(', ')}` : ''} limit ${Math.min(req.limit ?? 1000, 10_000)}`;
				const r = await run(ctx, statement, sql.bindings);
				return r.rows.map((row) => {
					const out: Record<string, unknown> = {};
					for (const g of groups) {
						const v = row[g.alias];
						// Buckets come back as timestamps: a date is enough.
						out[g.field] = g.alias && typeof v === 'string' && /T00:00:00/.test(v) ? v.slice(0, 10) : v;
					}
					for (const m of measures) out[m.name] = row[m.alias] === null ? null : Number(row[m.alias]);
					return out;
				});
			},
		},
	};
}
