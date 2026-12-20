import type { ConnectorDef } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { runContractSuite } from './contract-suite.ts';
import { restConnector } from './rest.ts';
import type { CallContext } from './types.ts';

/** A small REST API in memory: cursor pages, `updated_since`, and writes. */
function fakeApi() {
	const contacts = [
		{
			id: 'c1',
			name: 'Ada Park',
			email: 'ada@acme.example',
			plan: 'pro',
			seats: '12',
			updated_at: '2026-12-01T10:00:00Z',
			address: { city: 'Leeds' },
		},
		{
			id: 'c2',
			name: 'Ben Ortiz',
			email: 'ben@bluebird.example',
			plan: 'free',
			seats: '1',
			updated_at: '2026-12-01T10:00:00Z',
			address: { city: 'York' },
		},
		{
			id: 'c3',
			name: 'Chen Li',
			email: 'chen@cedar.example',
			plan: 'pro',
			seats: '40',
			updated_at: '2026-12-01T10:00:00Z',
			address: { city: 'Leeds' },
		},
		{
			id: 'c4',
			name: 'Dee Ng',
			email: 'dee@dune.example',
			plan: 'team',
			seats: '5',
			updated_at: '2026-12-01T10:00:00Z',
			address: { city: 'Hull' },
		},
	];
	let next = 10;
	const calls: string[] = [];
	const json = (b: unknown, status = 200) =>
		new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
		if (new Headers(init?.headers).get('x-api-key') !== 'secret-key') return json({ message: 'Bad key' }, 401);
		const m = /^\/v1\/contacts(?:\/([^/]+))?$/.exec(url.pathname);
		if (!m) return json({ message: 'Not found' }, 404);
		const method = (init?.method ?? 'GET').toUpperCase();
		if (method === 'GET' && !m[1]) {
			const since = url.searchParams.get('updated_since');
			const rows = contacts.filter((c) => !since || c.updated_at > since);
			const start = Number(url.searchParams.get('cursor') ?? 0);
			const limit = Number(url.searchParams.get('limit') ?? 100);
			const page = rows.slice(start, start + limit);
			return json({ data: page, meta: { next: start + limit < rows.length ? String(start + limit) : null } });
		}
		const row = contacts.find((c) => c.id === m[1]);
		if (method === 'GET') return row ? json({ contact: row }) : json({ message: 'No such contact' }, 404);
		if (method === 'POST') {
			const body = JSON.parse(String(init?.body)).contact;
			if (!body.name) return json({ error: { message: 'Name is required' } }, 422);
			const made = { id: `c${next++}`, updated_at: new Date().toISOString(), ...body };
			contacts.push(made);
			return json({ contact: made }, 201);
		}
		if (method === 'PATCH') {
			if (!row) return json({ message: 'No such contact' }, 404);
			Object.assign(row, JSON.parse(String(init?.body)).contact, { updated_at: new Date().toISOString() });
			return json({ contact: row });
		}
		if (method === 'DELETE') {
			contacts.splice(contacts.indexOf(row as (typeof contacts)[number]), 1);
			return new Response(null, { status: 204 });
		}
		return json({}, 405);
	}) as typeof fetch;
	return { contacts, calls, fetch: fetchImpl };
}

const def: ConnectorDef = {
	id: 'cnr_test',
	name: 'acme_crm',
	label: 'Acme CRM',
	kind: 'rest',
	baseUrl: 'https://api.acme.example',
	auth: { kind: 'apiKey', in: 'header', name: 'X-Api-Key' },
	objects: [
		{
			name: 'contact',
			label: 'Contact',
			idField: 'id',
			titleField: 'name',
			fields: [
				{ name: 'id', label: 'Id', type: 'text', readOnly: true },
				{ name: 'name', label: 'Name', type: 'text', required: true },
				{ name: 'email', label: 'Email', type: 'email' },
				{ name: 'plan', label: 'Plan', type: 'select', options: ['free', 'pro', 'team'] },
				{ name: 'seats', label: 'Seats', type: 'number' },
				{ name: 'city', label: 'City', type: 'text', path: 'address.city' },
				{ name: 'updated_at', label: 'Updated', type: 'datetime', readOnly: true },
			],
			list: { path: '/v1/contacts', itemsPath: 'data' },
			get: { path: '/v1/contacts/{id}', itemsPath: 'contact' },
			create: { path: '/v1/contacts', itemsPath: 'contact', method: 'POST', bodyPath: 'contact' },
			update: { path: '/v1/contacts/{id}', itemsPath: 'contact', method: 'PATCH', bodyPath: 'contact' },
			delete: { path: '/v1/contacts/{id}' },
			pagination: { style: 'cursor', param: 'cursor', nextPath: 'meta.next', limitParam: 'limit' },
			updatedSince: { param: 'updated_since' },
		},
	],
};

const api = fakeApi();
const conn = restConnector(def);
const ctx = (): CallContext => ({ credential: { apiKey: 'secret-key' }, fetch: api.fetch });

runContractSuite({ connector: conn, context: ctx, object: 'contact', filterField: { name: 'plan', value: 'pro' } });

