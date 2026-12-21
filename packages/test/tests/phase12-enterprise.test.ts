// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Phase 12 — Enterprise Scale:
 * - 12a: Workspace Groups / Teams (Admin CRUD + SCIM 2.0 `/Groups` sync) + `{ context: 'currentUserGroups' }`
 *   declarative row filters enforcing team-scoped access in the One Data Plane.
 * - 12b: Cross-Table `Query` Joins (`joins: [{ via: 'company' }]`, `groupBy: [{ field: 'company.tier' }]`) executing
 *   real Postgres LEFT JOINs while enforcing data-rule masking on joined tables.
 * - 12c: Environment Release Promotion (`GET /promote/diff`, `POST /promote`) validating production readiness and
 *   publishing an audited promoted version from sandbox → production.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let emeaRep: Client;
let apacRep: Client;
let ws: string;
let emeaMemberId: string;
let apacMemberId: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/revenue/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'owner@example.com', 'Olivia Owner');
	emeaRep = await signUp(env, 'emea@example.com', 'Eva EMEA');
	apacRep = await signUp(env, 'apac@example.com', 'Arjun APAC');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;

	emeaMemberId = (await owner.request('POST', admin('/members'), { email: 'emea@example.com', role: 'member' })).body
		.id;
	apacMemberId = (await owner.request('POST', admin('/members'), { email: 'apac@example.com', role: 'member' })).body
		.id;

	await owner.request('PUT', admin('/tables/company'), {
		label: 'Company',
		pluralLabel: 'Companies',
		storage: 'native',
		fields: [
			{ name: 'name', label: 'Name', type: 'text', required: true },
			{ name: 'tier', label: 'Tier', type: 'select', options: ['SMB', 'Enterprise'] },
		],
	});

	await owner.request('PUT', admin('/tables/deal'), {
		label: 'Deal',
		pluralLabel: 'Deals',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'company', label: 'Company', type: 'reference', reference: { targets: ['company'], cardinality: 'one' } },
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'team', label: 'Team', type: 'select', options: ['emea_sales', 'apac_sales'] },
		],
	});

	// Cross-table joined query: Deal revenue grouped by joined `company.tier`
	const qRes = await owner.request('PUT', admin('/queries/revenue_by_tier'), {
		recordType: 'deal',
		joins: [{ via: 'company' }],
		groupBy: [{ field: 'company.tier' }],
		measures: [
			{ name: 'total', fn: 'sum', field: 'amount' },
			{ name: 'deals', fn: 'count' },
		],
		sort: [{ field: 'total', direction: 'desc' }],
	});
	expect(qRes.status, JSON.stringify(qRes.body)).toBe(201);

	await owner.request('PUT', admin('/apps/revenue'), {
		name: 'Revenue Hub',
		assets: ['company', 'deal', 'query:revenue_by_tier'],
		audience: { kind: 'workspace' },
		roles: [
			{
				name: 'sales_rep',
				label: 'Sales rep',
				default: true,
				permissions: [
					{ recordType: 'company', operations: { create: false, read: true, update: false, delete: false } },
					{
						recordType: 'deal',
						operations: { create: true, read: true, update: true, delete: false },
						rowFilter: { field: 'team', op: 'in', value: { context: 'currentUserGroups' } },
					},
				],
			},
		],
	});
});

afterAll(async () => {
	await env?.stop();
});

