// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Customer site domains (§15.2): a public app on the customer's own domain. Builders add it; it serves once the edge
 * says so (CNAME and certificate); the web app finds the app from the hostname; removing it stops it at the edge.
 */
import { createLocalDomains } from '@sharablework/platform-local';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
const waiting = new Set(['wait.example.org']);
const edge = createLocalDomains({ pending: waiting });
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
const resolve = async (host: string) => {
	const r = await env.server.app.request(`/api/sites/resolve?host=${encodeURIComponent(host)}`);
	return { status: r.status, body: r.status === 200 ? await r.json() : null };
};

beforeAll(async () => {
	env = await startTestEnv({ host: { domains: edge } });
	ana = await signUp(env, 'studio@example.com', 'Stu Dio');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('site domains', () => {
	it('are only for apps anyone can open', async () => {
		const r = await ana.request('POST', admin('/apps/crm/domains'), { domain: 'book.example.org' });
		expect(r.status).toBe(422);
		expect(r.body.detail).toContain('anyone can open');
		const app = (await ok(ana.request('GET', admin('/apps/crm')))).definition;
		await ok(ana.request('PUT', admin('/apps/crm'), { ...app, audience: { kind: 'public' } }));
		await ok(ana.request('POST', admin('/apps/crm/publish'), {}));
	});

	it('serve the app on the domain once the edge says so', async () => {
		expect((await ana.request('POST', admin('/apps/crm/domains'), { domain: 'not a domain' })).status).toBe(422);
		const added = await ok(ana.request('POST', admin('/apps/crm/domains'), { domain: 'https://Book.Example.org/' }));
		expect(added).toMatchObject({
			domain: 'book.example.org',
			state: 'active',
			dns: { type: 'CNAME', name: 'book.example.org', value: 'sites.localhost' },
		});
		expect(edge.attached.has('book.example.org')).toBe(true);
		expect(await resolve('BOOK.example.org:443')).toEqual({ status: 200, body: { workspace: ws, app: 'crm' } });
		expect((await resolve('elsewhere.example.org')).status).toBe(404);
		expect((await ana.request('POST', admin('/apps/crm/domains'), { domain: 'book.example.org' })).status).toBe(409);
	});

	it('wait for the CNAME and certificate before serving', async () => {
		const added = await ok(ana.request('POST', admin('/apps/crm/domains'), { domain: 'wait.example.org' }));
		expect(added.state).toBe('pending');
		expect((await resolve('wait.example.org')).status).toBe(404);
		waiting.delete('wait.example.org');
		await env.server.core.sites.checkPending();
		expect((await resolve('wait.example.org')).status).toBe(200);
		const list = (await ok(ana.request('GET', admin('/apps/crm/domains')))).items;
		expect(list.map((d: any) => [d.domain, d.state])).toEqual([
			['book.example.org', 'active'],
			['wait.example.org', 'active'],
		]);
	});

	it('stop serving when removed, at the edge too', async () => {
		await ok(ana.request('DELETE', admin('/apps/crm/domains/wait.example.org')));
		expect((await resolve('wait.example.org')).status).toBe(404);
		expect(edge.attached.has('wait.example.org')).toBe(false);
	});

	it('are added by the app’s builders only', async () => {
		const bo = await signUp(env, 'bo@example.com', 'Bo');
		await ok(ana.request('POST', admin('/members'), { email: 'bo@example.com', role: 'member' }));
		expect((await bo.request('POST', admin('/apps/crm/domains'), { domain: 'x.example.org' })).status).toBe(403);
	});
});
