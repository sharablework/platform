// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Data subject requests (§12.7): admins find a person's records by their personal-data fields, give them a copy,
 * anonymise or delete them (history included), with legal holds and an audit trail that never holds the details.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let member: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'dpo@example.com', 'Dana Protect');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
	const t = (await ok(ana.request('GET', admin('/tables/contact')))).definition;
	t.fields = t.fields.map((f: any) =>
		['full_name', 'email', 'phone'].includes(f.name)
			? { ...f, classification: { level: 'confidential', labels: ['pii'], source: 'confirmed' } }
			: f,
	);
	await ok(ana.request('PUT', admin('/tables/contact'), t));
	member = await signUp(env, 'staff@example.com', 'Sam Staff');
	await ok(ana.request('POST', admin('/members'), { email: 'staff@example.com', role: 'builder' }));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('data subject requests', () => {
	it('finds a person by exact personal data, in any case', async () => {
		const r = await ok(ana.request('POST', admin('/privacy/search'), { subject: '  ADA@acme.example ' }));
		expect(r.found).toHaveLength(1);
		expect(r.found[0]).toMatchObject({ table: 'contact', environment: 'production', storage: 'native' });
		expect(r.found[0].records).toEqual([
			expect.objectContaining({ title: 'Ada Park', matched: ['Email'], archived: false }),
		]);
		// Exact only: part of an address finds nothing.
		expect((await ok(ana.request('POST', admin('/privacy/search'), { subject: 'acme.example' }))).found).toEqual([]);
		// Phone numbers by their digits.
		const byPhone = await ok(ana.request('POST', admin('/privacy/search'), { subject: '(1) 555-0100' }));
		expect(byPhone.found[0].records[0].title).toBe('Chen Li');
	});

	it('is for workspace admins only', async () => {
		expect((await member.request('POST', admin('/privacy/search'), { subject: 'ada@acme.example' })).status).toBe(403);
	});

	it('makes a copy of what is held, with history', async () => {
		const r = await ok(ana.request('POST', admin('/privacy/access'), { subject: 'ada@acme.example' }));
		expect(r).toMatchObject({ kind: 'access', subject: 'a•••@acme.example', counts: { records: 1 }, file: true });
		const res = await env.server.app.request(admin(`/privacy/requests/${r.id}/file`), {
			headers: { authorization: `Bearer ${ana.token}` },
		});
		const doc = JSON.parse(await res.text());
		expect(doc.records[0].values).toMatchObject({ full_name: 'Ada Park', email: 'ada@acme.example' });
		expect(doc.records[0].history.length).toBeGreaterThan(0);
	});

	it('keeps records under a legal hold, then anonymises them, history included', async () => {
		const hold = await ok(
			ana.request('POST', admin('/privacy/holds'), { subject: 'Ada@Acme.example', reason: 'Case 42' }),
		);
		const refused = await ana.request('POST', admin('/privacy/anonymise'), { subject: 'ada@acme.example' });
		expect(refused.status).toBe(409);
		expect(refused.body.detail).toContain('Case 42');
		await ok(ana.request('DELETE', admin(`/privacy/holds/${hold.id}`)));
		const id = (await ok(ana.request('POST', admin('/privacy/search'), { subject: 'ada@acme.example' }))).found[0]
			.records[0].id;
		const r = await ok(ana.request('POST', admin('/privacy/anonymise'), { subject: 'ada@acme.example' }));
		expect(r.counts).toMatchObject({ records: 1 });
		const rec = await ok(ana.request('GET', admin(`/records/contact/${id}`)));
		expect(rec.email).toBeNull();
		expect(rec.full_name).toBeNull();
		expect(rec.company).toBeTruthy();
		const history = await ok(ana.request('GET', admin(`/records/contact/${id}/history`)));
		expect(JSON.stringify(history)).not.toContain('ada@acme.example');
		expect(JSON.stringify(history)).not.toContain('Ada Park');
		expect((await ok(ana.request('POST', admin('/privacy/search'), { subject: 'ada@acme.example' }))).found).toEqual(
			[],
		);
	});

	it('deletes a person’s records and their history', async () => {
		const made = await ok(ana.request('POST', data('/contact'), { full_name: 'Zed Zero', email: 'zed@example.com' }));
		await ok(ana.request('PATCH', data(`/contact/${made.id}`), { phone: '+44 20 7946 0000' }));
		const r = await ok(ana.request('POST', admin('/privacy/delete'), { subject: 'zed@example.com' }));
		expect(r.counts).toMatchObject({ records: 1 });
		expect((await ana.request('GET', admin(`/records/contact/${made.id}`))).status).toBe(404);
		const left = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('record_history').select('id').where('record_id', '=', made.id).execute());
		expect(left).toEqual([]);
	});

	it('logs every request without the person’s details', async () => {
		const requests = (await ok(ana.request('GET', admin('/privacy/requests')))).items;
		expect(requests.map((x: any) => x.kind)).toEqual(['delete', 'anonymise', 'access']);
		const audit = await env.server.core.db
			.systemRead('test')
			.run((tx) =>
				tx
					.selectFrom('audit_log')
					.select(['action', 'target_id', 'detail'])
					.where('action', 'like', 'privacy.%')
					.execute(),
			);
		expect(audit.map((a) => a.action).sort()).toEqual([
			'privacy.access',
			'privacy.anonymise',
			'privacy.delete',
			'privacy.hold',
			'privacy.release',
		]);
		const stored = JSON.stringify(
			await env.server.core.db.systemRead('test').run((tx) => tx.selectFrom('privacy_requests').selectAll().execute()),
		);
		expect(stored).not.toContain('ada@acme.example');
		expect(JSON.stringify(audit)).not.toContain('ada@acme.example');
	});
});
