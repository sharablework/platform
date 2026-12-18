// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Snowflake (phase 6 warehouse connectors) against a fake account: connect with an access token at the account's
 * address, add a table as a live table, read and filter it as Snowflake rows, and run summaries in Snowflake itself.
 */
import { connectorsPort, fakeSnowflakeHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
let connection: string;
const handle = fakeSnowflakeHandle();
const statements: string[] = [];
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	// Keep the statements the connector sends, to see what ran in Snowflake.
	const watched = {
		...handle,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.body) statements.push(JSON.parse(String(init.body)).statement);
			return handle.fetch(input, init);
		}) as typeof fetch,
	};
	env = await startTestEnv({ host: { connectors: connectorsPort(new Map([['snowflake', watched]])) } });
	maker = await signUp(env, 'analyst@example.com', 'Ana Lyst');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('Snowflake', () => {
	it('connects with an access token at the account’s address', async () => {
		const list = await ok(maker.request('GET', admin('/connections')));
		expect(list.available).toEqual([
			expect.objectContaining({
				name: 'snowflake',
				auth: 'apiKey',
				site: expect.objectContaining({ label: 'Snowflake account' }),
			}),
		]);
		const wrong = await maker.request('POST', admin('/connections/start'), {
			connector: 'snowflake',
			apiKey: 'not-the-token',
			site: 'acme-demo',
		});
		expect(wrong.status).toBe(422);
		const noSite = await maker.request('POST', admin('/connections/start'), {
			connector: 'snowflake',
			apiKey: 'fake-snowflake-pat',
		});
		expect(noSite.status).toBe(422);
		const r = await ok(
			maker.request('POST', admin('/connections/start'), {
				connector: 'snowflake',
				apiKey: 'fake-snowflake-pat',
				site: 'https://ACME-DEMO.snowflakecomputing.com/',
			}),
		);
		connection = r.connection;
		expect(connection).toMatch(/^con_/);
	});

	it('adds a table as a live table, and reads it filtered and sorted', async () => {
		const objects = (await ok(maker.request('GET', admin(`/connections/${connection}/catalog`)))).objects;
		expect(objects.map((o: any) => o.name)).toContain('DEMO.SALES.ORDERS');
		const installed = await ok(
			maker.request('POST', admin(`/connections/${connection}/install`), { object: 'DEMO.SALES.ORDERS' }),
		);
		expect(installed).toMatchObject({ table: 'orders', storage: 'live' });
		const all = await ok(maker.request('GET', admin('/records/orders?limit=50')));
		expect(all.items).toHaveLength(6);
		expect(all.items.find((x: any) => x.customer === 'Acme')).toMatchObject({ region: 'EMEA', paid: true });
		const filter = encodeURIComponent(JSON.stringify({ field: 'region', op: 'eq', value: 'EMEA' }));
		const sort = '-amount';
		const emea = await ok(maker.request('GET', admin(`/records/orders?filter=${filter}&sort=${sort}`)));
		expect(emea.items.map((x: any) => x.amount)).toEqual([1200.5, 410, 75.25]);
		expect(statements.at(-1)).toMatch(/where "REGION" = \? order by "AMOUNT" DESC/i);
		// A warehouse is for reading.
		expect((await maker.request('POST', admin('/records/orders'), { customer: 'New' })).status).toBeGreaterThanOrEqual(
			400,
		);
	});

	it('runs summaries in Snowflake, sending back only the answer', async () => {
		await ok(
			maker.request('PUT', admin('/queries/sales_by_region'), {
				recordType: 'orders',
				groupBy: [{ field: 'region' }],
				measures: [
					{ name: 'orders', fn: 'count' },
					{ name: 'total', fn: 'sum', field: 'amount' },
				],
				sort: [{ field: 'total', direction: 'desc' }],
			}),
		);
		const r = await ok(maker.request('GET', admin('/records/_queries/sales_by_region')));
		expect(r.rows).toEqual([
			{ region: 'EMEA', orders: 3, total: 1685.75 },
			{ region: 'APAC', orders: 1, total: 980 },
			{ region: 'AMER', orders: 1, total: 300 },
			{ region: null, orders: 1, total: 50 },
		]);
		expect(statements.at(-1)).toMatch(
			/^select t\."REGION" as G0, COUNT\(\*\) as M0, SUM\(t\."AMOUNT"\) as M1 from "DEMO"\."SALES"\."ORDERS"/,
		);
		expect(statements.at(-1)).toMatch(/group by t\."REGION"/);
	});
});
