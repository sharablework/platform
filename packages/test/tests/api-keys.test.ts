// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Data API keys (§14.2): a key for one app's data API, acting as the person who made it, shown once, optionally
 * read-only, always on the data API channel, and nowhere else.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

/** A request with a key and nothing else. */
async function withKey(
	key: string,
	method: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) {
	const r = await env.server.app.request(path, {
		method,
		headers: {
			authorization: `Bearer ${key}`,
			...(body !== undefined ? { 'content-type': 'application/json' } : {}),
			...headers,
		},
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const text = await r.text();
	return {
		status: r.status,
		body: text && (r.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text,
	};
}

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'keys@example.com', 'Kai Keys');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
	await ok(ana.request('POST', admin('/apps/crm/publish'), {}));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('data API keys', () => {
	let key: string;
	let readKey: string;

	it('makes a key shown once, and lists it without its secret', async () => {
		const made = await ok(ana.request('POST', admin('/apps/crm/api-keys'), { label: 'Nightly export' }));
		key = made.key;
		expect(key).toMatch(/^swk_[0-9a-f]{16}_[0-9a-f]{48}$/);
		readKey = (await ok(ana.request('POST', admin('/apps/crm/api-keys'), { label: 'Dashboard', readOnly: true }))).key;
		const list = (await ok(ana.request('GET', admin('/apps/crm/api-keys')))).items;
		expect(list.map((k: any) => k.label)).toEqual(['Nightly export', 'Dashboard']);
		expect(JSON.stringify(list)).not.toContain(key.slice(-48));
		const stored = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('api_keys').select('hash').execute());
		expect(JSON.stringify(stored)).not.toContain(key.slice(-48));
	});

	it("reads and writes the app's data as its owner", async () => {
		const list = await withKey(key, 'GET', data('/deal'));
		expect(list.status).toBe(200);
		expect(list.body.items.length).toBeGreaterThan(0);
		const made = await withKey(key, 'POST', data('/deal'), {
			title: 'From a script',
			company: list.body.items[0].company,
			amount: 10,
		});
		expect(made.status).toBe(201);
		const history = await ok(ana.request('GET', admin(`/records/deal/${made.body.id}/history`)));
		expect(history.items[0].principal).toContain('member:');
	});

	it('only reads with a read-only key', async () => {
		expect((await withKey(readKey, 'GET', data('/deal'))).status).toBe(200);
		const write = await withKey(readKey, 'POST', data('/deal'), { title: 'Nope' });
		expect(write.status).toBe(403);
		expect(write.body.detail).toContain('only read');
	});

	it('reaches nothing but its own app’s data API', async () => {
		expect((await withKey(key, 'GET', admin('/apps'))).status).toBe(401);
		expect((await withKey(key, 'GET', `/api/w/${ws}/apps/crm/preview/v1/deal`)).status).toBe(401);
		expect((await withKey(key, 'GET', `/api/w/${ws}/apps/other/v1/deal`)).status).toBe(403);
		expect((await withKey(key, 'GET', '/api/me')).status).toBe(401);
		// One character different (always different: a key may already end in 0).
		const tampered = `${key.slice(0, -1)}${key.endsWith('0') ? '1' : '0'}`;
		expect((await withKey(tampered, 'GET', data('/deal'))).status).toBe(401);
		// Making more keys takes a person.
		expect((await withKey(key, 'POST', admin('/apps/crm/api-keys'), { label: 'x' })).status).toBe(401);
	});

	it('is always the data API, so its data rules apply', async () => {
		const rules = await ok(ana.request('GET', admin('/data-rules')));
		await ok(
			ana.request('PUT', admin('/data-rules'), {
				policies: [
					...rules.policies,
					{ rule: { data: { labels: ['pii'] }, where: 'api', who: 'everyone', effect: 'hide' } },
				],
				audience: rules.audience,
			}),
		);
		const r = await withKey(key, 'GET', data('/contact'), undefined, { 'sharable-channel': 'ui' });
		expect(r.status).toBe(200);
		expect(r.body.items[0]).not.toHaveProperty('email');
	});

	it('stops working once revoked', async () => {
		const list = (await ok(ana.request('GET', admin('/apps/crm/api-keys')))).items;
		await ok(ana.request('DELETE', admin(`/apps/crm/api-keys/${list[0].id}`)));
		expect((await withKey(key, 'GET', data('/deal'))).status).toBe(401);
		expect((await withKey(readKey, 'GET', data('/deal'))).status).toBe(200);
	});
});
