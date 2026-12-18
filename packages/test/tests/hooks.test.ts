// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Hooks (§9.3): a before-hook changes the values about to be saved or refuses the write in words, as the person; an
 * after-hook runs once the change is saved, with what changed. Functions run in child processes here.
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
const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

// The SDK by its name; other tests use its name before the rename, which still works.
const TIDY = `import { defineFunction, ValidationError } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ hook }) {
		const v = hook?.values ?? {};
		if (typeof v.amount === 'number' && v.amount > 1000000) throw new ValidationError('Deals over a million need a manager.', 'amount');
		return { title: String(v.title ?? '').trim().replace(/\\s+/g, ' ') };
	},
});
`;

const LOG = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ hook, data }) {
		const c = hook?.change;
		if (!c?.before || !c.after || c.before.stage === c.after.stage) return 'no stage change';
		await data.dealEvent.create({ title: \`\${c.after.title}: \${c.before.stage} → \${c.after.stage}\`, deal: c.recordId });
		return 'logged';
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'hooky@example.com', 'Hal Hooks');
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
	await call('create_table', {
		label: 'Deal event',
		fields: [
			{ label: 'Title', type: 'text' },
			{ label: 'Deal', type: 'reference', reference: { targets: ['deal'], cardinality: 'one' } },
		],
	});
	const app = (await maker.request('GET', `/api/admin/v1/w/${ws}/apps/crm`)).body.definition;
	await maker.request('PUT', `/api/admin/v1/w/${ws}/apps/crm`, { assets: [...app.assets, 'deal_event'] });
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('hooks', () => {
	it('are written by the AI and bound on the data type', async () => {
		const tidy = await call('upsert_function', {
			app: 'crm',
			name: 'tidy_deal',
			label: 'Tidy deals',
			hookOn: [{ recordType: 'deal', event: 'beforeCreate' }],
			capabilities: { data: { deal: ['read'] } },
			source: TIDY,
		});
		expect(tidy.check).toMatchObject({ ok: true });
		const log = await call('upsert_function', {
			app: 'crm',
			name: 'log_stage',
			label: 'Log stage changes',
			hookOn: [{ recordType: 'deal', event: 'afterUpdate' }],
			capabilities: { data: { deal: ['read'], deal_event: ['create'] } },
			source: LOG,
		});
		expect(log.check).toMatchObject({ ok: true });
		const rt = (await maker.request('GET', `/api/admin/v1/w/${ws}/record-types/deal`)).body.definition;
		expect(rt.hooks).toEqual([
			{ event: 'beforeCreate', function: 'tidy_deal' },
			{ event: 'afterUpdate', function: 'log_stage' },
		]);
	});

	it('change the values before they are saved, or refuse the write on a field', async () => {
		const made = await maker.request('POST', preview('/deal'), { title: '  Big   order ', company, amount: 10 });
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		expect(made.body.title).toBe('Big order');
		const refused = await maker.request('POST', preview('/deal'), { title: 'Huge', company, amount: 2_000_000 });
		expect(refused.status).toBe(422);
		expect(refused.body.errors).toEqual([
			expect.objectContaining({ path: 'amount', message: 'Deals over a million need a manager.' }),
		]);
	});

	it('run after a change is saved, with what changed', async () => {
		const deal = (await maker.request('GET', preview('/deal'))).body.items.find((d: any) => d.title === 'Big order');
		await maker.request('PATCH', preview(`/deal/${deal.id}`), { stage: 'Proposal' });
		await maker.request('PATCH', preview(`/deal/${deal.id}`), { amount: 12 });
		await env.runJobs();
		const events = (await maker.request('GET', preview('/deal_event'))).body.items;
		expect(events.map((e: any) => e.title)).toEqual(['Big order: Lead → Proposal']);
		expect(events[0].deal.id).toBe(deal.id);
		const runs = await call('list_function_runs', { app: 'crm', name: 'log_stage' });
		expect(runs.items.map((r: any) => r.output).sort()).toEqual(['logged', 'no stage change']);
	});
});
