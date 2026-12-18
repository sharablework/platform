// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Record trails (§12.9): every data plane call leaves its steps, written after the response; builders read them,
 * with values shown as they would see them in the app; a refused save ends on the block that stopped it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let member: Client;
let ws: string;
let company: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const ui = { 'sharable-channel': 'ui', 'sharable-view': 'deal_form' };

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'trails-owner@example.com', 'Tia Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
	member = await signUp(env, 'trails-member@example.com', 'Mo Member');
	await ok(maker.request('POST', admin('/members'), { email: 'trails-member@example.com', role: 'member' }));
	company = (await ok(maker.request('GET', data('/company')))).items[0].id;
});

afterAll(async () => {
	await env?.stop();
});

describe('record trails', () => {
	it('follow a saved record from the surface to storage, in order', async () => {
		const deal = await ok(
			maker.request('POST', data('/deal'), { title: 'Trail deal', company, amount: 1000, discount: 10 }, ui),
		);
		const list = await ok(maker.request('GET', admin('/apps/crm/trails')));
		const t = list.items.find((x: any) => x.recordId === deal.id);
		expect(t).toMatchObject({ operation: 'create', outcome: 'ok', surface: 'surface:web', recordTitle: 'Trail deal' });
		const full = await ok(maker.request('GET', admin(`/trails/${t.id}`)));
		const kinds = full.steps.map((s: any) => `${s.kind}@${s.block}`);
		expect(kinds[0]).toBe('surface@surface:web');
		expect(kinds[1]).toBe('view@view:deal_form');
		expect(kinds).toContain('rule@recordType:deal');
		expect(kinds.at(-2)).toBe('table@table:deal');
		expect(kinds.at(-1)).toBe('storage@storage:native');
		const net = full.steps.find((s: any) => s.kind === 'formula' && s.detail.field === 'net_amount');
		expect(net.detail.value).toBe(900);
		expect(net.title).toBe('Net amount worked out');
		// The record's history links to its trail.
		const history = await ok(maker.request('GET', data(`/deal/${deal.id}/history`)));
		expect(history.items[0].trail).toBe(t.id);
	});

	it('end a refused save on the rule that stopped it, in its own words', async () => {
		const r = await maker.request('POST', data('/deal'), { title: 'Lost one', company, stage: 'Lost' }, ui);
		expect(r.status).toBe(422);
		const list = await ok(maker.request('GET', admin('/apps/crm/trails?outcome=stopped')));
		const t = list.items[0];
		// A builder's refused change says which trail it made, so the preview can offer "See why".
		expect(r.headers.get('sharable-trail')).toBe(t.id);
		expect(t).toMatchObject({
			outcome: 'refused',
			stoppedAt: 'recordType:deal',
			summary: 'Say why the deal was lost.',
		});
		const full = await ok(maker.request('GET', admin(`/trails/${t.id}`)));
		const stop = full.steps.find((s: any) => s.outcome === 'stopped');
		expect(stop).toMatchObject({ kind: 'rule', title: 'Say why the deal was lost.', block: 'recordType:deal' });
		expect(stop.detail.passed).toBe(false);
	});

	it('count what passed through each block, and what stopped there', async () => {
		const a = await ok(maker.request('GET', admin('/apps/crm/activity?window=day')));
		expect(a.blocks['recordType:deal'].passed).toBeGreaterThanOrEqual(1);
		expect(a.blocks['recordType:deal'].stopped).toBeGreaterThanOrEqual(1);
		expect(a.blocks['surface:web'].passed).toBeGreaterThanOrEqual(2);
		expect(a.blocks['storage:native'].passed).toBeGreaterThanOrEqual(1);
	});

	it('name the API, a conflict, and reads by default left out of the timeline', async () => {
		const d = await ok(maker.request('POST', data('/deal'), { title: 'Api deal', company }));
		const r = await maker.request('PATCH', data(`/deal/${d.id}`), { amount: 5 }, { 'if-match': '"99"' });
		expect(r.status).toBe(409);
		await ok(maker.request('GET', data('/deal')));
		const writes = await ok(maker.request('GET', admin(`/apps/crm/trails?record=${d.id}`)));
		expect(writes.items.map((x: any) => `${x.operation}:${x.outcome}:${x.surface}`)).toEqual([
			'update:conflict:surface:api',
			'create:ok:surface:api',
		]);
		const reads = await ok(maker.request('GET', admin('/apps/crm/trails?reads=true&surface=surface:api')));
		expect(reads.items.some((x: any) => x.operation === 'list' && x.recordCount > 0)).toBe(true);
	});

	it("are part of a person's data: copied, held, and erased with it", async () => {
		const c = await ok(
			maker.request('POST', data('/contact'), { full_name: 'Tess Trail', email: 'tess@trail.example', company }),
		);
		await ok(maker.request('PATCH', data(`/contact/${c.id}`), { phone: '555 0199' }));
		const db = env.server.core.db;
		const trailsFor = () =>
			db
				.systemRead('test')
				.run((tx) => tx.selectFrom('record_trails').select('id').where('record_id', '=', c.id).execute());
		const heldFor = () =>
			db
				.systemRead('test')
				.run((tx) => tx.selectFrom('record_trails_held').select('id').where('record_id', '=', c.id).execute());
		await env.server.core.trails.flush();
		expect((await trailsFor()).length).toBe(2);
		// A copy for the person has their record's trails.
		const copy = await ok(maker.request('POST', admin('/privacy/access'), { subject: 'tess@trail.example' }));
		const res = await env.server.app.request(admin(`/privacy/requests/${copy.id}/file`), {
			headers: { authorization: `Bearer ${maker.token}` },
		});
		const doc = JSON.parse(await res.text());
		expect(doc.records[0].trails.map((t: any) => t.operation)).toEqual(['update', 'create']);
		// A legal hold keeps them past the 7 days; releasing it lets them go.
		const hold = await ok(
			maker.request('POST', admin('/privacy/holds'), { subject: 'tess@trail.example', reason: 'Case 7' }),
		);
		expect((await heldFor()).length).toBe(2);
		await ok(maker.request('DELETE', admin(`/privacy/holds/${hold.id}`)), [204]);
		expect((await heldFor()).length).toBe(0);
		// Deleting the person's data deletes the trails too.
		await ok(maker.request('POST', admin('/privacy/delete'), { subject: 'tess@trail.example' }));
		expect((await trailsFor()).length).toBe(0);
	});

	it('are for builders only', async () => {
		expect((await member.request('GET', admin('/apps/crm/trails'))).status).toBe(403);
		const r = await member.request('POST', data('/deal'), { title: 'Member deal', company }, ui);
		expect(r.headers.get('sharable-trail')).toBeNull();
	});

	it('are written after the response and never slow a save by more than a little', async () => {
		const store = env.server.core.trails;
		const before = store.written;
		const t0 = performance.now();
		for (let i = 0; i < 20; i++) await ok(maker.request('POST', data('/company'), { name: `Speed ${i}` }));
		const traced = (performance.now() - t0) / 20;
		await store.flush();
		expect(store.written - before).toBeGreaterThanOrEqual(20);
		expect(store.dropped).toBe(0);
		// The daily job makes the next days' partitions, drops old days, and keeps today's trails.
		await store.prune();
		const parts = await env.server.core.db.systemRead('test').run((tx) =>
			tx
				.selectFrom('record_trails')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.executeTakeFirstOrThrow(),
		);
		expect(Number(parts.n)).toBeGreaterThan(0);
		expect((await ok(maker.request('GET', admin('/apps/crm/trails')))).items.length).toBeGreaterThan(0);
		// The budget is 1 ms at p95 (§12.9); a request round trip here is much more, so this guards gross regressions.
		expect(traced).toBeLessThan(250);
	});
});
