// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * rebind_record_type (§10.9): an app built on sample data moves onto the real thing ("use my Salesforce accounts
 * instead"), and its views, summaries and rules follow their fields.
 */
import { connectorsPort, fakeSalesforceHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const app = (p = '') => `/api/w/${ws}/apps/sales/preview/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv({
		host: { connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])) },
	});
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	// An app built on sample data first.
	expect(
		(
			await maker.request('PUT', admin('/tables/customer'), {
				label: 'Customer',
				pluralLabel: 'Customers',
				storage: 'native',
				fields: [
					{ name: 'name', label: 'Company name', type: 'text', required: true },
					{ name: 'industry', label: 'Industry', type: 'select', options: ['Retail', 'Software'] },
					{ name: 'revenue', label: 'Revenue', type: 'currency' },
					{ name: 'phone', label: 'Phone', type: 'phone' },
					{ name: 'notes', label: 'Notes', type: 'longText' },
				],
			})
		).status,
	).toBe(201);
	const rt = (await maker.request('GET', admin('/record-types/customer'))).body.definition;
	await maker.request('PUT', admin('/record-types/customer'), {
		...rt,
		validations: [
			{ rule: 'revenue == null || revenue >= 0.0', message: 'Revenue can’t be negative.', fields: ['revenue'] },
		],
	});
	const list = (await maker.request('GET', admin('/views/customer_list'))).body.definition;
	await maker.request('PUT', admin('/views/customer_list'), {
		...list,
		sort: [{ field: 'revenue', direction: 'desc' }],
		tabs: [{ label: 'Retail', filter: { field: 'industry', op: 'eq', value: 'Retail' } }],
		totals: [{ field: 'revenue', fn: 'sum' }],
	});
	await maker.request('PUT', admin('/queries/by_industry'), {
		recordType: 'customer',
		groupBy: [{ field: 'industry' }],
		measures: [{ name: 'total', fn: 'sum', field: 'revenue' }],
	});
	await maker.request('PUT', admin('/apps/sales'), { name: 'Sales', assets: ['customer'] });
	await maker.request('POST', app('/customer'), { name: 'Sample Co', industry: 'Retail', revenue: 10 });
	// Then Salesforce.
	const start = await maker.request('POST', admin('/connections/start'), { connector: 'salesforce', returnTo: '/' });
	const state = new URL(start.body.url).searchParams.get('state') as string;
	await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
	const conn = (await maker.request('GET', admin('/connections'))).body.items[0].id;
	await maker.request('POST', admin(`/connections/${conn}/install`), { object: 'Account' });
});

afterAll(async () => {
	await env?.stop();
});

describe('rebind_record_type', () => {
	it('matches the fields in words, and says what has no match', async () => {
		const r = await maker.request('POST', admin('/record-types/customer/rebind'), { table: 'account' });
		expect(r.status).toBe(200);
		const words = Object.fromEntries(r.body.matches.map((m: any) => [m.fromLabel, m.toLabel]));
		expect(words).toMatchObject({
			'Company name': 'Name',
			Industry: 'Industry',
			Revenue: 'Annual Revenue',
			Phone: 'Phone',
		});
		expect(r.body.leftOut.map((x: any) => x.label)).toEqual(['Notes']);
		expect(r.body.moves.map((m: any) => m.name).sort()).toEqual(
			['by_industry', 'customer_detail', 'customer_form', 'customer_list'].sort(),
		);
		// Nothing has moved yet.
		expect((await maker.request('GET', admin('/record-types/customer'))).body.definition.table).toBe('customer');
	});

	it('moves the data type, its views, summaries and rules onto the real data', async () => {
		const r = await maker.request('POST', admin('/record-types/customer/rebind'), { table: 'account', apply: true });
		expect(r.status).toBe(200);
		expect(r.body.problems).toBeUndefined();
		const rt = (await maker.request('GET', admin('/record-types/customer'))).body.definition;
		expect(rt.table).toBe('account');
		expect(rt.validations[0].rule).toBe('annual_revenue == null || annual_revenue >= 0.0');
		const view = (await maker.request('GET', admin('/views/customer_list'))).body.definition;
		expect(view.sort).toEqual([{ field: 'annual_revenue', direction: 'desc' }]);
		expect(view.tabs[0].filter).toEqual({ field: 'industry', op: 'eq', value: 'Retail' });
		expect(view.columns.map((c: any) => c.field)).not.toContain('notes');
		// The app now shows Salesforce's accounts, through the same views and summary.
		const items = (await maker.request('GET', app('/customer'))).body.items;
		expect(items.map((x: any) => x.name).sort()).toEqual(['Acme', 'Bolt', 'Cura']);
		const q = await maker.request('GET', app('/_queries/by_industry'));
		expect(q.status).toBe(200);
		expect(q.body.rows.find((x: any) => x.industry === 'Retail').total).toBe(5_000_000);
	});

	it('refuses a field the new table lacks, in words', async () => {
		const r = await maker.request('POST', admin('/record-types/customer/rebind'), {
			table: 'customer',
			mapping: { name: 'nope' },
		});
		expect(r.status).toBe(422);
	});
});
