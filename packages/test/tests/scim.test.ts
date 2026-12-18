// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * SCIM 2.0 provisioning (§11.1): an identity provider adds, renames and deactivates a workspace's people with the
 * workspace's SCIM token. People without an Sharable sign-in yet join on their first sign-in; deactivated people
 * leave at once; the owner can't be removed this way.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
let token: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

async function scim(method: string, path: string, body?: unknown, bearer = token) {
	const r = await env.server.app.request(`/api/scim/v2${path}`, {
		method,
		headers: {
			authorization: `Bearer ${bearer}`,
			...(body !== undefined ? { 'content-type': 'application/scim+json' } : {}),
		},
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const text = await r.text();
	return { status: r.status, type: r.headers.get('content-type'), body: text ? JSON.parse(text) : null };
}

const members = async () => (await ok(ana.request('GET', admin('/members')))).items.map((m: any) => m.email).sort();

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'ana@acme.example', 'Ana Admin');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('SCIM provisioning', () => {
	it('works only with a workspace’s SCIM token, which admins make and is shown once', async () => {
		const made = await ok(ana.request('POST', admin('/scim-tokens'), { label: 'Okta' }));
		token = made.token;
		expect(token).toMatch(/^ulscim_[0-9a-f]{16}_[0-9a-f]{48}$/);
		const view = await ok(ana.request('GET', admin('/sso')));
		expect(view.scimTokens).toEqual([expect.objectContaining({ label: 'Okta' })]);
		expect(JSON.stringify(view)).not.toContain(token.slice(-48));
		expect(view.urls.scimBase).toMatch(/\/api\/scim\/v2$/);
		const refused = await scim('GET', '/Users', undefined, `ulscim_0000000000000000_${'0'.repeat(48)}`);
		expect(refused.status).toBe(401);
		expect(refused.body.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:Error']);
		expect((await scim('GET', '/ServiceProviderConfig')).body.patch).toEqual({ supported: true });
	});

	it('adds someone who has no sign-in yet; they join on their first sign-in', async () => {
		const r = await scim('POST', '/Users', {
			schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
			userName: 'Pat@Acme.example',
			externalId: '00u1',
			name: { givenName: 'Pat', familyName: 'Lee' },
			emails: [{ value: 'pat@acme.example', primary: true }],
			active: true,
		});
		expect(r.status).toBe(201);
		expect(r.type).toContain('application/scim+json');
		expect(r.body).toMatchObject({ userName: 'pat@acme.example', displayName: 'Pat Lee', active: true });
		expect(await members()).toEqual(['ana@acme.example']);
		const pat = await signUp(env, 'pat@acme.example', 'Patricia');
		const workspaces = (await pat.request('GET', '/api/me')).body.workspaces.map((w: any) => w.slug);
		expect(workspaces).toContain(ws);
		expect(await members()).toEqual(['ana@acme.example', 'pat@acme.example']);
		const found = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "pat@acme.example"')}`);
		expect(found.body).toMatchObject({ totalResults: 1, Resources: [{ id: r.body.id, externalId: '00u1' }] });
		expect((await scim('POST', '/Users', { userName: 'pat@acme.example' })).status).toBe(409);
	});

	it('removes a deactivated person at once, and takes them back when reactivated', async () => {
		const id = (await scim('GET', `/Users?filter=${encodeURIComponent('externalId eq "00u1"')}`)).body.Resources[0].id;
		// Entra ID sends the value as a string.
		const off = await scim('PATCH', `/Users/${id}`, {
			schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
			Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
		});
		expect(off.body.active).toBe(false);
		expect(await members()).toEqual(['ana@acme.example']);
		// Okta sends an object of attributes.
		const on = await scim('PATCH', `/Users/${id}`, {
			Operations: [{ op: 'replace', value: { active: true, displayName: 'Pat L.' } }],
		});
		expect(on.body).toMatchObject({ active: true, displayName: 'Pat L.' });
		const list = (await ok(ana.request('GET', admin('/members')))).items;
		expect(list.find((m: any) => m.email === 'pat@acme.example')?.displayName).toBe('Pat L.');
		expect((await scim('DELETE', `/Users/${id}`)).status).toBe(204);
		expect(await members()).toEqual(['ana@acme.example']);
		expect((await scim('GET', `/Users/${id}`)).status).toBe(404);
	});

	it('adds someone who already has a sign-in straight away, and never removes the owner', async () => {
		await signUp(env, 'bo@acme.example', 'Bo');
		const bo = await scim('PUT', '/Users/none', { userName: 'x@acme.example' });
		expect(bo.status).toBe(404);
		const made = await scim('POST', '/Users', { userName: 'bo@acme.example', displayName: 'Bo Brown' });
		expect(await members()).toEqual(['ana@acme.example', 'bo@acme.example']);
		const replaced = await scim('PUT', `/Users/${made.body.id}`, {
			userName: 'bo@acme.example',
			displayName: 'Bo B.',
			active: true,
		});
		expect(replaced.body.displayName).toBe('Bo B.');
		const owner = await scim('POST', '/Users', { userName: 'ana@acme.example' });
		const removeOwner = await scim('PATCH', `/Users/${owner.body.id}`, {
			Operations: [{ op: 'replace', path: 'active', value: false }],
		});
		expect(removeOwner.status).toBe(400);
		expect(await members()).toContain('ana@acme.example');
	});

	it('stops when the token is revoked', async () => {
		const id = (await ok(ana.request('GET', admin('/sso')))).scimTokens[0].id;
		await ok(ana.request('DELETE', admin(`/scim-tokens/${id}`)));
		expect((await scim('GET', '/Users')).status).toBe(401);
	});
});
