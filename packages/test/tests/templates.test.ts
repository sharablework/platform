// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Templates (§10.9): every template builds into a working app that passes the publish checks, with sample rows,
 * starting as "Only me"; using one twice gives fresh names instead of touching the first.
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

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'tess@example.com', 'Tess Template');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('templates', () => {
	it('offers the gallery', async () => {
		const r = await ok(maker.request('GET', admin('/templates')));
		expect(r.items.map((t: any) => t.slug)).toEqual([
			'simple-crm',
			'bookings',
			'inventory',
			'project-tracker',
			'client-portal',
			'survey',
			'sales-dashboard',
		]);
		expect(r.items.find((t: any) => t.slug === 'bookings').hasPublicForm).toBe(true);
	});

	for (const template of [
		'simple-crm',
		'bookings',
		'inventory',
		'project-tracker',
		'client-portal',
		'survey',
		'sales-dashboard',
	])
		it(`builds ${template} into an app that publishes`, async () => {
			const used = await ok(maker.request('POST', admin(`/templates/${template}/use`), {}));
			expect(used.app).toBe(template);
			const app = (await ok(maker.request('GET', admin(`/apps/${template}`)))).definition;
			expect(app.audience).toEqual({
				kind: 'authenticated',
				external: true,
				guests: { domains: ['example.com'] },
			});
			const check = await ok(maker.request('POST', admin(`/apps/${template}/validate`)));
			expect(check.errors ?? []).toEqual([]);
			await ok(maker.request('POST', admin(`/apps/${template}/publish`)));
			// Sample rows are there, marked as samples, and its pages work out.
			const runtime = await ok(maker.request('GET', `/api/w/${ws}/apps/${template}/v1/_runtime`));
			const first = Object.keys(runtime.recordTypes)[0];
			const rows = (await ok(maker.request('GET', `/api/w/${ws}/apps/${template}/v1/${first}`))).items;
			expect(rows.length).toBeGreaterThan(0);
			expect(rows.every((r: any) => r.sample)).toBe(true);
		});

	it('gives fresh names when used again', async () => {
		const again = await ok(maker.request('POST', admin('/templates/simple-crm/use'), { name: 'Second CRM' }));
		expect(again.app).toBe('simple-crm-2');
		expect(again.tables).toEqual({ company: 'company_2', contact: 'contact_2', deal: 'deal_2' });
		const check = await ok(maker.request('POST', admin('/apps/simple-crm-2/validate')));
		expect(check.errors ?? []).toEqual([]);
		// The second CRM's contacts link to its own companies.
		const contact = (await ok(maker.request('GET', admin('/tables/contact_2')))).definition;
		expect(contact.fields.find((f: any) => f.name === 'company').reference.targets).toEqual(['company_2']);
	});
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
