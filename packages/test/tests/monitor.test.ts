// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * The live connector monitor (§4.5): read-only probes per connection, derived from the connector's manifest and the
 * tables made from it; a vendor change shows as a failed probe, in words.
 */
import { connectorsPort } from '@sharablework/api/connectors';
import { salesforceConnector } from '@sharablework/connector-salesforce';
import { fakeSalesforce } from '@sharablework/connector-salesforce/fake';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
let connection: string;
const org = fakeSalesforce();
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			connectors: connectorsPort(
				new Map([
					[
						'salesforce',
						{
							connector: salesforceConnector({ clientId: 'c', clientSecret: 's', loginUrl: 'https://login.fake' }),
							fetch: org.fetch,
						},
					],
				]),
			),
		},
	});
	maker = await signUp(env, 'monitor@example.com', 'Mo Nitor');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const start = await maker.request('POST', admin('/connections/start'), { connector: 'salesforce', returnTo: '/' });
	const state = new URL(start.body.url).searchParams.get('state') as string;
	await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
	connection = (await maker.request('GET', admin('/connections'))).body.items[0].id;
	expect(
		(await maker.request('POST', admin(`/connections/${connection}/install`), { object: 'Opportunity' })).status,
	).toBe(201);
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('connection checks', () => {
	it('probe a healthy connection without changing anything', async () => {
		const before = JSON.stringify(org.org.rows);
		const r = await maker.request('POST', admin(`/connections/${connection}/check`));
		expect(r.status).toBe(200);
		expect(r.body.ok).toBe(true);
		expect(r.body.results.map((x: any) => x.probe)).toEqual([
			'connection',
			'sign-in',
			'catalog',
			'describe Opportunity',
			'read Opportunity',
			'count Opportunity',
		]);
		expect(JSON.stringify(org.org.rows)).toBe(before);
		const list = await maker.request('GET', admin('/connections'));
		expect(list.body.health[connection]).toMatchObject({ ok: true });
	});

	it('say what broke when the system changed', async () => {
		const d = org.org.describes.Opportunity;
		const fields = d.fields;
		d.fields = fields.filter((f) => f.name !== 'Next_Step__c');
		const r = await maker.request('POST', admin(`/connections/${connection}/check`));
		expect(r.body.ok).toBe(false);
		const broken = r.body.results.find((x: any) => !x.ok);
		expect(broken).toMatchObject({ probe: 'describe Opportunity' });
		expect(broken.error).toContain('Next step');
		d.fields = fields;
	});

	it('run for every active connection on the daily job', async () => {
		expect(await env.server.core.monitor.checkAll()).toBe(1);
		await env.runJobs();
		const rows = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('connector_probes').select('ok').execute());
		expect(rows).toHaveLength(3);
		expect(rows.at(-1)).toBeDefined();
	});
});
