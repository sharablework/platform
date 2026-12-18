// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Actions (§9.3 `action` trigger): code the app offers as a button on records, a tool for AI and an API call. It
 * gets the person's input and the record, runs as them within its capabilities, and shows them its result; an
 * action that asks to be confirmed becomes a Proposal in the chat. Functions run in child processes here.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let ws: string;
let dealId: string;
const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;
const live = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function connect(path: string): Promise<Client> {
	const client = new Client({ name: 'claude-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`http://sharable.test${path}`), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	return client;
}
async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data, record, input, log }) {
		if (!record) throw new Error('No deal');
		await data.deal.update(record.id, { stage: 'Won' });
		log.info('won', { deal: record.id, why: input.reason });
		return \`\${record.title} is won: \${input.reason}\`;
	},
});
`;

const TEST = `import { expect, it } from 'vitest';
import { createTestHost } from '@sharablework/extension-sdk/testing';
import fn from './mark-won';

it('marks the deal won', async () => {
	const host = createTestHost({ data: { deal: [{ id: 'd1', title: 'Big', stage: 'Proposal' }] } });
	const out = await host.run(fn, { record: { id: 'd1', title: 'Big' } as never, input: { reason: 'Signed today' } });
	expect(out).toBe('Big is won: Signed today');
	expect(host.records('deal')[0].stage).toBe('Won');
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'actor@example.com', 'Ari Actor');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	const seeded = await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	dealId = seeded.deals[0];
});

afterAll(async () => {
	await env?.stop();
});

describe('actions', () => {
	it('are written by the AI with their inputs, and their tests pass', async () => {
		const builder = await connect('/mcp/builder');
		const r = await call(builder, 'upsert_function', {
			app: 'crm',
			name: 'mark_won',
			label: 'Mark won',
			description: 'Mark the deal won, with why.',
			action: { label: 'Mark won', recordType: 'deal', ai: { expose: true, confirm: true } },
			inputs: [{ name: 'reason', label: 'Why it was won', type: 'text', required: true }],
			capabilities: { data: { deal: ['read', 'update'] } },
			source: SOURCE,
			test: TEST,
		});
		expect(r.check).toMatchObject({ ok: true });
		expect(r.check.tests).toEqual([expect.objectContaining({ ok: true })]);
		await builder.close();
	});

	it('show as a button on the data type, with what they ask for', async () => {
		const rt = (await maker.request('GET', preview('/_runtime'))).body;
		expect(rt.actions).toEqual([
			expect.objectContaining({
				name: 'mark_won',
				label: 'Mark won',
				recordType: 'deal',
				inputs: [expect.objectContaining({ name: 'reason', required: true })],
			}),
		]);
	});

	it('run on the record as the person, and answer them', async () => {
		const missing = await maker.request('POST', preview('/_actions/mark_won'), { recordId: dealId, input: {} });
		expect(missing.status).toBe(422);
		expect(JSON.stringify(missing.body)).toMatch(/Why it was won' is required/);
		const r = await maker.request('POST', preview('/_actions/mark_won'), {
			recordId: dealId,
			input: { reason: 'Signed today' },
		});
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		expect(r.body.output).toMatch(/is won: Signed today$/);
		expect((await maker.request('GET', preview(`/deal/${dealId}`))).body.stage).toBe('Won');
		// The record must be one the person can see.
		const nope = await maker.request('POST', preview('/_actions/mark_won'), {
			recordId: 'rec_missing',
			input: { reason: 'x' },
		});
		expect(nope.status).toBe(404);
	});

	it('become a tool for AI; one that asks to be confirmed waits for the person', async () => {
		await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, { note: 'With actions' });
		const crm = await connect(`/mcp/w/${ws}/apps/crm`);
		const tools = (await crm.listTools()).tools.map((t) => t.name);
		expect(tools).toContain('mark_won');
		const deals = (await maker.request('GET', live('/deal'))).body.items;
		const open = deals.find((d: any) => d.stage !== 'Won');
		const held = await call(crm, 'mark_won', { recordId: open.id, reason: 'Verbal yes' });
		expect(held.proposal).toMatchObject({ operation: 'action', action: { label: 'Mark won' }, title: open.title });
		expect(held.proposal.changes).toEqual([{ field: 'reason', label: 'Why it was won', to: 'Verbal yes' }]);
		// Nothing has run yet.
		expect((await maker.request('GET', live(`/deal/${open.id}`))).body.stage).toBe(open.stage);
		const done = await maker.request('POST', live(`/_proposals/${held.proposal.id}/confirm`));
		expect(done.status, JSON.stringify(done.body)).toBe(200);
		expect(done.body.proposal).toMatchObject({
			status: 'confirmed',
			result: { output: expect.stringMatching(/Verbal yes/) },
		});
		expect((await maker.request('GET', live(`/deal/${open.id}`))).body.stage).toBe('Won');
		await crm.close();
	});

	it('keep to their capabilities', async () => {
		const builder = await connect('/mcp/builder');
		await call(builder, 'upsert_function', {
			app: 'crm',
			name: 'mark_won',
			label: 'Mark won',
			action: { label: 'Mark won', recordType: 'deal' },
			inputs: [{ name: 'reason', label: 'Why it was won', type: 'text', required: true }],
			capabilities: { data: { deal: ['read'] } },
			source: SOURCE,
		});
		await builder.close();
		const r = await maker.request('POST', preview('/_actions/mark_won'), { recordId: dealId, input: { reason: 'x' } });
		expect(r.status).toBe(422);
		expect(r.body.error).toMatch(/didn’t declare 'update' on 'deal'/);
	});

	it('run on many records at once when made for it, from a list’s ticked rows', async () => {
		const builder = await connect('/mcp/builder');
		const r = await call(builder, 'upsert_function', {
			app: 'crm',
			name: 'mark_lost',
			label: 'Mark lost',
			action: { label: 'Mark lost', recordType: 'deal', bulk: true },
			capabilities: { data: { deal: ['read', 'update'] } },
			source: `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data, records }) {
		for (const r of records ?? []) await data.deal.update(r.id, { stage: 'Lost', loss_reason: 'Went quiet' });
		return 'Marked ' + (records ?? []).length + ' lost';
	},
});
`,
		});
		expect(r.check).toMatchObject({ ok: true });
		await builder.close();
		const rt = (await maker.request('GET', preview('/_runtime'))).body;
		expect(rt.actions.find((a: any) => a.name === 'mark_lost')).toMatchObject({ bulk: true });
		const ids = (await maker.request('GET', preview('/deal?limit=2'))).body.items.map((d: any) => d.id);
		const run = await maker.request('POST', preview('/_actions/mark_lost'), { recordIds: ids, input: {} });
		expect(run.status, JSON.stringify(run.body)).toBe(200);
		expect(run.body.output).toBe('Marked 2 lost');
		for (const id of ids) expect((await maker.request('GET', preview(`/deal/${id}`))).body.stage).toBe('Lost');
		// An action made for one record takes one.
		const one = await maker.request('POST', preview('/_actions/mark_won'), { recordIds: ids, input: { reason: 'x' } });
		expect(one.status).toBe(422);
	});
});
