// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * AI from code (§9.3): code that declares AI can ask a model through the platform; what it reads then follows the
 * workspace's rules for AI, every call is metered, and code that didn't declare it can't.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ModelRequest } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
let dealId: string;
const asked: ModelRequest[] = [];
const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ record, data, ai }) {
		const deal = await data.deal.get(record!.id);
		const { text } = await ai.generate({
			system: 'You write one-line summaries.',
			prompt: 'Summarise: ' + JSON.stringify(deal),
			maxTokens: 100000,
		});
		return text;
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({
		listen: true,
		host: {
			models: {
				defaultModel: 'fake-model',
				generate: async (r: ModelRequest) => {
					asked.push(r);
					return { text: 'A fine deal.', model: 'fake-model', usage: { inputTokens: 12, outputTokens: 4 } };
				},
			},
		},
	});
	maker = await signUp(env, 'ai@example.com', 'Ada Ai');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	dealId = (await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws))).deals[0];
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	// The deal's amount is restricted: the default rules keep it from AI.
	const t = (await maker.request('GET', admin('/tables/deal'))).body.definition;
	t.fields = t.fields.map((f: any) =>
		f.name === 'amount' ? { ...f, classification: { level: 'restricted', labels: [], source: 'confirmed' } } : f,
	);
	expect((await maker.request('PUT', admin('/tables/deal'), t)).status).toBeLessThan(300);
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

async function upsert(name: string, ai: boolean) {
	const r = await call('upsert_function', {
		app: 'crm',
		name,
		label: ai ? 'Summarise' : 'Summarise quietly',
		action: { label: ai ? 'Summarise' : 'Summarise quietly', recordType: 'deal' },
		capabilities: { data: { deal: ['read'] }, ...(ai ? { ai: true } : {}) },
		source: SOURCE,
	});
	expect(r.check).toMatchObject({ ok: true });
}

describe('AI from code', () => {
	it('asks the model, without what the workspace keeps from AI, and meters the call', async () => {
		await upsert('summarise', true);
		const r = await maker.request('POST', preview('/_actions/summarise'), { recordId: dealId });
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		expect(r.body.output).toBe('A fine deal.');
		expect(asked).toHaveLength(1);
		expect(asked[0]).toMatchObject({ system: 'You write one-line summaries.', maxTokens: 4096 });
		expect(asked[0].purpose).toBe('function:crm/summarise');
		const prompt = asked[0].messages[0].content as string;
		expect(prompt).toContain('"title"');
		expect(prompt).not.toContain('"amount"');
		const usage = await env.server.core.db
			.systemWrite('test')
			.run((tx) => tx.selectFrom('usage_events').selectAll().where('kind', '=', 'model.call').execute());
		expect(usage.some((u: any) => JSON.stringify(u).includes('summarise'))).toBe(true);
	});

	it('says in the transparency report that it asks AI', async () => {
		const r = await call('explain_app', { app: 'crm', draft: true });
		expect(r.report.code).toEqual(expect.arrayContaining([expect.stringMatching(/^Summarise \(action\).*asks AI/)]));
	});

	it('refuses code that didn’t declare AI', async () => {
		await upsert('summarise_quietly', false);
		const r = await maker.request('POST', preview('/_actions/summarise_quietly'), { recordId: dealId });
		expect(r.status).toBe(422);
		expect(r.body.error).toMatch(/didn’t declare AI/);
		expect(asked).toHaveLength(1);
	});
});
