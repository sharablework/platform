// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Long-running automations (§9.7): up to hours, as their own task. Starting one returns at once; the run finishes
 * when the task does, with its output and what it wrote. Functions (and long runs) run in child processes here.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
let company: string;

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SLOW = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data, log }) {
		await new Promise((r) => setTimeout(r, 300));
		const deals = await data.deal.list();
		log.info('counted');
		return 'counted ' + deals.length;
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'long@example.com', 'Lon Grun');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	company = (await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws)))
		.companies[0];
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	void company;
}, 120_000);

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('long runs', () => {
	it('are only for automations nobody waits for', async () => {
		const bad = await builder.callTool({
			name: 'upsert_function',
			arguments: {
				app: 'crm',
				name: 'slow_button',
				label: 'Slow button',
				action: { label: 'Slow', recordType: 'deal' },
				runsLongMinutes: 60,
				capabilities: { data: { deal: ['read'] } },
				source: SLOW,
			},
		});
		expect(bad.isError).toBe(true);
	});

	it('start at once and finish when their task does', async () => {
		const made = await call('upsert_function', {
			app: 'crm',
			name: 'nightly_count',
			label: 'Count deals',
			runsLongMinutes: 90,
			capabilities: { data: { deal: ['read'] } },
			source: SLOW,
		});
		expect(made.check).toMatchObject({ ok: true });
		const fn = (await maker.request('GET', `/api/admin/v1/w/${ws}/functions/nightly_count`)).body.definition;
		expect(fn.longRunning).toEqual({ minutes: 90 });
		const started = (await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/nightly_count/run`, {}))
			.body;
		expect(started).toMatchObject({ status: 'running', finishedAt: null });
		// The task finishes on its own; the next look records it.
		for (let i = 0; i < 50; i++) {
			await env.runJobs();
			const runs = (await call('list_function_runs', { app: 'crm', name: 'nightly_count' })).items;
			if (runs[0]?.status !== 'running') break;
			await new Promise((r) => setTimeout(r, 200));
		}
		const [run] = (await call('list_function_runs', { app: 'crm', name: 'nightly_count' })).items;
		expect(run).toMatchObject({ id: started.id, status: 'succeeded' });
		expect(run.output).toMatch(/^counted \d+$/);
		expect(JSON.stringify(run.logs)).toContain('counted');
	});
});
