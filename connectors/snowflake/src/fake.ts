/**
 * A fake Snowflake for tests and local development: the SQL API (`POST /api/v2/statements`) on an account with one
 * database (DEMO.SALES: ORDERS with a primary key, EVENTS without), its SQL run by an embedded Postgres (PGlite),
 * and answers encoded as Snowflake encodes them (numbers and dates as strings, dates as days since 1970…). It checks
 * the token and keeps every statement, so tests can see what ran in "Snowflake".
 */

export const FAKE_SNOWFLAKE_HOST = 'acme-demo.snowflakecomputing.com';
export const FAKE_SNOWFLAKE_TOKEN = 'fake-snowflake-pat';

export interface FakeSnowflake {
	fetch: typeof fetch;
	host: string;
	token: string;
	/** Every statement run, in order. */
	statements: string[];
	/** Run SQL in the fake's own database (to add rows in a test). */
	sql(statement: string, params?: unknown[]): Promise<unknown>;
}

const TYPE: Record<number, { type: string; scale?: number }> = {
	16: { type: 'boolean' },
	20: { type: 'fixed', scale: 0 },
	21: { type: 'fixed', scale: 0 },
	23: { type: 'fixed', scale: 0 },
	700: { type: 'real' },
	701: { type: 'real' },
	1700: { type: 'fixed', scale: 2 },
	25: { type: 'text' },
	1043: { type: 'text' },
	1082: { type: 'date' },
	1114: { type: 'timestamp_ntz' },
	1184: { type: 'timestamp_ntz' },
	3802: { type: 'variant' },
};

const PG_TO_SNOWFLAKE: Record<string, string> = {
	integer: 'NUMBER',
	bigint: 'NUMBER',
	numeric: 'NUMBER',
	'double precision': 'FLOAT',
	text: 'TEXT',
	'character varying': 'TEXT',
	boolean: 'BOOLEAN',
	date: 'DATE',
	'timestamp without time zone': 'TIMESTAMP_NTZ',
	'timestamp with time zone': 'TIMESTAMP_TZ',
	jsonb: 'VARIANT',
};

function encode(v: unknown, type: string): string | null {
	if (v === null || v === undefined) return null;
	if (type === 'date') {
		const d = v instanceof Date ? v : new Date(`${String(v)}T00:00:00Z`);
		return String(Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000));
	}
	if (type === 'timestamp_ntz') {
		const d = v instanceof Date ? v : new Date(String(v));
		return (d.getTime() / 1000).toFixed(9);
	}
	if (type === 'boolean') return v ? 'true' : 'false';
	if (type === 'variant') return JSON.stringify(v);
	return String(v);
}

