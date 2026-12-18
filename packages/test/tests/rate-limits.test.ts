/**
 * Rate limits (§12): each signed-in caller and each address without credentials gets so many requests a minute; a
 * caller over it is told when to try again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;

beforeAll(async () => {
	env = await startTestEnv({ rateLimits: { perMinute: 30, anonymousPerMinute: 5 } });
	maker = await signUp(env, 'busy@example.com', 'Bea Busy');
});

afterAll(async () => {
	await env?.stop();
});

const anonymous = (address: string) =>
	env.server.app.request('/api/me', { headers: { 'x-forwarded-for': `${address}, 10.0.0.1` } });

describe('rate limits', () => {
	it('stop an address calling without signing in after its limit, and say when to try again', async () => {
		for (let i = 0; i < 5; i++) expect((await anonymous('198.51.100.7')).status).toBe(401);
		const over = await anonymous('198.51.100.7');
		expect(over.status).toBe(429);
		expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(((await over.json()) as { detail: string }).detail).toMatch(/at most 5 a minute without signing in/);
		// Another address is counted on its own.
		expect((await anonymous('198.51.100.8')).status).toBe(401);
	});

	it('give each signed-in caller its own, larger allowance', async () => {
		for (let i = 0; i < 30; i++) expect((await maker.request('GET', '/api/me')).status).toBe(200);
		expect((await maker.request('GET', '/api/me')).status).toBe(429);
	});

	it('leave health checks alone', async () => {
		for (let i = 0; i < 10; i++) expect((await env.server.app.request('/api/health')).status).toBe(200);
	});
});
