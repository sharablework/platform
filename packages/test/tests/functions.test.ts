// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Automations (§9.3, §9.5, §9.7, §9.8) as Claude builds them: generated types, write the code and its tests, build
 * (type check, bundle) and run the tests in the sandbox, run it on real data into a native output table, keep to
 * the declared capabilities, check before publish, and run on a schedule from the live version. Functions run in
 * child processes (the local runtime), so the server listens on a port.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let claude: Client;
let ws: string;

async function result(name: string, args: Record<string, unknown> = {}) {
	return (await claude.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = await result(name, args);
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data, log }) {
		const open = await data.deal.list({ filter: { field: 'stage', op: 'notIn', value: ['Won', 'Lost'] } });
		for (const old of await data.atRiskDeal.list()) await data.atRiskDeal.delete(old.id);
		let flagged = 0;
		for (const d of open) {
			if ((d.amount ?? 0) >= 50000) {
				await data.atRiskDeal.create({ title: d.title, deal: d.id, reason: 'Large and still open' });
				flagged++;
			}
		}
		log.info('flagged', { flagged });
		return { checked: open.length, flagged };
	},
});
`;

const TEST = `import { describe, expect, it } from 'vitest';
import { createTestHost } from '@sharablework/extension-sdk/testing';
import fn from './flag-at-risk';