describe('the rest connector kind', () => {
	it('maps fields, nested paths and types from the definition', async () => {
		const [o] = (await conn.catalog(ctx(), { object: 'contact' })).objects;
		const by = Object.fromEntries((o.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(by.id).toMatchObject({ name: 'acme_crm_id', role: 'key', createable: false });
		expect(by.name).toMatchObject({ role: 'title', required: true });
		expect(by.plan.options?.map((x) => x.value)).toEqual(['free', 'pro', 'team']);
		const page = await conn.records.query?.(ctx(), {
			object: 'contact',
			fields: ['name', 'seats', 'city'],
			pageSize: 10,
			sort: [{ field: 'seats', direction: 'desc' }],
		});
		expect(page?.items[0]).toEqual({ id: 'c3', values: { name: 'Chen Li', seats: 40, city: 'Leeds' } });
	});

	it('writes through its endpoints, with the body where the definition says', async () => {
		const [made] =
			(await conn.records.create?.(ctx(), {
				object: 'contact',
				records: [{ clientId: 'n', values: { name: 'Eve Ruiz', plan: 'team', city: 'Bath', updated_at: 'ignored' } }],
			})) ?? [];
		expect(made).toMatchObject({ ok: true, id: 'c10' });
		expect(api.contacts.find((c) => c.id === 'c10')).toMatchObject({ name: 'Eve Ruiz', address: { city: 'Bath' } });
		await conn.records.update?.(ctx(), { object: 'contact', records: [{ id: 'c10', values: { seats: 3 } }] });
		expect(api.contacts.find((c) => c.id === 'c10')).toMatchObject({ seats: 3 });
		await expect(
			conn.records.create?.(ctx(), { object: 'contact', records: [{ clientId: 'x', values: { email: 'x@y.z' } }] }),
		).rejects.toThrow(/Name is required/);
		await conn.records.delete?.(ctx(), { object: 'contact', ids: ['c10'] });
		expect(api.contacts.some((c) => c.id === 'c10')).toBe(false);
	});

	it('syncs only what changed since the last read', async () => {
		const changes = conn.records.changes as NonNullable<typeof conn.records.changes>;
		let page = await changes(ctx(), { object: 'contact', fields: ['name'], pageSize: 100 });
		expect(page.items).toHaveLength(4);
		api.contacts[1].updated_at = new Date(Date.now() + 1000).toISOString();
		page = await changes(ctx(), { object: 'contact', fields: ['name'], pageSize: 100, cursor: page.cursor });
		expect(page.items.map((r) => r.id)).toEqual(['c2']);
		expect(api.calls.at(-1)).toMatch(/updated_since=/);
	});

	it('never calls outside its own address', async () => {
		const links = restConnector({
			...def,
			objects: [{ ...def.objects[0], pagination: { style: 'link' } }],
		});
		const evil = (async () =>
			new Response(JSON.stringify({ data: [{ id: 'x' }] }), {
				headers: { link: '<https://evil.example/steal>; rel="next"', 'content-type': 'application/json' },
			})) as unknown as typeof fetch;
		await expect(
			links.records.query?.(
				{ credential: { apiKey: 'secret-key' }, fetch: evil },
				{ object: 'contact', fields: ['name'], pageSize: 5 },
			),
		).rejects.toThrow(/outside its own address/);
	});

	it('de-collides reserved field names, duplicate labels and empty choice fields in its catalog', async () => {
		const messy = restConnector({
			...def,
			objects: [
				{
					...def.objects[0],
					fields: [
						{ name: 'id', label: 'Id', type: 'text', readOnly: true },
						{ name: 'name', label: 'Name', type: 'text', required: true },
						{ name: 'created_by', label: 'Created By', type: 'text', readOnly: true },
						{ name: 'version', label: 'Version', type: 'number' },
						{ name: 'note_a', label: 'Note', type: 'text' },
						{ name: 'note_b', label: 'Note', type: 'text' },
						{ name: 'empty_stage', label: 'Stage', type: 'select' },
					],
				},
			],
		});
		const [o] = (await messy.catalog(ctx(), { object: 'contact' })).objects;
		const byNative = Object.fromEntries((o.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(byNative.created_by.name).toBe('created_by_field');
		expect(byNative.version.name).toBe('version_field');
		expect(byNative.note_a.name).toBe('note');
		expect(byNative.note_b.name).toBe('note_2');
		expect(byNative.empty_stage.constraints?.allowCustom).toBe(true);
	});

	it('turns non-JSON, error_description and network failures during OAuth token exchange into ConnectorError', async () => {
		const oauthConn = restConnector(
			{
				...def,
				auth: {
					kind: 'oauth2',
					authorizeUrl: 'https://auth.acme.example/authorize',
					tokenUrl: 'https://auth.acme.example/token',
					clientId: 'cid',
					clientSecret: 'ACME_SECRET',
					scopes: ['read'],
				},
			},
			{ clientSecret: 'shh' },
		);
		const htmlFetch = (async () =>
			new Response('<html>Not Found</html>', {
				status: 404,
				headers: { 'content-type': 'text/html' },
			})) as unknown as typeof fetch;
		await expect(
			oauthConn.auth?.exchange({ code: 'abc', redirectUri: 'https://app.example/cb' }, htmlFetch),
		).rejects.toMatchObject({ problem: 'vendor_error', message: expect.stringMatching(/HTTP 404/) });

		const oauthErrFetch = (async () =>
			new Response(JSON.stringify({ error: 'invalid_client', error_description: 'Client authentication failed.' }), {
				status: 401,
				headers: { 'content-type': 'application/json' },
			})) as unknown as typeof fetch;
		await expect(
			oauthConn.auth?.exchange({ code: 'abc', redirectUri: 'https://app.example/cb' }, oauthErrFetch),
		).rejects.toMatchObject({ problem: 'bad_request', message: 'Client authentication failed.' });

		const netErrFetch = (async () => {
			throw new TypeError('fetch failed');
		}) as unknown as typeof fetch;
		await expect(
			oauthConn.auth?.exchange({ code: 'abc', redirectUri: 'https://app.example/cb' }, netErrFetch),
		).rejects.toMatchObject({ problem: 'vendor_error', message: 'fetch failed' });
	});
});
