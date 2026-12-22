/**
 * Integration tests for cross-subdomain marketing attribution persistence on new user sign-up (`workspaces.attribution`)
 * and the `POST /api/me/attribution` fallback endpoint against real Postgres + RLS + Better Auth.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, startTestEnv, type TestEnv } from '../src/index.ts';

const SAMPLE_ATTR = {
	aid: 'shv_integration_01',
	first_channel: 'ai_search',
	first_detail: 'chatgpt.com',
	first_landing: '/compare/lovable',
	first_ref: 'chatgpt.com',
	first_utm: {
		utm_source: 'chatgpt',
		utm_medium: 'ai',
		utm_campaign: 'compare_lovable',
	},
	first_seen: '2026-12-21T18:00:00Z',
	last_channel: 'ai_search',
	last_detail: 'chatgpt.com',
	last_landing: '/compare/lovable',
	last_ref: 'chatgpt.com',
	last_seen: '2026-12-21T18:02:15Z',
	last_page: '/pricing',
	trail: ['/compare/lovable', '/pricing'],
};

describe('marketing attribution persistence', () => {
	let env: TestEnv;

	beforeAll(async () => {
		env = await startTestEnv();
	});

	afterAll(async () => {
		await env.stop();
	});

	it('persists sharable_attr cookie automatically onto the new personal workspace during sign-up', async () => {
		const cookie = `sharable_attr=${encodeURIComponent(JSON.stringify(SAMPLE_ATTR))}`;
		const res = await env.server.app.request('/api/auth/sign-up/email', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				cookie,
			},
			body: JSON.stringify({
				email: 'attr-cookie@example.com',
				password: 'password-1234',
				name: 'Cookie Visitor',
			}),
		});
		expect(res.status).toBe(200);
		const token = res.headers.get('set-auth-token');
		expect(token).toBeTruthy();

		const meRes = await env.server.app.request('/api/me', {
			headers: { authorization: `Bearer ${token}` },
		});
		expect(meRes.status).toBe(200);
		const me = (await meRes.json()) as {
			user: { id: string; createdAt?: string };
			workspaces: { id: string; slug: string; plan?: string; createdAt?: string }[];
		};
		expect(me.user.createdAt).toBeTruthy();
		expect(me.workspaces[0]?.plan).toBe('free');
		expect(me.workspaces[0]?.createdAt).toBeTruthy();

		const saved = await env.server.core.workspaces.attributionOf(me.workspaces[0]!.id);
		expect(saved).toEqual({ ...SAMPLE_ATTR, source: 'cookie' });

		// First-write-wins: subsequent POST /api/me/attribution does not overwrite existing cookie attribution.
		const overwriteRes = await env.server.app.request('/api/me/attribution', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${token}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({
				attribution: { first_channel: 'paid', first_detail: 'google', source: 'query' },
			}),
		});
		expect(overwriteRes.status).toBe(200);
		expect(await overwriteRes.json()).toEqual({ recorded: false, workspaceId: me.workspaces[0]!.id });
		expect(await env.server.core.workspaces.attributionOf(me.workspaces[0]!.id)).toEqual({
			...SAMPLE_ATTR,
			source: 'cookie',
		});
	});

	it('persists fallback query-param attribution via POST /api/me/attribution when no cookie was sent at sign-up', async () => {
		const client = await signUp(env, 'attr-fallback@example.com', 'Query Visitor');
		const me = (await client.request('GET', '/api/me')).body;
		const wsId = me.workspaces[0].id as string;

		// No attribution initially
		expect(await env.server.core.workspaces.attributionOf(wsId)).toBeNull();

		const fallback = {
			first_channel: 'developer_community',
			first_detail: 'news.ycombinator.com',
			first_landing: '/sign-up',
			first_utm: { utm_source: 'hn', utm_campaign: 'show_hn' },
			last_channel: 'developer_community',
			source: 'query' as const,
		};

		const first = await client.request('POST', '/api/me/attribution', { attribution: fallback });
		expect(first.status).toBe(200);
		expect(first.body).toEqual({ recorded: true, workspaceId: wsId });
		expect(await env.server.core.workspaces.attributionOf(wsId)).toEqual(fallback);

		// Second call is a no-op (first-write-wins)
		const second = await client.request('POST', '/api/me/attribution', {
			attribution: { first_channel: 'direct', source: 'query' },
		});
		expect(second.status).toBe(200);
		expect(second.body).toEqual({ recorded: false, workspaceId: wsId });
		expect(await env.server.core.workspaces.attributionOf(wsId)).toEqual(fallback);
	});

	it('ignores malformed sharable_attr cookies without disrupting sign-up', async () => {
		const res = await env.server.app.request('/api/auth/sign-up/email', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				cookie: 'sharable_attr=%E0%A4%A; other=1',
			},
			body: JSON.stringify({
				email: 'attr-malformed@example.com',
				password: 'password-1234',
				name: 'Malformed Cookie',
			}),
		});
		expect(res.status).toBe(200);
		const token = res.headers.get('set-auth-token');
		const meRes = await env.server.app.request('/api/me', {
			headers: { authorization: `Bearer ${token}` },
		});
		const me = (await meRes.json()) as { workspaces: { id: string }[] };
		expect(await env.server.core.workspaces.attributionOf(me.workspaces[0]!.id)).toBeNull();
	});
});
