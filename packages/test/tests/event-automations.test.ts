// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * `event` automations (§9.3, §13.4): code that runs when something happens in the app, as the app, once per event,
 * and never again because of its own changes. Functions run in child processes here.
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
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const NOTE = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ event, data }) {
		if (!event || event.data.recordType !== 'deal') return 'not a deal';
		await data.deal.update(String(event.data.id), { loss_reason: event.type });
		return event.type;
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'events@example.com', 'Eva Events');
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
}, 120_000);

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('event automations', () => {
	it('are written by the AI with the events they listen to', async () => {
		const r = await call('upsert_function', {
			app: 'crm',
			name: 'note_deal',
			label: 'Note deal changes',
			on: { events: ['record.created', 'record.updated'], recordTypes: ['deal'] },
			capabilities: { data: { deal: ['read', 'update'] } },
			source: NOTE,
		});
		expect(r.check).toMatchObject({ ok: true });
		const fn = (await maker.request('GET', `/api/admin/v1/w/${ws}/functions/note_deal`)).body.definition;
		expect(fn.trigger).toEqual({ kind: 'event', events: ['record.created', 'record.updated'], recordTypes: ['deal'] });
		expect(fn.runAs).toBe('app');
		const bad = await builder.callTool({
			name: 'upsert_function',
			arguments: {
				app: 'crm',
				name: 'listens_to_nothing',
				label: 'Nope',
				on: { events: ['record.created'], recordTypes: ['no_such_type'] },
				capabilities: { data: {} },
				source: NOTE,
			},
		});
		expect(bad.isError).toBe(true);
		await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, {});
	});

	it('run once per event, as the app, and not again for their own changes', async () => {
		const made = await maker.request('POST', data('/deal'), { title: 'Evented', company, amount: 3 });
		expect(made.status).toBe(201);
		await env.runJobs();
		const after = (await maker.request('GET', data(`/deal/${made.body.id}`))).body;
		expect(after.loss_reason).toBe('record.created');
		let runs = (await call('list_function_runs', { app: 'crm', name: 'note_deal' })).items;
		expect(runs.map((r: any) => [r.trigger, r.status, r.output])).toEqual([['event', 'succeeded', 'record.created']]);
		// A person's change is an event; the automation's own update after it is not.
		await maker.request('PATCH', data(`/deal/${made.body.id}`), { amount: 4 });
		await env.runJobs();
		runs = (await call('list_function_runs', { app: 'crm', name: 'note_deal' })).items;
		expect(runs).toHaveLength(2);
		expect(runs[0].output).toBe('record.updated');
		// Other data types don't start it.
		await maker.request('POST', data('/company'), { name: 'Not a deal' });
		await env.runJobs();
		expect((await call('list_function_runs', { app: 'crm', name: 'note_deal' })).items).toHaveLength(2);
	});

	it('say when they run, in words', async () => {
		const list = await maker.request('GET', `/api/admin/v1/w/${ws}/apps/crm/functions`);
		const fn = list.body.items.find((f: any) => f.name === 'note_deal');
		expect(fn.when).toBe('When a record is added or a record changes');
	});
});
