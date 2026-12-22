// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Dashboard filters: page filter bars narrow summary queries by the columns each data type has, ignore columns a data
 * type doesn't have, handle relative date windows, and build filter parameters cleanly from column names via MCP.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

function day(offset: number): string {
	return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'dash@example.com', 'Dana Dashboard');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;

	await ok(
		maker.request('PUT', admin('/tables/sale'), {
			label: 'Sale',
			pluralLabel: 'Sales',
			storage: 'native',
			fields: [
				{ name: 'title', label: 'Title', type: 'text', required: true },
				{ name: 'owner', label: 'Owner', type: 'text' },
				{
					name: 'region',
					label: 'Region',
					type: 'select',
					options: ['North', 'South', 'East', 'West'].map((value) => ({ value, label: value })),
				},
				{
					name: 'stage',
					label: 'Stage',
					type: 'select',
					options: ['Open', 'Won', 'Lost'].map((value) => ({ value, label: value })),
				},
				{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
				{ name: 'close_date', label: 'Close date', type: 'date' },
			],
		}),
	);

	for (const row of [
		{ title: 'Northline renewal', owner: 'Ana', region: 'North', stage: 'Won', amount: 42_000, close_date: day(-40) },
		{ title: 'Southgate expansion', owner: 'Ben', region: 'South', stage: 'Won', amount: 65_000, close_date: day(-20) },
		{ title: 'Eastwood pilot', owner: 'Ana', region: 'East', stage: 'Open', amount: 18_000, close_date: day(15) },
		{ title: 'Westfield upgrade', owner: 'Cy', region: 'West', stage: 'Won', amount: 27_000, close_date: day(-5) },
		{ title: 'Northline add-on', owner: 'Ben', region: 'North', stage: 'Lost', amount: 9_000, close_date: day(-12) },
		{ title: 'Southgate support', owner: 'Cy', region: 'South', stage: 'Open', amount: 31_000, close_date: day(25) },
	]) {
		await ok(maker.request('POST', admin('/records/sale'), row));
	}

	await ok(
		maker.request('PUT', admin('/queries/sales_dashboard_won_total'), {
			label: 'Won total',
			recordType: 'sale',
			filter: { field: 'stage', op: 'eq', value: 'Won' },
			measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
		}),
	);

	await ok(
		maker.request('PUT', admin('/pages/sales_dashboard_dashboard'), {
			label: 'Dashboard',
			path: '/dashboard',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'metric',
									query: 'sales_dashboard_won_total',
									measure: 'value',
									title: 'Won',
									format: 'currency',
								},
							},
						],
					},
				],
			},
		}),
	);

	await ok(
		maker.request('PUT', admin('/apps/sales-dashboard'), {
			name: 'Sales dashboard',
			assets: ['sale', 'query:sales_dashboard_won_total', 'page:sales_dashboard_dashboard'],
			home: 'sales_dashboard_dashboard',
			navigation: [
				{ kind: 'page', page: 'sales_dashboard_dashboard', label: 'Dashboard' },
				{ kind: 'view', view: 'sale_list', label: 'Sales' },
			],
		}),
	);
	await ok(maker.request('POST', admin('/apps/sales-dashboard/publish')));
});

afterAll(async () => {
	await env?.stop();
});

describe('dashboard filters', () => {
	const query = (q: string, pageFilter?: unknown) =>
		ok(
			maker.request(
				'GET',
				`/api/w/${ws}/apps/sales-dashboard/v1/_queries/${q}${pageFilter ? `?pageFilter=${encodeURIComponent(JSON.stringify(pageFilter))}` : ''}`,
			),
		);

	it('narrows a summary by the page’s filters, where its data type has the column', async () => {
		const all = await query('sales_dashboard_won_total');
		expect(all.rows[0].value).toBe(134_000);
		const north = await query('sales_dashboard_won_total', [{ field: 'region', op: 'eq', value: 'North' }]);
		expect(north.rows[0].value).toBe(42_000);
		// A column the data type doesn't have is left out, not an error.
		const other = await query('sales_dashboard_won_total', [{ field: 'priority', op: 'eq', value: 'High' }]);
		expect(other.rows[0].value).toBe(134_000);
		// Periods on dates.
		const recent = await query('sales_dashboard_won_total', [{ field: 'close_date', op: 'lastDays', value: 30 }]);
		expect(recent.rows[0].value).toBe(92_000);
		const bad = await maker.request(
			'GET',
			`/api/w/${ws}/apps/sales-dashboard/v1/_queries/sales_dashboard_won_total?pageFilter=nope`,
		);
		expect(bad.status).toBe(400);
	});

	it('builds the filter bar from column names', async () => {
		const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
		const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
		const claude = new Client({ name: 't', version: '1' });
		await claude.connect(
			new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
				fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
				requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
			}),
		);
		const r = (await claude.callTool({
			name: 'upsert_page',
			arguments: {
				app: 'sales-dashboard',
				name: 'sales_dashboard_dashboard',
				label: 'Dashboard',
				filters: ['region', 'close_date'],
				blocks: [{ span: 12, block: { kind: 'metric', query: 'sales_dashboard_won_total', measure: 'value' } }],
			},
		})) as any;
		expect(r.isError).toBeFalsy();
		const page = (await ok(maker.request('GET', admin('/pages/sales_dashboard_dashboard')))).definition;
		expect(page.parameters).toEqual([
			{ name: 'region', label: 'Region', type: 'select', field: 'region' },
			{ name: 'close_date', label: 'Close date', type: 'date', field: 'close_date' },
		]);
		await claude.close();
	});
});
