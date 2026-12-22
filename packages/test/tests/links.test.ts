/** One-time sign-in links in builder tool results (§10.8). */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let ws: string;
let builder: Client;

const req = (path: string, init: RequestInit = {}) => env.server.app.request(path, init);

async function links(app: string): Promise<Record<string, string>> {
	const r = (await builder.callTool({ name: 'preview_url', arguments: { app } })) as { content: { text: string }[] };
	return JSON.parse(r.content[0].text).links;
}

const pathOf = (link: string) => {
	const u = new URL(link);
	return `${u.pathname}${u.search}`;
};

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'links@example.com', 'Lin Ks');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
	await seedCrm(env.server.core, p);
	await env.server.core.definitions.put(p, 'app', 'other', { name: 'Other', assets: ['company'] });
	builder = new Client({ name: 'links-test', version: '1' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('one-time sign-in links', () => {
	let cookie = '';

	it('gives each link its own token', async () => {
		const l = await links('crm');
		expect(Object.keys(l).sort()).toEqual(['app', 'build', 'explain', 'files', 'preview']);
		const tokens = Object.values(l).map((x) => new URL(x).searchParams.get('t'));
		expect(new Set(tokens).size).toBe(5);
		expect(l.preview).toMatch(/\/api\/link\?t=/);
	});

	it('redeems a token once, without referrer, and lands on the target', async () => {
		const l = await links('crm');
		const r = await req(pathOf(l.preview));
		expect(r.status).toBe(302);
		expect(r.headers.get('location')).toBe(`/w/${ws}/p/crm`);
		expect(r.headers.get('referrer-policy')).toBe('no-referrer');
		cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
		expect(cookie).toMatch(/^sharable_link=/);
		const again = await req(pathOf(l.preview));
		expect(again.headers.get('location')).toBe('/');
		expect(again.headers.get('set-cookie')).toBeNull();
	});

	it('reaches only its app', async () => {
		const h = { headers: { cookie } };
		const me = await (await req('/api/me', h)).json();
		expect(me.link).toEqual({ app: 'crm', workspace: ws });
		expect((await req(`/api/w/${ws}/apps/crm/v1/deal`, h)).status).toBe(200);
		expect((await req(`/api/w/${ws}/apps/crm/preview/v1/_runtime`, h)).status).toBe(200);
		expect((await req(`/api/admin/v1/w/${ws}/apps/crm/versions`, h)).status).toBe(200);
		expect((await req(`/api/w/${ws}/apps/other/v1/company`, h)).status).toBe(401);
		expect((await req(`/api/w/${ws}/apps`, h)).status).toBe(401);
		expect((await req(`/api/admin/v1/w/${ws}/members`, h)).status).toBe(401);
		const write = await req(`/api/admin/v1/w/${ws}/tables/company`, {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: '{"label":"X"}',
		});
		expect(write.status).toBe(401);
	});

	it('is not accepted by MCP', async () => {
		const r = await req('/mcp/builder', {
			method: 'POST',
			headers: { cookie, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
		});
		expect(r.status).toBe(401);
	});

	it('refuses expired tokens', async () => {
		const l = await links('crm');
		await env.server.core.db.systemWrite('test-expire').run((tx) =>
			tx
				.updateTable('link_tokens')
				.set({ expires_at: new Date(Date.now() - 1000) })
				.execute(),
		);
		const r = await req(pathOf(l.app));
		expect(r.headers.get('location')).toBe('/');
	});

	it('ignores Slackbot link-preview prefetches so one-time tokens are not burned before the user clicks', async () => {
		const l = await links('crm');
		const botRes = await req(pathOf(l.app), {
			headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' },
		});
		expect(botRes.status).toBe(200);
		expect(botRes.headers.get('set-cookie')).toBeNull();
		// Token must still be valid for the real person clicking next
		const humanRes = await req(pathOf(l.app));
		expect(humanRes.status).toBe(302);
		expect(humanRes.headers.get('location')).toBe(`/w/${ws}/a/crm`);
		expect(humanRes.headers.get('set-cookie')).toMatch(/^sharable_link=/);
	});

	it('clears the sharable_link cookie alongside Better Auth cookies on sign-out', async () => {
		const signIn = await req('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
			body: JSON.stringify({ email: 'links@example.com', password: 'password-1234' }),
		});
		expect(signIn.status).toBe(200);
		const authCookie = signIn.headers
			.getSetCookie()
			.map((c) => c.split(';')[0])
			.join('; ');
		const bothCookies = `${authCookie}; ${cookie}`;

		const meBefore = await req('/api/me', { headers: { cookie: bothCookies } });
		expect(meBefore.status).toBe(200);
		expect(meBefore.headers.get('cache-control')).toBe('no-store');

		const signOut = await req('/api/auth/sign-out', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: 'http://localhost:5173',
				cookie: bothCookies,
			},
			body: JSON.stringify({}),
		});
		expect(signOut.status).toBe(200);
		const cleared = signOut.headers.getSetCookie();
		expect(cleared.some((c) => /^better-auth\.session_token=;.*Max-Age=0/.test(c))).toBe(true);
		expect(cleared.some((c) => /^sharable_link=;.*Max-Age=0/.test(c))).toBe(true);

		// Even presenting the old Better Auth cookie fails because the DB session was revoked.
		expect((await req('/api/me', { headers: { cookie: authCookie } })).status).toBe(401);
		// Without the cleared cookies, /api/me is unauthenticated.
		expect((await req('/api/me')).status).toBe(401);
	});

	it('gives plain links when the workspace turns tokens off', async () => {
		await env.server.core.db.systemWrite('test-setting').run((tx) =>
			tx
				.updateTable('workspaces')
				.set({ settings: JSON.stringify({ linkTokens: false }) as never })
				.execute(),
		);
		const l = await links('crm');
		expect(l.preview).toBe(`http://localhost:5173/w/${ws}/p/crm`);
	});
});
