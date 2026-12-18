/**
 * The Phase 1 exit test (§16): a native app with three tables, references, validations and formulas works over
 * REST through one schema, and the same rules hold for every caller. Runs against real Postgres with RLS.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const base = () => `/api/w/${ws}/apps/crm/v1`;
const admin = () => `/api/admin/v1/w/${ws}`;

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'maker@example.com', 'Maya Maker');
	const me = await maker.request('GET', '/api/me');
	ws = me.body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
	await seedCrm(env.server.core, p);
});

afterAll(async () => {
	await env?.stop();
});

describe('workspaces and sign-in', () => {
	it('gives every new user a personal workspace where they are the owner', async () => {
		const me = await maker.request('GET', '/api/me');
		expect(me.status).toBe(200);
		expect(me.body.workspaces).toHaveLength(1);
		expect(me.body.workspaces[0].role).toBe('owner');
	});

	it('rejects requests without a session as problem+json', async () => {
		const r = await env.server.app.request(`${base()}/deal`);
		expect(r.status).toBe(401);
		expect(r.headers.get('content-type')).toContain('application/problem+json');
	});

	it('hides other workspaces entirely', async () => {
		const stranger = await signUp(env, 'stranger@example.com');
		const r = await stranger.request('GET', `${base()}/deal`);
		expect(r.status).toBe(404);
		const own = await stranger.request('GET', '/api/me');
		const theirs = own.body.workspaces[0].slug;
		expect((await stranger.request('GET', `/api/w/${theirs}/apps`)).body.items).toEqual([]);
	});
});

describe('Data API', () => {
	it('lists records with references, materialised and volatile formulas', async () => {
		const r = await maker.request('GET', `${base()}/deal?sort=-amount&limit=2`);
		expect(r.status).toBe(200);
		expect(r.body.items).toHaveLength(2);
		expect(r.body.nextCursor).toBeTruthy();
		const top = r.body.items[0];
		expect(top.title).toBe('Warehouse automation');
		expect(top.net_amount).toBe(108000);
		expect(top.days_to_close).toBe(21);
		expect(top.company).toEqual({ id: expect.any(String), display: 'Acme Robotics' });
		expect(top.owner.display).toBe('Maya Maker');
		const next = await maker.request('GET', `${base()}/deal?sort=-amount&limit=2&cursor=${r.body.nextCursor}`);
		expect(next.body.items.map((d: { id: string }) => d.id)).not.toContain(top.id);
	});

	it('filters, including on stored formulas, and searches', async () => {
		const f = encodeURIComponent(JSON.stringify({ field: 'net_amount', op: 'gt', value: 50000 }));
		const r = await maker.request('GET', `${base()}/deal?filter=${f}`);
		expect(r.body.items.map((d: { title: string }) => d.title).sort()).toEqual([
			'Patient portal',
			'Warehouse automation',
		]);
		const s = await maker.request('GET', `${base()}/company?q=blue`);
		expect(s.body.items.map((c: { name: string }) => c.name)).toEqual(['Bluebird Health']);
	});

	it('refuses to filter on a formula that changes over time', async () => {
		const f = encodeURIComponent(JSON.stringify({ field: 'days_to_close', op: 'gt', value: 1 }));
		const r = await maker.request('GET', `${base()}/deal?filter=${f}`);
		expect(r.status).toBe(422);
	});

	it('applies a record type scope to reads and writes', async () => {
		const open = await maker.request('GET', `${base()}/open_deal`);
		expect(open.body.items.map((d: { stage: string }) => d.stage).sort()).toEqual(['Lead', 'Proposal', 'Qualified']);
		const id = open.body.items[0].id;
		const out = await maker.request('PATCH', `${base()}/open_deal/${id}`, { stage: 'Won' });
		expect(out.status).toBe(422);
		expect(out.body.errors[0].code).toBe('out_of_scope');
		const create = await maker.request('POST', `${base()}/open_deal`, { title: 'x' });
		expect(create.status).toBe(403);
	});

	it('validates input against the schema and reports every problem in plain words', async () => {
		const r = await maker.request('POST', `${base()}/deal`, { title: 'X', amount: 'lots', bogus: 1 });
		expect(r.status).toBe(422);
		const byPath = Object.fromEntries(r.body.errors.map((e: { path: string; message: string }) => [e.path, e.message]));
		expect(byPath.amount).toBe("'Amount' must be a number.");
		expect(byPath.company).toBe("'Company' is required.");
		expect(byPath.bogus).toBe("Unknown field 'bogus'.");
	});

	it('runs validation rules and checks references', async () => {
		const companies = await maker.request('GET', `${base()}/company`);
		const company = companies.body.items[0].id;
		const lost = await maker.request('POST', `${base()}/deal`, { title: 'Y', company, stage: 'Lost' });
		expect(lost.status).toBe(422);
		expect(lost.body.errors).toEqual([
			expect.objectContaining({ path: 'loss_reason', code: 'rule', message: 'Say why the deal was lost.' }),
		]);
		const ghost = await maker.request('POST', `${base()}/deal`, { title: 'Y', company: 'rec_nothere' });
		expect(ghost.status).toBe(422);
		expect(ghost.body.errors[0].code).toBe('invalid_reference');
	});

	it('creates with defaults, updates with optimistic concurrency, deletes, restores and keeps history', async () => {
		const companies = await maker.request('GET', `${base()}/company`);
		const company = companies.body.items[0].id;
		const created = await maker.request('POST', `${base()}/deal`, {
			title: 'Fresh',
			company,
			amount: 1000,
			discount: 50,
			stage: 'Qualified',
		});
		expect(created.status).toBe(201);
		expect(created.body.net_amount).toBe(500);
		expect(created.body.owner.display).toBe('Maya Maker'); // currentUser default
		const id = created.body.id;

		const stale = await maker.request('PATCH', `${base()}/deal/${id}`, { amount: 1 }, { 'if-match': '"9"' });
		expect(stale.status).toBe(409);
		const updated = await maker.request('PATCH', `${base()}/deal/${id}`, { amount: 3000 }, { 'if-match': '"1"' });
		expect(updated.status).toBe(200);
		expect(updated.body.version).toBe(2);
		expect(updated.body.net_amount).toBe(1500);

		expect((await maker.request('DELETE', `${base()}/deal/${id}`)).status).toBe(204);
		expect((await maker.request('GET', `${base()}/deal/${id}`)).status).toBe(404);
		expect((await maker.request('POST', `${base()}/deal/${id}/restore`)).status).toBe(200);

		const history = await maker.request('GET', `${base()}/deal/${id}/history`);
		expect(history.body.items.map((h: { operation: string }) => h.operation)).toEqual([
			'restore',
			'delete',
			'update',
			'create',
		]);
		expect(history.body.items[2].changed.sort()).toEqual(['amount', 'net_amount']);
	});

	it('accepts select labels and returns stored values', async () => {
		const companies = await maker.request('GET', `${base()}/company`);
		const r = await maker.request('POST', `${base()}/company`, { name: 'Delta Retail', industry: 'Retail' });
		expect(r.status).toBe(201);
		expect(r.body.industry).toBe('Retail');
		expect(companies.status).toBe(200);
	});

	it('publishes an OpenAPI document generated from the same schema', async () => {
		const r = await maker.request('GET', `${base()}/openapi.json`);
		expect(r.status).toBe(200);
		expect(r.body.openapi).toBe('3.1.0');
		// The configured public origin, never the (internal) request URL.
		expect(r.body.servers[0].url).toMatch(/^http:\/\/localhost:4000\/api\/w\/[^/]+\/apps\/[^/]+\/v1$/);
		expect(r.body.components.schemas.DealCreate.required).toEqual(['title', 'company']);
		expect(r.body.paths['/open_deal'].post).toBeUndefined();
		expect(r.body.components.schemas.DealCreate.properties.net_amount).toBeUndefined();
	});

	it('serves the runtime model the UI renders', async () => {
		const r = await maker.request('GET', `${base()}/_runtime`);
		expect(r.status).toBe(200);
		expect(Object.keys(r.body.recordTypes).sort()).toEqual(['company', 'contact', 'deal', 'open_deal']);
		expect(r.body.views.deal_list.columns.length).toBeGreaterThan(0);
		expect(r.body.app.navigation[0]).toEqual({ kind: 'view', view: 'open_deal_list', label: 'Pipeline' });
	});
});

describe('Admin API', () => {
	it('lists and reads definitions in authored form (field names, not ids)', async () => {
		const tables = await maker.request('GET', `${admin()}/tables`);
		expect(tables.body.items.map((t: { name: string }) => t.name)).toEqual(['company', 'contact', 'deal']);
		const rt = await maker.request('GET', `${admin()}/record-types/deal`);
		expect(rt.body.definition.fields.map((f: { field: string }) => f.field)).toContain('net_amount');
		expect(rt.headers.get('etag')).toBe(`"${rt.body.revision}"`);
	});

	it('clears a setting sent as null, and leaves the others alone (design mode saves only what changes)', async () => {
		const filter = { field: 'stage', op: 'eq', value: 'won' };
		const set = await maker.request('PUT', `${admin()}/views/deal_list`, { filter });
		expect(set.body.definition).toMatchObject({ filter, kind: 'list' });
		const cleared = await maker.request('PUT', `${admin()}/views/deal_list`, { filter: null });
		expect(cleared.status).toBe(200);
		expect(cleared.body.definition.filter).toBeUndefined();
		expect(cleared.body.definition.columns.length).toBeGreaterThan(0);
	});

	it('adds a field, renames it with formulas rewritten, and keeps stored values', async () => {
		const t = await maker.request('GET', `${admin()}/tables/deal`);
		const fields = t.body.definition.fields;
		const withProb = [...fields, { label: 'Probability', type: 'percent' }];
		const put = await maker.request(
			'PUT',
			`${admin()}/tables/deal`,
			{ fields: withProb },
			{ 'if-match': `"${t.body.revision}"` },
		);
		expect(put.status).toBe(200);
		const renamed = put.body.definition.fields.map((f: { name: string }) =>
			f.name === 'discount' ? { ...f, name: 'rebate', label: 'Rebate' } : f,
		);
		const put2 = await maker.request('PUT', `${admin()}/tables/deal`, { fields: renamed });
		expect(put2.status).toBe(200);
		const net = put2.body.definition.fields.find((f: { name: string }) => f.name === 'net_amount');
		expect(net.formula).toBe('amount * (1.0 - (rebate == null ? 0.0 : rebate) / 100.0)');
		const deals = await maker.request('GET', `${base()}/deal?sort=-amount&limit=1`);
		expect(deals.body.items[0].rebate).toBe(10);
	});

	it('rejects a stale definition write', async () => {
		const r = await maker.request(
			'PUT',
			`${admin()}/tables/company`,
			{ label: 'Organisation' },
			{ 'if-match': '"999"' },
		);
		expect(r.status).toBe(409);
	});

	it('refuses to remove a table that is still used', async () => {
		const r = await maker.request('DELETE', `${admin()}/tables/company`);
		expect(r.status).toBe(422);
		expect(r.body.errors.length).toBeGreaterThan(0);
	});

	it('creates a table from short-hand fields and scaffolds its record type and views', async () => {
		const r = await maker.request('PUT', `${admin()}/tables/task`, {
			label: 'Task',
			pluralLabel: 'Tasks',
			fields: [
				{ label: 'Title', type: 'text', required: true },
				{ label: 'Done', type: 'boolean' },
				{ label: 'Deal', type: 'reference', reference: { targets: ['deal'], cardinality: 'one' } },
			],
		});
		expect(r.status).toBe(201);
		expect(r.body.alsoCreated.map((x: { name: string }) => x.name)).toEqual([
			'task',
			'task_form',
			'task_detail',
			'task_list',
		]);
		const rec = await maker.request('POST', `${admin()}/records/task`, { title: 'Call Ada' });
		expect(rec.status).toBe(201);
		expect(rec.body.done).toBe(null);
	});

	it('keeps the change log of a definition with plain-language summaries', async () => {
		const r = await maker.request('GET', `${admin()}/tables/deal/history`);
		expect(r.body.items.length).toBeGreaterThanOrEqual(3);
		expect(typeof r.body.items[0].summary).toBe('string');
	});
});

describe('members and app roles', () => {
	it('limits a member to their role: hidden fields, row filters and operations', async () => {
		const sam = await signUp(env, 'sam@example.com', 'Sam Seller');
		const added = await maker.request('POST', `${admin()}/members`, { email: 'sam@example.com', role: 'member' });
		expect(added.status).toBe(201);
		const app = await maker.request('GET', `${admin()}/apps/crm`);
		const roles = [
			{
				name: 'seller',
				label: 'Seller',
				default: true,
				permissions: [
					{
						recordType: 'deal',
						operations: { create: true, read: true, update: true, delete: false },
						rowFilter: { field: 'owner', op: 'eq', value: { context: 'currentUser' } },
						hiddenFields: ['rebate'],
					},
					{ recordType: 'company', operations: { create: false, read: true, update: false, delete: false } },
				],
			},
		];
		const put = await maker.request('PUT', `${admin()}/apps/crm`, { roles }, { 'if-match': `"${app.body.revision}"` });
		expect(put.status).toBe(200);

		const mine = await sam.request('GET', `${base()}/deal`);
		expect(mine.status).toBe(200);
		expect(mine.body.items).toEqual([]); // Sam owns no deals yet
		const companies = await sam.request('GET', `${base()}/company`);
		const company = companies.body.items[0].id;
		const created = await sam.request('POST', `${base()}/deal`, { title: "Sam's deal", company, amount: 10 });
		expect(created.status).toBe(201);
		expect(created.body.owner.display).toBe('Sam Seller');
		expect('rebate' in created.body).toBe(false);
		const hidden = await sam.request('PATCH', `${base()}/deal/${created.body.id}`, { rebate: 5 });
		expect(hidden.status).toBe(422);
		expect((await sam.request('DELETE', `${base()}/deal/${created.body.id}`)).status).toBe(403);
		expect((await sam.request('POST', `${base()}/company`, { name: 'Nope' })).status).toBe(403);
		const after = await sam.request('GET', `${base()}/deal`);
		expect(after.body.items.map((d: { title: string }) => d.title)).toEqual(["Sam's deal"]);
		// Handing the deal to someone else would take it out of Sam's rows.
		const members = await maker.request('GET', `${admin()}/members`);
		const maya = members.body.items.find((m: { displayName: string }) => m.displayName === 'Maya Maker').id;
		const away = await sam.request('PATCH', `${base()}/deal/${created.body.id}`, { owner: maya });
		expect(away.status).toBe(422);
		// Members are not builders.
		expect((await sam.request('GET', `${admin()}/tables`)).status).toBe(200);
		expect((await sam.request('PUT', `${admin()}/tables/deal`, { label: 'x' })).status).toBe(403);
	});
});
