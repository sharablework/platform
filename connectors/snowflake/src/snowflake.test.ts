import type { CallContext } from '@sharablework/connector-sdk';
import { runContractSuite } from '@sharablework/connector-sdk/contract';
import { beforeAll, describe, expect, it } from 'vitest';
import { type FakeSnowflake, fakeSnowflake } from './fake.ts';
import { decode, normaliseAccount, snowflakeConnector } from './index.ts';

const sf = snowflakeConnector();
let fake: FakeSnowflake;
const ready = fakeSnowflake().then((f) => {
	fake = f;
	return f;
});
const ctx = async (): Promise<CallContext> => {
	const f = await ready;
	return { credential: { apiKey: f.token, site: f.host }, fetch: f.fetch };
};
const ORDERS = 'DEMO.SALES.ORDERS';

runContractSuite({ connector: sf, context: ctx, object: ORDERS, filterField: { name: 'REGION', value: 'EMEA' } });

beforeAll(async () => {
	await ready;
});

describe('Snowflake connector', () => {
	it('sends the token only to a Snowflake account address', () => {
		expect(normaliseAccount('XY12345.us-east-2.aws')).toBe('xy12345.us-east-2.aws.snowflakecomputing.com');
		expect(normaliseAccount('https://myorg-acct.snowflakecomputing.com/console')).toBe(
			'myorg-acct.snowflakecomputing.com',
		);
		// Whatever is typed, the address stays under snowflakecomputing.com.
		expect(normaliseAccount('evil.example.com/x?.snowflakecomputing.com')).toBe(
			'evil.example.com.snowflakecomputing.com',
		);
		expect(() => normaliseAccount('evil.example.com:443@x')).toThrow(/isn't a Snowflake/);
		expect(() => normaliseAccount('a b')).toThrow();
	});

	it('decodes the SQL API’s values into the uniform model', () => {
		expect(decode('20444', { name: 'D', type: 'date' })).toBe('2025-12-22');
		expect(decode('1700000000.500000000', { name: 'T', type: 'timestamp_ntz' })).toBe('2023-11-14T22:13:20.500Z');
		expect(decode('12.50', { name: 'N', type: 'fixed', scale: 2 })).toBe(12.5);
		expect(decode('true', { name: 'B', type: 'boolean' })).toBe(true);
		expect(decode('{"a":1}', { name: 'V', type: 'variant' })).toEqual({ a: 1 });
		expect(decode('3723', { name: 'T', type: 'time' })).toBe('01:02:03');
	});

	it('lists tables and maps columns to the uniform types, with the primary key as the id', async () => {
		const c = await ctx();
		const list = (await sf.catalog(c, {})).objects.map((o) => o.name);
		expect(list).toEqual(['DEMO.SALES.ORDERS', 'DEMO.SALES.EVENTS']);
		const [obj] = (await sf.catalog(c, { object: ORDERS })).objects;
		const by = Object.fromEntries((obj?.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(by.ID).toMatchObject({ name: 'orders_id', type: 'number' });
		expect(by.CREATED_AT).toMatchObject({ name: 'orders_created_at' });
		expect(by.ORDERED_ON).toMatchObject({ name: 'ordered_on', type: 'date' });
		expect(by.CREATED_AT).toMatchObject({ type: 'datetime' });
		expect(by.PAID).toMatchObject({ type: 'boolean' });
		const page = await sf.records.query?.(c, { object: ORDERS, fields: ['CUSTOMER', 'ORDERED_ON'], pageSize: 2 });
		expect(page?.items[0]).toEqual({ id: '1', values: { CUSTOMER: 'Acme', ORDERED_ON: '2026-10-03' } });
		expect(page?.pagination).toMatchObject({ hasMore: true, cursor: '2' });
	});

	it('binds every value, never splicing it into the SQL', async () => {
		const c = await ctx();
		const sneaky = "x' or 1=1 --";
		const r = await sf.records.query?.(c, {
			object: ORDERS,
			fields: ['CUSTOMER'],
			filter: { field: 'CUSTOMER', op: 'eq', value: sneaky },
			pageSize: 10,
		});
		expect(r?.items).toEqual([]);
		expect(fake.statements.at(-1)).not.toContain(sneaky);
	});

	it('runs summaries in Snowflake: groups, buckets and measures', async () => {
		const c = await ctx();
		const rows = await sf.records.aggregate?.(c, {
			object: ORDERS,
			groupBy: [{ field: 'ORDERED_ON', bucket: 'month' }],
			measures: [
				{ name: 'orders', fn: 'count' },
				{ name: 'total', fn: 'sum', field: 'AMOUNT' },
			],
			filter: { field: 'PAID', op: 'eq', value: true },
		});
		expect(rows).toEqual([
			{ ORDERED_ON: '2026-10-01', orders: 1, total: 1200.5 },
			{ ORDERED_ON: '2026-11-01', orders: 2, total: 1055.25 },
			{ ORDERED_ON: '2026-12-01', orders: 1, total: 50 },
		]);
		expect(fake.statements.at(-1)).toMatch(/group by DATE_TRUNC\('month', t\."ORDERED_ON"\)/);
	});

	it('reads a table without a primary key, by a hash of each row', async () => {
		const c = await ctx();
		const page = await sf.records.query?.(c, { object: 'DEMO.SALES.EVENTS', fields: ['KIND'], pageSize: 10 });
		expect(page?.items.map((i) => i.values.KIND).sort()).toEqual(['login', 'logout']);
		const id = page?.items[0]?.id as string;
		const got = await sf.records.get?.(c, { object: 'DEMO.SALES.EVENTS', ids: [id], fields: ['KIND'] });
		expect(got).toEqual([page?.items[0]]);
	});

	it('says when the token is refused', async () => {
		const c = await ctx();
		await expect(sf.catalog({ ...c, credential: { apiKey: 'wrong', site: fake.host } }, {})).rejects.toMatchObject({
			problem: 'credentials_expired',
		});
	});
});