describe('Phase 12 — Groups, SCIM Groups, Cross-Table Query Joins, and Environment Promotion', () => {
	it('promotes a tested app from sandbox to production with diff and audit', async () => {
		// Create sandbox environment first
		const sb = await owner.request('POST', admin('/environments'), { name: 'staging' });
		expect(sb.status, JSON.stringify(sb.body)).toBe(201);

		const diff = (await owner.request('GET', admin('/apps/revenue/promote/diff?from=staging'))).body;
		expect(diff.fromEnvironment).toBe('staging');
		expect(diff.targetEnvironment).toBe('production');
		expect(diff.liveVersion).toBeNull();
		expect(diff.ready).toBe(true);
		expect(diff.changes.some((c: any) => c.kind === 'table' && c.name === 'deal' && c.status === 'added')).toBe(true);

		const promoted = await owner.request('POST', admin('/apps/revenue/promote'), {
			from: 'staging',
			note: 'Promote initial Revenue Hub',
		});
		expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
		expect(promoted.body.published.version.number).toBe(1);

		// Subsequent diff shows liveVersion: 1 and no changes
		const afterDiff = (await owner.request('GET', admin('/apps/revenue/promote/diff?from=staging'))).body;
		expect(afterDiff.liveVersion).toBe(1);
		expect(afterDiff.changes).toEqual([]);
	});

	it('manages workspace groups (Admin + SCIM 2.0) and enforces currentUserGroups row filters', async () => {
		// 1. Admin creates `emea_sales` group with Eva
		const emea = await owner.request('POST', admin('/groups'), {
			displayName: 'EMEA Sales',
			memberIds: [emeaMemberId],
		});
		expect(emea.status, JSON.stringify(emea.body)).toBe(201);
		expect(emea.body.name).toBe('emea_sales');
		expect(emea.body.members).toHaveLength(1);

		// 2. Provision `apac_sales` group via SCIM 2.0 /Groups
		const scimTok = (await owner.request('POST', admin('/scim-tokens'), { label: 'Okta' })).body.token;
		const scimHeaders = { authorization: `Bearer ${scimTok}`, 'content-type': 'application/scim+json' };
		const apacScim = await env.server.app.request('/api/scim/v2/Groups', {
			method: 'POST',
			headers: scimHeaders,
			body: JSON.stringify({
				displayName: 'APAC Sales',
				externalId: 'okta-grp-apac',
				members: [{ value: apacMemberId }],
			}),
		});
		expect(apacScim.status).toBe(201);
		const apacGroup = await apacScim.json();
		expect(apacGroup.displayName).toBe('APAC Sales');
		expect(apacGroup.members).toHaveLength(1);

		// SCIM /Groups list returns both groups
		const listed = await (await env.server.app.request('/api/scim/v2/Groups', { headers: scimHeaders })).json();
		expect(listed.totalResults).toBe(2);

		// 3. Seed companies & deals for both teams
		const acme = (await owner.request('POST', live('/company'), { name: 'Acme EU', tier: 'Enterprise' })).body;
		const kobe = (await owner.request('POST', live('/company'), { name: 'Kobe Corp', tier: 'SMB' })).body;

		await owner.request('POST', live('/deal'), {
			title: 'Berlin Deal',
			company: acme.id,
			amount: 80000,
			team: 'emea_sales',
		});
		await owner.request('POST', live('/deal'), {
			title: 'Paris Deal',
			company: acme.id,
			amount: 40000,
			team: 'emea_sales',
		});
		await owner.request('POST', live('/deal'), {
			title: 'Tokyo Deal',
			company: kobe.id,
			amount: 25000,
			team: 'apac_sales',
		});

		// 4. Verify `currentUserGroups` row filter isolates each rep strictly to their team's deals!
		const emeaDeals = (await emeaRep.request('GET', live('/deal'))).body.items;
		expect(emeaDeals.map((d: any) => d.title).sort()).toEqual(['Berlin Deal', 'Paris Deal']);

		const apacDeals = (await apacRep.request('GET', live('/deal'))).body.items;
		expect(apacDeals.map((d: any) => d.title)).toEqual(['Tokyo Deal']);

		// 5. Verify SCIM PATCH removing Arjun from APAC Sales immediately revokes his team rows (empty group list = 0 rows, valid SQL!)
		const patch = await env.server.app.request(`/api/scim/v2/Groups/${apacGroup.id}`, {
			method: 'PATCH',
			headers: scimHeaders,
			body: JSON.stringify({
				Operations: [{ op: 'remove', path: `members[value eq "${apacMemberId}"]` }],
			}),
		});
		expect(patch.status).toBe(200);
		const apacAfterRemove = (await apacRep.request('GET', live('/deal'))).body.items;
		expect(apacAfterRemove).toEqual([]);
	});

	it('executes cross-table joined SQL queries and respects row filters across joins', async () => {
		// Owner sees all deals joined with company.tier
		const all = await owner.request('GET', live('/_queries/revenue_by_tier'));
		expect(all.status, JSON.stringify(all.body)).toBe(200);
		expect(all.body.rows).toEqual([
			{ 'company.tier': 'Enterprise', total: 120000, deals: 2 },
			{ 'company.tier': 'SMB', total: 25000, deals: 1 },
		]);

		// EMEA rep running the exact same joined query sees ONLY EMEA's Enterprise deals!
		const emeaOnly = await emeaRep.request('GET', live('/_queries/revenue_by_tier'));
		expect(emeaOnly.status, JSON.stringify(emeaOnly.body)).toBe(200);
		expect(emeaOnly.body.rows).toEqual([{ 'company.tier': 'Enterprise', total: 120000, deals: 2 }]);
	});
});
