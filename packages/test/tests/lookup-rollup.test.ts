// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Relational Lookup & Rollup fields (Phase 10a):
 * - Lookups pull parent attributes across single-cardinality links on read (always fresh).
 * - Rollups compute grouped SQL aggregates (count, sum, avg, min, max, with optional Filter AST)
 *   over single- and many-cardinality references, staying fresh across create/update/soft-delete/restore.
 * - Governance propagates source field sensitivity through lookups/rollups (audience caps + masking/exclusion).
 * - 3D Machine exposes lookup & rollup fields on Floor 2 (Engine Room).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const draft = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;

	// 1. Company table (parent)
	const cRes = await maker.request('PUT', admin('/tables/company'), {
		label: 'Company',
		pluralLabel: 'Companies',
		storage: 'native',
		fields: [
			{ name: 'name', label: 'Name', type: 'text', required: true },
			{ name: 'tier', label: 'Tier', type: 'select', options: ['SMB', 'Enterprise'] },
			{
				name: 'secret_code',
				label: 'Secret code',
				type: 'text',
				classification: { level: 'restricted', labels: ['credential'], source: 'confirmed' },
			},
		],
	});
	expect(cRes.status, JSON.stringify(cRes.body)).toBe(201);

	// 2. Deal table (child) with lookup fields pulling company.tier and company.tax_id
	const dRes = await maker.request('PUT', admin('/tables/deal'), {
		label: 'Deal',
		pluralLabel: 'Deals',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{
				name: 'company',
				label: 'Company',
				type: 'reference',
				reference: { targets: ['company'], cardinality: 'one' },
			},
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'stage', label: 'Stage', type: 'select', options: ['Open', 'Won', 'Lost'] },
			{ name: 'close_date', label: 'Close date', type: 'date' },
			{
				name: 'company_tier',
				label: 'Company tier',
				type: 'select',
				options: ['SMB', 'Enterprise'],
				lookup: { reference: 'company', field: 'tier' },
			},
			{
				name: 'company_secret',
				label: 'Company secret',
				type: 'text',
				lookup: { reference: 'company', field: 'secret_code' },
			},
		],
	});
	expect(dRes.status, JSON.stringify(dRes.body)).toBe(201);

	// 3. Tag table (many-to-many test) referencing multiple companies
	const tRes = await maker.request('PUT', admin('/tables/tag'), {
		label: 'Tag',
		pluralLabel: 'Tags',
		storage: 'native',
		fields: [
			{ name: 'name', label: 'Name', type: 'text', required: true },
			{
				name: 'companies',
				label: 'Companies',
				type: 'reference',
				reference: { targets: ['company'], cardinality: 'many' },
			},
		],
	});
	expect(tRes.status, JSON.stringify(tRes.body)).toBe(201);

	// 4. Add rollups onto Company table referencing Deal and Tag
	const currentCompany = (await maker.request('GET', admin('/tables/company'))).body.definition;
	const uRes = await maker.request('PUT', admin('/tables/company'), {
		fields: [
			...currentCompany.fields,
			{
				name: 'deal_count',
				label: 'Deal count',
				type: 'number',
				rollup: { table: 'deal', via: 'company', fn: 'count' },
			},
			{
				name: 'won_revenue',
				label: 'Won revenue',
				type: 'currency',
				constraints: { currencyCode: 'USD', scale: 2 },
				rollup: {
					table: 'deal',
					via: 'company',
					fn: 'sum',
					field: 'amount',
					filter: { field: 'stage', op: 'eq', value: 'Won' },
				},
			},
			{
				name: 'avg_deal',
				label: 'Average deal',
				type: 'currency',
				constraints: { currencyCode: 'USD', scale: 2 },
				rollup: { table: 'deal', via: 'company', fn: 'avg', field: 'amount' },
			},
			{
				name: 'latest_close',
				label: 'Latest close',
				type: 'date',
				rollup: { table: 'deal', via: 'company', fn: 'max', field: 'close_date' },
			},
			{
				name: 'tag_count',
				label: 'Tag count',
				type: 'number',
				rollup: { table: 'tag', via: 'companies', fn: 'count' },
			},
		],
	});
	expect(uRes.status, JSON.stringify(uRes.body)).toBe(200);

	// Ensure record types expose the new fields
	const companyRt = (await maker.request('GET', admin('/record-types/company'))).body.definition;
	await maker.request('PUT', admin('/record-types/company'), {
		fields: [
			...companyRt.fields,
			{ field: 'deal_count', visible: true },
			{ field: 'won_revenue', visible: true },
			{ field: 'avg_deal', visible: true },
			{ field: 'latest_close', visible: true },
			{ field: 'tag_count', visible: true },
		],
	});

	// Expose Deal to AI too so we can test governance exclusion of looked-up restricted field
	const dealRt = (await maker.request('GET', admin('/record-types/deal'))).body.definition;
	await maker.request('PUT', admin('/record-types/deal'), {
		ai: { ...dealRt.ai, expose: true },
	});

	await maker.request('PUT', admin('/apps/crm'), {
		name: 'CRM',
		assets: ['company', 'deal', 'tag'],
		audience: { kind: 'public' },
		mcp: { enabled: true, toolStyle: 'generic' },
	});
});

