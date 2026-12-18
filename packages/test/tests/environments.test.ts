// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Sandbox environments (§8.5): previews run in the sandbox once there is one, with masked samples of production or
 * the sandbox's own connections (a Salesforce sandbox org), and never touch production records.
 */
import { connectorsPort } from '@sharablework/api/connectors';
import { salesforceConnector } from '@sharablework/connector-salesforce';
import { fakeSalesforce } from '@sharablework/connector-salesforce/fake';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
let workspaceId: string;
const production = fakeSalesforce();
const sandboxOrg = fakeSalesforce({ instanceUrl: 'https://box.sandbox.my.salesforce.com' });
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;
const live = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

beforeAll(async () => {
	// One Salesforce connector: a sandbox sign-in (test.salesforce.com) and its instance reach the sandbox org.
	sandboxOrg.org.rows.Case.splice(0, sandboxOrg.org.rows.Case.length, {
		...sandboxOrg.org.rows.Case[0],
		Id: '500S',
		Subject: 'Sandbox case',
	});
	const route = ((input: RequestInfo | URL, init?: RequestInit) =>
		(/test\.salesforce\.com|\.sandbox\.my\.salesforce\.com/.test(String(input instanceof Request ? input.url : input))
			? sandboxOrg.fetch
			: production.fetch)(input, init)) as typeof fetch;
	env = await startTestEnv({
		host: {
			connectors: connectorsPort(
				new Map([
					[
						'salesforce',
						{
							connector: salesforceConnector({ clientId: 'c', clientSecret: 's', loginUrl: 'https://login.fake' }),
							fetch: route,
						},
					],
				]),
			),
		},
	});
	owner = await signUp(env, 'owner@example.com', 'Olu Owner');
	const me = (await owner.request('GET', '/api/me')).body.workspaces[0];
	ws = me.slug;
	workspaceId = me.id;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(owner.userId, ws));
});

afterAll(async () => {
	await env?.stop();
});

