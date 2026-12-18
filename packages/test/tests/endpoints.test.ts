// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Web endpoints and pipeline steps (§9.3 `http`, `pipelineStep`): code at its own address, called by whoever its
 * audience admits, running as the app; and code as a step in a pipeline, rows in, rows out.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
const live = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}
const anon = (path: string, init?: RequestInit) => env.server.app.request(path, init);

const COUNT = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data, request }) {
		const deals = await data.deal.list({ filter: { field: 'stage', op: 'notIn', value: ['Won', 'Lost'] } });
		return { open: deals.length, asked: request?.query.who ?? null };
	},
});
`;

const ECHO = `import { defineFunction, respond } from '@sharablework/extension-sdk';

export default defineFunction({
	async run({ request }) {
		const name = (request?.json as { name?: string } | undefined)?.name ?? 'nobody';
		return respond('Hello ' + name, { status: 201, headers: { 'content-type': 'text/plain', 'x-evil': '1' } });
	},
});
`;

const SCORE = `import { defineFunction } from '@sharablework/extension-sdk';

export default defineFunction({
	async run({ rows }) {
		return (rows ?? []).map((r) => ({ ...r, score: Number(r.amount ?? 0) >= 50000 ? 'High' : 'Low' }));
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'ends@example.com', 'Ena Endpoint');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	for (const f of [
		{
			name: 'open_deals',
			label: 'Open deals',
			http: { methods: ['GET'], audience: { kind: 'public' } },
			source: COUNT,
			capabilities: { data: { deal: ['read'] } },
		},
		{
			name: 'members_only',
			label: 'Members only',
			http: {},
			source: COUNT,
			capabilities: { data: { deal: ['read'] } },
		},
		{
			name: 'hello',
			label: 'Hello',
			http: { methods: ['POST'], audience: { kind: 'public' } },
			source: ECHO,
			capabilities: { data: {} },
		},
		{ name: 'score_deals', label: 'Score deals', pipelineStep: true, source: SCORE, capabilities: { data: {} } },
	]) {
		const r = await call('upsert_function', { app: 'crm', ...f });
		expect(r.check, f.name).toMatchObject({ ok: true });
	}
	await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, { note: 'Endpoints' });
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('web endpoints', () => {
	it('answer whoever their audience admits, as the app', async () => {
		const r = await anon(live('/fn/open_deals?who=site'));
		expect(r.status).toBe(200);
		const body = (await r.json()) as any;
		expect(body.asked).toBe('site');
		expect(body.open).toBeGreaterThan(0);
		// Without an audience of its own it has the app's, which needs a sign-in.
		expect((await anon(live('/fn/members_only'))).status).toBe(401);
		expect((await maker.request('GET', live('/fn/members_only'))).status).toBe(200);
		// Only the methods it takes.
		expect((await anon(live('/fn/open_deals'), { method: 'POST', body: '{}' })).status).toBe(422);
	});

	it('answer with their own status and content type, and nothing else', async () => {
		const r = await anon(live('/fn/hello'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name: 'Ada' }),
		});
		expect(r.status).toBe(201);
		expect(r.headers.get('content-type')).toBe('text/plain');
		expect(r.headers.get('x-evil')).toBeNull();
		expect(await r.text()).toBe('Hello Ada');
	});

	it('run the draft for its builders, through the preview', async () => {
		expect((await maker.request('GET', preview('/fn/open_deals'))).status).toBe(200);
		expect((await anon(preview('/fn/open_deals'))).status).toBe(401);
	});
});

describe('pipeline steps', () => {
	it('run code over the rows, adding what it works out', async () => {
		const r = await maker.request('PUT', `/api/admin/v1/w/${ws}/pipelines/scored_deals`, {
			label: 'Scored deals',
			output: 'scored_deals',
			sources: [
				{
					table: 'deal',
					columns: [
						{ from: 'title', to: 'title' },
						{ from: 'amount', to: 'amount' },
					],
				},
			],
			steps: [
				{
					step: 'function',
					function: 'score_deals',
					columns: [
						{ name: 'title', type: 'text' },
						{ name: 'amount', type: 'currency' },
						{ name: 'score', type: 'text' },
					],
				},
			],
		});
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		await env.runJobs();
		const runs = (await maker.request('GET', `/api/admin/v1/w/${ws}/pipelines/scored_deals/runs`)).body.runs;
		expect(runs[0], JSON.stringify(runs[0])).toMatchObject({ status: 'completed' });
		const rows = (await maker.request('GET', `/api/admin/v1/w/${ws}/records/scored_deals?limit=100`)).body.items;
		const deals = (await maker.request('GET', live('/deal?limit=100'))).body.items;
		expect(rows).toHaveLength(deals.length);
		for (const row of rows) expect(row.score).toBe(Number(row.amount ?? 0) >= 50000 ? 'High' : 'Low');
		const bad = await maker.request('PUT', `/api/admin/v1/w/${ws}/pipelines/bad_step`, {
			label: 'Bad',
			output: 'bad_step',
			sources: [{ table: 'deal', columns: [{ from: 'title', to: 'title' }] }],
			steps: [{ step: 'function', function: 'open_deals' }],
		});
		expect(bad.status).toBe(422);
		expect(JSON.stringify(bad.body)).toMatch(/isn't written as a data flow step/);
	});
});
