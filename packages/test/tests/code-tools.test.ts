// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * LLM code tools (§10.6): the agent writes the app's files and runs every check, iterating on structured errors.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;

async function result(name: string, args: Record<string, unknown>) {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	return { isError: r.isError, text: r.content.map((c) => c.text).join('\n') };
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = await result(name, args);
	if (r.isError) throw new Error(r.text);
	return JSON.parse(r.text);
}

const source = (stage: string) => `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data }) {
		const open = await data.deal.list({ filter: { field: 'stage', op: 'eq', value: '${stage}' } });
		return open.length + ' deals';
	},
});
`;

const TEST = `import { expect, it } from 'vitest';
import { createTestHost } from '@sharablework/extension-sdk/testing';
import fn from './count-deals';

it('counts deals', async () => {
	const host = createTestHost({ data: { deal: [{ id: 'd1', title: 'A', stage: 'Lead' }] } });
	expect(await host.run(fn)).toBe('1 deals');
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'code@example.com', 'Cody Tools');
	const ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	await call('upsert_function', {
		app: 'crm',
		name: 'count_deals',
		label: 'Count deals',
		capabilities: { data: { deal: ['read'] } },
		source: source('Lead'),
	});
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('code tools', () => {
	it('say what is missing: a function without a test is a warning, not an error', async () => {
		const r = await call('run_checks', { app: 'crm' });
		expect(r.ok).toBe(true);
		expect(r.warnings).toContain('count_deals has no test.');
	});

	it('write code and its test as files, beside the files already there', async () => {
		const pkg = (await call('export_package', { app: 'crm' })).files;
		expect(pkg['functions/count-deals.ts']).toContain("'Lead'");
		const r = await call('write_files', {
			app: 'crm',
			files: { 'functions/count-deals.ts': source('Proposal'), 'functions/count-deals.test.ts': TEST },
		});
		expect(r.errors).toEqual([]);
		expect(r.changed).toEqual([{ kind: 'function', name: 'count_deals', created: false }]);
		const fn = (await call('get_definition', { kind: 'function', name: 'count_deals' })).definition;
		expect(fn.source).toContain("'Proposal'");
		expect(fn.test).toBe(TEST);
		const checks = await call('run_checks', { app: 'crm' });
		expect(checks.ok).toBe(true);
		expect(checks.warnings).not.toContain('count_deals has no test.');
	});

	it('give type errors by file and line, which stop a publish', async () => {
		await call('write_files', {
			app: 'crm',
			files: { 'functions/count-deals.ts': source('Lead').replace('open.length', 'open.size') },
		});
		const r = await call('run_checks', { app: 'crm' });
		expect(r.ok).toBe(false);
		expect(r.errors[0]).toMatchObject({ path: expect.stringMatching(/^function:count_deals\.source:\d+:\d+$/) });
		expect(r.errors[0].message).toMatch(/size/);
	});

	it('keep the lock and shared copies out of reach', async () => {
		const r = await result('write_files', { app: 'crm', files: { 'sharable.lock.yaml': 'assets: {}' } });
		expect(r.isError).toBe(true);
		expect(r.text).toMatch(/kept by Sharable/);
	});
});