afterAll(async () => {
	await env?.stop();
});

describe('lookup and rollup fields', () => {
	it('computes lookups and rollups cleanly and stays fresh across mutations', async () => {
		const acme = (
			await maker.request('POST', draft('/company'), { name: 'Acme', tier: 'Enterprise', secret_code: 'SEC-9988' })
		).body;
		const beta = (await maker.request('POST', draft('/company'), { name: 'Beta', tier: 'SMB' })).body;

		const d1 = (
			await maker.request('POST', draft('/deal'), {
				title: 'Acme Expansion',
				company: acme.id,
				amount: 1000,
				stage: 'Won',
				close_date: '2026-04-01',
			})
		).body;
		const d2 = (
			await maker.request('POST', draft('/deal'), {
				title: 'Acme Renewal',
				company: acme.id,
				amount: 500,
				stage: 'Open',
				close_date: '2026-06-15',
			})
		).body;
		const orphan = (
			await maker.request('POST', draft('/deal'), {
				title: 'Inbound Lead',
				amount: 200,
				stage: 'Open',
			})
		).body;

		// Many-to-many tag pointing to both Acme and Beta
		await maker.request('POST', draft('/tag'), { name: 'Strategic', companies: [acme.id, beta.id] });

		// Lookups on Deal
		expect(d1.company_tier).toBe('Enterprise');
		expect(d1.company_secret).toBe('SEC-9988');
		expect(orphan.company_tier).toBeNull();

		// Updating parent immediately reflects on child lookup
		await maker.request('PATCH', draft(`/company/${acme.id}`), { tier: 'SMB' });
		const d1After = (await maker.request('GET', draft(`/deal/${d1.id}`))).body;
		expect(d1After.company_tier).toBe('SMB');

		// Rollups on Company list
		const companies = (await maker.request('GET', draft('/company'))).body.items;
		const acmeRow = companies.find((c: any) => c.id === acme.id);
		const betaRow = companies.find((c: any) => c.id === beta.id);

		expect(acmeRow.deal_count).toBe(2);
		expect(acmeRow.won_revenue).toBe(1000);
		expect(acmeRow.avg_deal).toBe(750);
		expect(acmeRow.latest_close).toBe('2026-06-15');
		expect(acmeRow.tag_count).toBe(1);

		expect(betaRow.deal_count).toBe(0);
		expect(betaRow.won_revenue).toBeNull();
		expect(betaRow.avg_deal).toBeNull();
		expect(betaRow.latest_close).toBeNull();
		expect(betaRow.tag_count).toBe(1);

		// Updating a child deal's stage updates filtered rollup immediately
		await maker.request('PATCH', draft(`/deal/${d2.id}`), { stage: 'Won' });
		const acmeAfterWin = (await maker.request('GET', draft(`/company/${acme.id}`))).body;
		expect(acmeAfterWin.won_revenue).toBe(1500);

		// Soft-deleting a child deal excludes it from rollups; restoring includes it again
		await maker.request('DELETE', draft(`/deal/${d1.id}`));
		const acmeAfterDel = (await maker.request('GET', draft(`/company/${acme.id}`))).body;
		expect(acmeAfterDel.deal_count).toBe(1);
		expect(acmeAfterDel.won_revenue).toBe(500);

		await maker.request('POST', draft(`/deal/${d1.id}/restore`));
		const acmeAfterRestore = (await maker.request('GET', draft(`/company/${acme.id}`))).body;
		expect(acmeAfterRestore.deal_count).toBe(2);
		expect(acmeAfterRestore.won_revenue).toBe(1500);
	});

	it('propagates source field sensitivity through lookups for governance and audience caps', async () => {
		// Create a second app that ONLY includes Deal (which looks up company.tax_id, classified restricted + pii)
		await maker.request('PUT', admin('/apps/deals-only'), {
			name: 'Deals Only',
			assets: ['deal'],
			audience: { kind: 'public' },
			mcp: { enabled: true, toolStyle: 'generic' },
		});
		const explain = (await maker.request('GET', admin('/apps/deals-only/explain'))).body;
		const webAudience = explain.audiences.find((a: any) => a.surface === 'ui');
		// Even though `company_secret` was not manually marked restricted on Deal, governance inherits
		// `company.secret_code`'s restricted classification and caps the app at specific people (`members`).
		expect(webAudience.effective).toBe('specific people');
		expect(webAudience.reasons.join(' ')).toMatch(/Secret|Restricted|Company secret/i);
	});

	it('surfaces lookup and rollup fields on Floor 2 of the app machine', async () => {
		const machine = (await maker.request('GET', admin('/apps/crm/machine'))).body;
		const typesLayer = machine.layers.find((l: any) => l.id === 'types');
		const companyBlock = typesLayer.blocks.find((b: any) => b.ref === 'recordType:company');
		const dealBlock = typesLayer.blocks.find((b: any) => b.ref === 'recordType:deal');
		expect(companyBlock.parts.some((p: any) => p.label === 'Won revenue' && p.detail.startsWith('Rollup sum('))).toBe(
			true,
		);
		expect(dealBlock.parts.some((p: any) => p.label === 'Company tier' && p.detail === 'Lookup company.tier')).toBe(
			true,
		);
	});
});