describe('sandbox environments', () => {
	it('previews use real data until there is a sandbox, and say so', async () => {
		const rt = await owner.request('GET', preview('/_runtime'));
		expect(rt.body.environment).toBe('production');
		const list = await owner.request('GET', admin('/environments'));
		expect(list.body.items).toEqual([
			expect.objectContaining({ name: 'production', kind: 'production', previews: false }),
		]);
	});

	it('adds a sandbox: previews move there, and it starts empty', async () => {
		const made = await owner.request('POST', admin('/environments'), {});
		expect(made.status).toBe(201);
		expect(made.body).toMatchObject({ name: 'sandbox', kind: 'sandbox', previews: true });
		expect((await owner.request('POST', admin('/environments'), {})).status).toBe(409);
		expect((await owner.request('GET', preview('/_runtime'))).body.environment).toBe('sandbox');
		expect((await owner.request('GET', preview('/contact?count=true'))).body.total).toBe(0);
		// The published app still reads production.
		expect((await owner.request('GET', live('/contact?count=true'))).body.total).toBe(3);
		// Naming production explicitly still works for builders.
		expect((await owner.request('GET', preview('/contact?count=true&env=production'))).body.total).toBe(3);
	});

	it('fills it with masked samples of production: same ids and links, made-up personal values', async () => {
		const filled = await owner.request('POST', admin('/environments/sandbox/fill'), { perTable: 10 });
		expect(filled.status).toBe(200);
		expect(filled.body.records).toBeGreaterThanOrEqual(3);
		expect(filled.body.masked).toBeGreaterThan(0);
		const real = (await owner.request('GET', live('/contact'))).body.items;
		const samples = (await owner.request('GET', preview('/contact'))).body.items;
		expect(samples).toHaveLength(real.length);
		const ada = real.find((r: any) => r.email === 'ada@acme.example');
		const sample = samples.find((r: any) => r.id === ada.id);
		expect(sample.email).toMatch(/^person\.[0-9a-f]{8}@example\.com$/);
		expect(sample.company).toEqual(ada.company);
		expect(sample.sample).toBe(true);
		// The same stand-ins each time.
		await owner.request('POST', admin('/environments/sandbox/fill'), { perTable: 10 });
		const again = (await owner.request('GET', preview(`/contact/${ada.id}`))).body;
		expect(again.email).toBe(sample.email);
	});

	it('keeps changes made in a preview in the sandbox', async () => {
		const made = await owner.request('POST', preview('/company'), { name: 'Only in the sandbox' });
		expect(made.status).toBe(201);
		const names = (await owner.request('GET', live('/company'))).body.items.map((r: any) => r.name);
		expect(names).not.toContain('Only in the sandbox');
	});

	it("connects the sandbox's own Salesforce org, and copied tables sync from it there", async () => {
		const connect = async (environment?: string) => {
			const q = environment ? `?env=${environment}` : '';
			const start = await owner.request('POST', admin(`/connections/start${q}`), {
				connector: 'salesforce',
				returnTo: '/',
				...(environment ? { site: 'sandbox' } : {}),
			});
			expect(start.status).toBe(200);
			const state = new URL(start.body.url).searchParams.get('state') as string;
			await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
		};
		await connect();
		await connect('sandbox');
		const envs = (await owner.request('GET', admin('/environments'))).body.items;
		expect(envs.find((e: any) => e.name === 'sandbox').connections).toEqual(['salesforce']);
		const conn = (await owner.request('GET', admin('/connections'))).body.items[0].id;
		await owner.request('POST', admin(`/connections/${conn}/install`), { object: 'Case', storage: 'synced' });
		await owner.request('PUT', admin('/apps/crm'), { assets: ['company', 'contact', 'deal', 'open_deal', 'case'] });
		await env.runJobs();
		// The minute tick makes the sandbox's stream; its sync reads the sandbox org.
		await env.server.core.streams.tick(new Date());
		await env.runJobs();
		const inSandbox = (await owner.request('GET', preview('/case'))).body.items.map((r: any) => r.subject);
		expect(inSandbox).toEqual(['Sandbox case']);
		const inProduction = (await owner.request('GET', live('/case'))).body.items.map((r: any) => r.subject);
		expect(inProduction).toHaveLength(3);
		expect(inProduction).not.toContain('Sandbox case');
		// A write from the preview goes to the sandbox org, never production's.
		const made = await owner.request('POST', preview('/case'), { subject: 'Tried in a preview', type: 'Support' });
		expect(made.status).toBe(201);
		expect(sandboxOrg.org.rows.Case.some((r) => r.Subject === 'Tried in a preview')).toBe(true);
		expect(production.org.rows.Case.some((r) => r.Subject === 'Tried in a preview')).toBe(false);
		// Filling leaves a copied table with its own sandbox connection to that connection.
		const filled = await owner.request('POST', admin('/environments/sandbox/fill'), {});
		expect(filled.body.tables.case).toBeUndefined();
	});

	it('only owners and admins change environments', async () => {
		const builder = await signUp(env, 'builder@example.com', 'Bea Builder');
		await owner.request('POST', admin('/members'), { email: 'builder@example.com', role: 'builder' });
		const r = await builder.request('POST', `/api/admin/v1/w/${ws}/environments/sandbox/fill`, {});
		expect(r.status).toBe(403);
		expect((await builder.request('DELETE', `/api/admin/v1/w/${ws}/environments/sandbox`)).status).toBe(403);
	});

	it('removes the sandbox and everything in it; previews use real data again', async () => {
		expect((await owner.request('DELETE', admin('/environments/production'))).status).toBe(422);
		expect((await owner.request('DELETE', admin('/environments/sandbox'))).status).toBe(204);
		expect((await owner.request('GET', preview('/_runtime'))).body.environment).toBe('production');
		expect((await owner.request('GET', preview('/contact?count=true'))).body.total).toBe(3);
		const left = await env.server.core.db
			.systemRead('test')
			.run((tx) =>
				tx
					.selectFrom('records')
					.select('id')
					.where('workspace_id', '=', workspaceId)
					.where('environment', '=', 'sandbox')
					.execute(),
			);
		expect(left).toHaveLength(0);
	});
});
