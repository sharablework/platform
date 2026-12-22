/**
 * API security unit tests: link-session read-only admin restriction & rate-limit spoofing resistance.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { clearLinkCookie, linkAllows } from './link-session.ts';
import { onError } from './problem.ts';
import { rateLimit } from './rate-limit.ts';

describe('linkAllows() admin privilege restriction', () => {
	const session = {
		userId: 'u_1',
		name: 'Ada',
		email: 'ada@example.com',
		workspaceId: 'ws_1',
		workspaceSlug: 'acme',
		app: 'crm',
		exp: Date.now() + 60_000,
	};

	it('allows read-only GET on app admin endpoints but blocks mutations', () => {
		expect(linkAllows(session, 'GET', '/api/admin/v1/w/acme/apps/crm/versions')).toBe(true);
		expect(linkAllows(session, 'POST', '/api/admin/v1/w/acme/apps/crm/api-keys')).toBe(false);
		expect(linkAllows(session, 'POST', '/api/admin/v1/w/acme/apps/crm/people')).toBe(false);
		expect(linkAllows(session, 'POST', '/api/admin/v1/w/acme/apps/crm/package')).toBe(false);
		expect(linkAllows(session, 'DELETE', '/api/admin/v1/w/acme/apps/crm')).toBe(false);
	});

	it('builds clearLinkCookie() matching linkCookie attributes', () => {
		expect(clearLinkCookie('http://localhost:5173')).toBe('sharable_link=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
		expect(clearLinkCookie('https://app.sharable.work')).toBe(
			'sharable_link=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
		);
	});
});

describe('rateLimit() credential-header spoofing resistance', () => {
	it('blocks rotating fake Authorization headers after anonymousPerMinute is exhausted', async () => {
		const app = new Hono();
		app.onError(onError);
		app.use('*', rateLimit({ perMinute: 100, anonymousPerMinute: 3 }));
		app.get('/api/protected', (c) => c.json({ error: 'unauthorized' }, 401));

		for (let i = 0; i < 3; i++) {
			const res = await app.request('/api/protected', {
				headers: {
					authorization: `Bearer fake-token-${i}`,
					'x-forwarded-for': '203.0.113.42',
				},
			});
			expect(res.status).toBe(401);
		}
		const blocked = await app.request('/api/protected', {
			headers: {
				authorization: 'Bearer fake-token-999',
				'x-forwarded-for': '203.0.113.42',
			},
		});
		expect(blocked.status).toBe(429);
	});
});