export async function fakeSnowflake(): Promise<FakeSnowflake> {
	// Loaded only when a fake is made: the embedded Postgres is for tests and local development.
	const { PGlite } = (await import('@electric-sql/pglite')) as typeof import('@electric-sql/pglite');
	const db = new PGlite();
	await db.exec(`
		create schema sf;
		create table sf."ORDERS" (
			"ID" integer primary key,
			"CUSTOMER" text not null,
			"REGION" text,
			"AMOUNT" numeric(12, 2),
			"ORDERED_ON" date,
			"PAID" boolean,
			"CREATED_AT" timestamp
		);
		insert into sf."ORDERS" values
			(1, 'Acme', 'EMEA', 1200.50, '2026-10-03', true, '2026-10-03 09:00:00'),
			(2, 'Bluebird', 'AMER', 300.00, '2026-10-15', false, '2026-10-15 10:30:00'),
			(3, 'Cedar', 'EMEA', 75.25, '2026-11-02', true, '2026-11-02 08:15:00'),
			(4, 'Delta', 'APAC', 980.00, '2026-11-20', true, '2026-11-20 16:45:00'),
			(5, 'Acme', 'EMEA', 410.00, '2026-12-01', false, '2026-12-01 11:00:00'),
			(6, 'Echo', null, 50.00, '2026-12-05', true, '2026-12-05 12:00:00');
		create table sf."EVENTS" ("KIND" text, "AT" timestamp);
		insert into sf."EVENTS" values ('login', '2026-12-01 09:00:00'), ('logout', '2026-12-01 17:00:00');
	`);
	const statements: string[] = [];
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const answer = (columns: { name: string; type: string; scale?: number }[], data: (string | null)[][]) =>
		json(200, {
			code: '090001',
			statementHandle: crypto.randomUUID(),
			resultSetMetaData: { numRows: data.length, rowType: columns, partitionInfo: [{ rowCount: data.length }] },
			data,
		});

	async function run(statement: string, bindings: Record<string, { type: string; value: string }>) {
		const s = statement.trim();
		if (/^select current_user\(\)/i.test(s))
			return answer(
				[
					{ name: 'CURRENT_USER()', type: 'text' },
					{ name: 'CURRENT_ROLE()', type: 'text' },
					{ name: 'CURRENT_WAREHOUSE()', type: 'text' },
				],
				[['ANA', 'ANALYST', 'COMPUTE_WH']],
			);
		const show = /^show (tables|views) in account$/i.exec(s);
		if (show) {
			const cols = [
				{ name: 'name', type: 'text' },
				{ name: 'database_name', type: 'text' },
				{ name: 'schema_name', type: 'text' },
				{ name: 'rows', type: 'fixed', scale: 0 },
			];
			if (show[1]?.toLowerCase() === 'views') return answer(cols, []);
			const r = await db.query<{ t: string; n: number }>(
				`select relname as t, (select count(*) from sf."ORDERS")::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'sf' and c.relkind = 'r' order by relname desc`,
			);
			return answer(
				cols,
				r.rows.map((row) => [row.t, 'DEMO', 'SALES', null]),
			);
		}
		if (/information_schema\.columns/i.test(s)) {
			const table = bindings['2']?.value ?? '';
			const r = await db.query<{
				column_name: string;
				data_type: string;
				is_nullable: string;
				numeric_scale: number | null;
			}>(
				`select column_name, data_type, is_nullable, numeric_scale from information_schema.columns where table_schema = 'sf' and table_name = $1 order by ordinal_position`,
				[table],
			);
			return answer(
				[
					{ name: 'COLUMN_NAME', type: 'text' },
					{ name: 'DATA_TYPE', type: 'text' },
					{ name: 'IS_NULLABLE', type: 'text' },
					{ name: 'NUMERIC_SCALE', type: 'fixed', scale: 0 },
					{ name: 'COMMENT', type: 'text' },
				],
				r.rows.map((c) => [
					c.column_name,
					PG_TO_SNOWFLAKE[c.data_type] ?? c.data_type.toUpperCase(),
					c.is_nullable,
					c.numeric_scale === null ? null : String(c.numeric_scale),
					null,
				]),
			);
		}
		const pk = /^show primary keys in table .*"([^"]+)"$/i.exec(s);
		if (pk) {
			const r = await db.query<{ column_name: string }>(
				`select a.attname as column_name from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey) where i.indisprimary and n.nspname = 'sf' and c.relname = $1`,
				[pk[1]],
			);
			return answer(
				[
					{ name: 'table_name', type: 'text' },
					{ name: 'column_name', type: 'text' },
				],
				r.rows.map((x) => [pk[1] ?? '', x.column_name]),
			);
		}
		// Snowflake SQL that Postgres runs as is, once it points at the fake's schema.
		let n = 0;
		const pgSql = s
			.replace(/"DEMO"\."SALES"\./g, 'sf.')
			.replace(/HASH\(t\.\*\)/g, 'hashtext(row_to_json(t)::text)')
			.replace(/\?/g, () => `$${++n}`);
		const params = Object.keys(bindings)
			.sort((a, b) => Number(a) - Number(b))
			.map((k) => {
				const b = bindings[k] as { type: string; value: string };
				return b.type === 'FIXED' || b.type === 'REAL'
					? Number(b.value)
					: b.type === 'BOOLEAN'
						? b.value === 'true'
						: b.value;
			});
		const r = await db.query<Record<string, unknown>>(pgSql, params, { rowMode: 'object' });
		const columns = r.fields.map((f) => ({ name: f.name.toUpperCase(), ...(TYPE[f.dataTypeID] ?? { type: 'text' }) }));
		return answer(
			columns,
			r.rows.map((row) => r.fields.map((f, i) => encode(row[f.name], columns[i]?.type ?? 'text'))),
		);
	}

	const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.host !== FAKE_SNOWFLAKE_HOST) return json(404, { message: 'Unknown account' });
		const h = new Headers(init?.headers);
		if (h.get('authorization') !== `Bearer ${FAKE_SNOWFLAKE_TOKEN}`)
			return json(401, { code: '390303', message: 'Invalid OAuth access token.' });
		if (h.get('x-snowflake-authorization-token-type') !== 'PROGRAMMATIC_ACCESS_TOKEN')
			return json(401, { message: 'Missing token type.' });
		if (url.pathname !== '/api/v2/statements' || init?.method !== 'POST') return json(404, { message: 'Not found' });
		const body = JSON.parse(String(init.body ?? '{}')) as {
			statement: string;
			bindings?: Record<string, { type: string; value: string }>;
		};
		statements.push(body.statement);
		try {
			return await run(body.statement, body.bindings ?? {});
		} catch (e) {
			return json(422, { code: '002003', message: `SQL compilation error: ${(e as Error).message}` });
		}
	}) as typeof fetch;

	return {
		fetch: f,
		host: FAKE_SNOWFLAKE_HOST,
		token: FAKE_SNOWFLAKE_TOKEN,
		statements,
		sql: (statement, params) => db.query(statement, params),
	};
}