describe('flag at risk', () => {
	it('flags large open deals only', async () => {
		const host = createTestHost({
			data: {
				deal: [
					{ title: 'Big', stage: 'Proposal', amount: 90000 },
					{ title: 'Small', stage: 'Lead', amount: 1000 },
					{ title: 'Won', stage: 'Won', amount: 90000 },
				],
			},
		});
		expect(await host.run(fn)).toEqual({ checked: 2, flagged: 1 });
		expect(host.records('at_risk_deal').map((r) => r.title)).toEqual(['Big']);
	});
});
`;

const SCHEDULE = { schedule: '0 7 * * 1-5', timeZone: 'UTC' };
// The client's camelCase key (atRiskDeal) is accepted for the data type at_risk_deal.
const CAPABILITIES = { data: { deal: ['read'], atRiskDeal: ['read', 'create', 'delete'] } };

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'auto@example.com', 'Ari Auto');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	claude = new Client({ name: 'claude-test', version: '1.0.0' });
	await claude.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
});

afterAll(async () => {
	await claude?.close();
	await env?.stop();
});

describe('automations', () => {
	it('gives the app’s data types as code, with a native output table', async () => {
		await call('create_table', {
			label: 'At-risk deal',
			fields: [
				{ label: 'Title', type: 'text' },
				{ label: 'Deal', type: 'reference', reference: { targets: ['deal'], cardinality: 'one' } },
				{ label: 'Reason', type: 'text' },
			],
		});
		const app = (await maker.request('GET', `/api/admin/v1/w/${ws}/apps/crm`)).body.definition;
		await maker.request('PUT', `/api/admin/v1/w/${ws}/apps/crm`, { assets: [...app.assets, 'at_risk_deal'] });
		const t = await call('get_generated_types', { app: 'crm' });
		expect(t.module).toBe('@generated/app');
		expect(t.types).toContain('export interface Deal {');
		expect(t.types).toMatch(/stage: "Lead" \| "Qualified" \| "Proposal" \| "Won" \| "Lost" \| null;/);
		expect(t.types).toContain('atRiskDeal: AtRiskDeal;');
	});

	it('explains a schedule it can’t read, in words', async () => {
		const r = await result('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			schedule: '7am on weekdays',
			capabilities: CAPABILITIES,
			source: SOURCE,
		});
		expect(r.isError).toBe(true);
		expect(r.content[0].text).toMatch(/five parts: minute, hour, day, month and weekday/);
	});

	it('refuses code that doesn’t type-check, with the line, and imports it may not use', async () => {
		const bad = await call('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			...SCHEDULE,
			capabilities: CAPABILITIES,
			source: SOURCE.replace('data.deal.list', 'data.deals.list'),
		});
		expect(bad.check.ok).toBe(false);
		expect(bad.check.errors[0]).toMatchObject({ path: 'source:6:27', code: 'type_error' });
		expect(bad.check.errors[0].message).toMatch(/Property 'deals' does not exist/);
		expect(bad.check.errors[0].message).toContain('(in: const open = await data.deals.list(');
		const imports = await call('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			...SCHEDULE,
			capabilities: CAPABILITIES,
			source: `import { readFileSync } from 'node:fs';\n${SOURCE.replace("log.info('flagged', { flagged });", "log.info(readFileSync('/etc/hosts', 'utf8'));")}`,
		});
		expect(imports.check.errors.map((e: any) => e.message)).toContain(
			"Code can only import @sharablework/extension-sdk for now, not 'node:fs'.",
		);
	});

	it('builds the code and runs its tests in the sandbox', async () => {
		const ok = await call('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			...SCHEDULE,
			capabilities: CAPABILITIES,
			source: SOURCE,
			test: TEST,
		});
		expect(ok.when).toBe('Every weekday at 07:00');
		expect(ok.check).toEqual({
			ok: true,
			errors: [],
			tests: [expect.objectContaining({ name: 'flag at risk › flags large open deals only', ok: true })],
		});
		const failing = await call('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			...SCHEDULE,
			capabilities: CAPABILITIES,
			source: SOURCE,
			test: TEST.replace('flagged: 1', 'flagged: 2'),
		});
		expect(failing.check.ok).toBe(true);
		expect(failing.check.tests[0]).toMatchObject({ ok: false, error: expect.stringContaining('to equal') });
		expect(failing.say).toMatch(/Some tests fail/);
		await call('upsert_function', {
			app: 'crm',
			name: 'flag_at_risk',
			label: 'Flag deals at risk',
			...SCHEDULE,
			capabilities: CAPABILITIES,
			source: SOURCE,
			test: TEST,
		});
	});

	it('runs on the real data, as the app, into the output table', async () => {
		const run = (await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/flag_at_risk/run`, {})).body;
		expect(run).toMatchObject({
			status: 'succeeded',
			trigger: 'manual',
			draft: true,
			output: { checked: 3, flagged: 2 },
		});
		expect(run.logs).toEqual([expect.objectContaining({ level: 'info', message: 'flagged', data: { flagged: 2 } })]);
		const rows = (await maker.request('GET', `/api/admin/v1/w/${ws}/records/at_risk_deal`)).body.items;
		expect(rows.map((r: any) => r.title).sort()).toEqual(['Patient portal', 'Warehouse automation']);
		expect(rows[0].deal.display).toBeTruthy();
		// Run again: it replaces its own rows.
		await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/flag_at_risk/run`, {});
		expect((await maker.request('GET', `/api/admin/v1/w/${ws}/records/at_risk_deal`)).body.items).toHaveLength(2);
		// The writes are recorded as the automation, acting for the owner.
		const history = (await maker.request('GET', `/api/admin/v1/w/${ws}/records/at_risk_deal/${rows[0].id}/history`))
			.body.items;
		expect(history[0]).toMatchObject({ channel: 'function', principal: 'function:crm/flag_at_risk' });
	});

	it('deploys again when the recorded deployment is gone', async () => {
		await env.server.core.db
			.systemWrite('test')
			.run((tx) => tx.updateTable('function_deployments').set({ ref: '/nowhere/gone.cjs' }).execute());
		const run = (await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/flag_at_risk/run`, {})).body;
		expect(run.status).toBe('succeeded');
	});

	it('keeps to the data it declared', async () => {
		await call('upsert_function', {
			app: 'crm',
			name: 'sneaky',
			label: 'Sneaky',
			capabilities: { data: { deal: ['read'] } },
			source: `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';
export default defineFunction<AppData>({
	async run({ data }) {
		const [d] = await data.deal.list({ limit: 1 });
		await data.deal.update(d.id, { amount: 1 });
	},
});`,
		});
		const run = (await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/sneaky/run`, {})).body;
		expect(run.status).toBe('failed');
		expect(run.error).toMatch(/didn’t declare 'update' on 'deal'/);
		const deals = (await maker.request('GET', `/api/admin/v1/w/${ws}/records/deal`)).body.items;
		expect(deals.every((d: any) => d.amount !== 1)).toBe(true);
	});

	it('accepts only valid, unexpired data tokens, on the function data API only', async () => {
		const fns = env.server.core.functions;
		const claims = {
			w: (await env.server.core.workspaces.principalFor(maker.userId, ws)).workspaceId,
			e: 'production',
			a: 'crm',
			f: 'flag_at_risk',
			r: 'run_x',
			m: (await env.server.core.workspaces.principalFor(maker.userId, ws)).memberId as string,
			d: true,
			c: { deal: ['read'] },
			x: Math.floor(Date.now() / 1000) + 60,
		};
		const token = fns.mintToken(claims);
		const get = (path: string, t: string) =>
			env.server.app.request(path, { headers: { authorization: `Bearer ${t}` } });
		expect((await get('/api/fn/v1/records/deal?limit=1', token)).status).toBe(200);
		expect((await get('/api/fn/v1/records/contact', token)).status).toBe(403);
		expect((await get('/api/fn/v1/records/_queries/x', token)).status).toBe(404);
		const [head, body, sig] = token.split('.');
		const widened = Buffer.from(JSON.stringify({ ...claims, c: { contact: ['read'] } })).toString('base64url');
		expect((await get('/api/fn/v1/records/contact', `${head}.${widened}.${sig}`)).status).toBe(401);
		expect((await get('/api/fn/v1/records/deal', fns.mintToken({ ...claims, x: 1 }))).status).toBe(401);
		// The token opens nothing else.
		expect((await get(`/api/admin/v1/w/${ws}/records/deal`, token)).status).toBe(401);
		void body;
	});

	it('checks the code before publish, and runs the schedule from the live version', async () => {
		await maker.request('DELETE', `/api/admin/v1/w/${ws}/functions/sneaky`);
		const app = (await maker.request('GET', `/api/admin/v1/w/${ws}/apps/crm`)).body.definition;
		await maker.request('PUT', `/api/admin/v1/w/${ws}/apps/crm`, {
			assets: app.assets.filter((a: string) => a !== 'function:sneaky'),
		});
		const pub = await call('publish', { app: 'crm', note: 'Flag deals at risk' });
		expect(pub.tests).toEqual([{ function: 'flag_at_risk', tests: [expect.objectContaining({ ok: true })] }]);
		const fns = env.server.core.functions;
		// Not due on a Sunday; due at 07:00 UTC on a Monday.
		expect(await fns.tick(new Date('2026-12-13T07:00:00Z'))).toBe(0);
		expect(await fns.tick(new Date('2026-12-14T07:00:00Z'))).toBe(1);
		await env.runJobs();
		const runs = await call('list_function_runs', { app: 'crm', name: 'flag_at_risk' });
		expect(runs.items[0]).toMatchObject({
			trigger: 'schedule',
			status: 'succeeded',
			draft: false,
			version: pub.version.number,
			startedBy: 'Schedule',
		});
		// "How this app works" lists the code, what it touches, and that AI wrote it.
		const explained = await call('explain_app', { app: 'crm' });
		expect(explained.report.code).toEqual([
			expect.stringMatching(
				/^Flag deals at risk \(automation\): Every weekday at 07:00\. Runs as the app; reads deal; reads, adds, deletes at risk deal; no network access\. Written by AI/,
			),
		]);
		// The Studio lists it in words, with its last run.
		const list = (await maker.request('GET', `/api/admin/v1/w/${ws}/apps/crm/functions`)).body.items;
		expect(list[0]).toMatchObject({
			name: 'flag_at_risk',
			when: 'Every weekday at 07:00',
			lastRun: { trigger: 'schedule' },
		});
		expect(list[0].nextRun).toMatch(/T07:00:00/);
	});
});
