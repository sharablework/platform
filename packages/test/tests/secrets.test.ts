// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Secrets and other services from code (§9.3): code declares the hosts it calls and the secrets it reads; calls go
 * through the platform's egress proxy, secrets never reach the logs, and nothing undeclared is reachable.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
let dealId: string;
const calls: { url: string; auth: string | null; body: string }[] = [];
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
	async run({ record, input, secrets, fetch, log }) {
		log.info('using ' + secrets.HOOK_KEY);
		const res = await fetch('https://hooks.example.test/notify', {
			method: 'POST',
			headers: { authorization: 'Bearer ' + secrets.HOOK_KEY, 'content-type': 'application/json' },
			body: JSON.stringify({ deal: record?.title, note: input.note }),
		});
		const { id } = (await res.json()) as { id: string };
		if (input.note === 'elsewhere') await globalThis.fetch('https://not-declared.example.test/');
		if (input.note === 'plain') await globalThis.fetch('http://hooks.example.test/notify');
		return 'Sent as ' + id + ' (' + secrets.HOOK_KEY + ')';
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({
		listen: true,
		host: {
			egress: {
				fetch: (async (url: string, init?: RequestInit) => {
					calls.push({ url, auth: new Headers(init?.headers).get('authorization'), body: String(init?.body ?? '') });
					return new Response(JSON.stringify({ id: `n${calls.length}` }), {
						headers: { 'content-type': 'application/json' },
					});
				}) as typeof fetch,
			},
		},
	});
	maker = await signUp(env, 'sec@example.com', 'Sam Secret');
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
	const r = await call('upsert_function', {
		app: 'crm',
		name: 'notify_team',
		label: 'Tell the team',
		action: { label: 'Tell the team', recordType: 'deal' },
		inputs: [{ name: 'note', label: 'Note', type: 'text' }],
		capabilities: { data: { deal: ['read'] }, network: ['hooks.example.test'], secrets: ['HOOK_KEY'] },
		source: SOURCE,
	});
	expect(r.check).toMatchObject({ ok: true });
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('secrets and other services', () => {
	it('says which secret to set before the code can run, and where', async () => {
		const listed = await call('list_secrets');
		expect(listed.secrets).toEqual([{ name: 'HOOK_KEY', set: false, usedBy: ['notify_team'] }]);
		expect(listed.secretsLink).toMatch(/\/workspace\/secrets$/);
		const r = await maker.request('POST', preview('/_actions/notify_team'), {
			recordId: dealId,
			input: { note: 'hi' },
		});
		expect(r.status).toBe(422);
		expect(r.body.error).toMatch(/Set the secret HOOK_KEY first/);
		expect(calls).toHaveLength(0);
	});

	it('calls the declared service with the secret, and keeps the secret out of logs and results', async () => {
		expect((await maker.request('PUT', admin('/secrets/HOOK_KEY'), { value: 'sk-very-secret' })).status).toBe(204);
		expect((await maker.request('GET', admin('/secrets'))).body.items[0]).toMatchObject({
			name: 'HOOK_KEY',
			usedBy: ['notify_team'],
		});
		const r = await maker.request('POST', preview('/_actions/notify_team'), {
			recordId: dealId,
			input: { note: 'hi' },
		});
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		expect(calls[0]).toMatchObject({ url: 'https://hooks.example.test/notify', auth: 'Bearer sk-very-secret' });
		expect(JSON.parse(calls[0].body)).toMatchObject({ note: 'hi' });
		expect(r.body.output).toBe('Sent as n1 ([secret])');
		const runs = await call('list_function_runs', { app: 'crm', name: 'notify_team' });
		expect(JSON.stringify(runs)).not.toContain('sk-very-secret');
		expect(runs.items[0].logs[0].message).toBe('using [secret]');
	});

	it('shows in the transparency report what it calls and which secrets it uses', async () => {
		const r = await call('explain_app', { app: 'crm', draft: true });
		expect(r.report.code).toEqual(
			expect.arrayContaining([
				expect.stringMatching(
					/^Tell the team \(action\): A button on deals\. Runs as the person who uses it; reads deal; calls hooks\.example\.test; uses the secrets HOOK_KEY\./,
				),
			]),
		);
	});

	it('reaches nothing it didn’t declare, and only over https', async () => {
		for (const [note, pattern] of [
			['elsewhere', /didn't declare 'not-declared\.example\.test'/],
			['plain', /only call https/],
		] as const) {
			const r = await maker.request('POST', preview('/_actions/notify_team'), { recordId: dealId, input: { note } });
			expect(r.status).toBe(422);
			expect(r.body.error).toMatch(pattern);
		}
		expect(calls.map((c) => c.url)).not.toContain('https://not-declared.example.test/');
	});
});
