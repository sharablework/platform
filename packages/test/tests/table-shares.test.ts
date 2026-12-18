// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Table shares (§13.4): one workspace shares a data type with another, which reads it as a live table. The owner's
 * scope and data rules apply; restricted data goes to named people only; stopping a share stops it at once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client; // owns workspace A, with the CRM
let ben: Client; // owns workspace B
let cara: Client; // a builder in B
let wsA: string;
let wsB: string;
const adminA = (p = '') => `/api/admin/v1/w/${wsA}${p}`;
const adminB = (p = '') => `/api/admin/v1/w/${wsB}${p}`;

async function ok(p: Promise<{ status: number; body: any }>, status = [200, 201, 204]) {
	const r = await p;
	if (!status.includes(r.status)) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'ana@a.example', 'Ana A');
	wsA = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, wsA));
	ben = await signUp(env, 'ben@b.example', 'Ben B');
	wsB = (await ben.request('GET', '/api/me')).body.workspaces[0].slug;
	cara = await signUp(env, 'cara@b.example', 'Cara B');
	await ok(ben.request('POST', adminB('/members'), { email: 'cara@b.example', role: 'builder' }));
	// Personal data is masked wherever it is shared.
	const rules = await ok(ana.request('GET', adminA('/data-rules')));
	await ok(
		ana.request('PUT', adminA('/data-rules'), {
			policies: [
				...rules.policies,
				{ rule: { data: { labels: ['pii'] }, where: 'share', who: 'everyone', effect: 'maskFull' } },
			],
			audience: rules.audience,
		}),
	);
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('table shares', () => {
	let shareId: string;
	let total: number;

	it('shares a data type with another workspace, which adds it as a live table', async () => {
		total = (await ok(ana.request('GET', adminA('/records/contact?count=true')))).total;
		expect(total).toBeGreaterThan(0);
		const share = await ok(ana.request('POST', adminA('/shares'), { recordType: 'contact', workspace: wsB }));
		shareId = share.id;
		expect(share).toMatchObject({ recordType: 'contact', label: 'Contacts', canChange: false });
		expect(share.workspace.slug).toBe(wsB);
		expect((await ok(ana.request('GET', adminA('/shares')))).outgoing).toHaveLength(1);

		const incoming = (await ok(ben.request('GET', adminB('/shares')))).incoming;
		expect(incoming).toEqual([
			expect.objectContaining({ id: shareId, label: 'Contacts', forYou: true, namedOnly: false }),
		]);
		const used = await ok(ben.request('POST', adminB(`/shares/${shareId}/use`), {}));
		expect(used).toMatchObject({ table: 'contact', storage: 'live', created: true });
		const table = (await ok(ben.request('GET', adminB('/tables/contact')))).definition;
		expect(table.storage).toBe('live');
		expect(table.capabilities).toMatchObject({ create: false, update: false, delete: false, query: true });
		// Using it again is the same connection.
		const again = await ok(ben.request('POST', adminB(`/shares/${shareId}/use`), { install: false }));
		expect(again.connection).toBe(used.connection);
	});

	it('reads through the data type, with the owner workspace masking personal data', async () => {
		const r = await ok(ben.request('GET', adminB('/records/contact?count=true&limit=200')));
		expect(r.items).toHaveLength(total);
		const withEmail = r.items.find((x: any) => x.email);
		expect(withEmail.email).not.toContain('@');
		// A link crosses as the linked record's title.
		const withCompany = r.items.find((x: any) => x.company);
		expect(typeof withCompany.company).toBe('string');
		// Filters run in the owner workspace.
		const name = r.items[0].full_name;
		const one = await ok(
			ben.request(
				'GET',
				adminB(
					`/records/contact?filter=${encodeURIComponent(JSON.stringify({ field: 'full_name', op: 'eq', value: name }))}`,
				),
			),
		);
		expect(one.items.map((x: any) => x.full_name)).toEqual([name]);
		// Reads are recorded in the owner workspace as the share.
		const audit = await env.server.core.db
			.systemRead('test')
			.run((tx) =>
				tx.selectFrom('audit_log').select(['action', 'principal']).where('action', 'like', 'share.%').execute(),
			);
		expect(audit.map((a) => a.action)).toEqual(['share.create']);
	});

	it('does not change shared records unless the share allows it', async () => {
		const r = await ben.request('POST', adminB('/records/contact'), { full_name: 'Not allowed' });
		expect(r.status).toBeGreaterThanOrEqual(400);
		expect((await ok(ana.request('GET', adminA('/records/contact?count=true')))).total).toBe(total);
	});

	it('shares restricted data only with named people', async () => {
		const t = (await ok(ana.request('GET', adminA('/tables/contact')))).definition;
		t.fields = t.fields.map((f: any) =>
			f.name === 'phone' ? { ...f, classification: { level: 'restricted', labels: [], source: 'confirmed' } } : f,
		);
		await ok(ana.request('PUT', adminA('/tables/contact'), t));
		const refused = await ana.request('POST', adminA('/shares'), { recordType: 'contact', workspace: wsB });
		expect(refused.status).toBe(422);
		expect(refused.body.detail).toContain('only be shared with named people');
		const stranger = await ana.request('POST', adminA('/shares'), {
			recordType: 'contact',
			workspace: wsB,
			people: ['nobody@b.example'],
		});
		expect(stranger.status).toBe(422);
		const named = await ok(
			ana.request('POST', adminA('/shares'), { recordType: 'contact', workspace: wsB, people: ['cara@b.example'] }),
		);
		expect(named.people).toEqual(['cara@b.example']);

		const forBen = (await ok(ben.request('GET', adminB('/shares')))).incoming.find((s: any) => s.id === named.id);
		expect(forBen).toMatchObject({ namedOnly: true, forYou: false });
		expect((await ben.request('POST', adminB(`/shares/${named.id}/use`), {})).status).toBe(403);
		const used = await ok(cara.request('POST', adminB(`/shares/${named.id}/use`), {}));
		expect(used.table).toBe('contact_2');
		expect((await ok(cara.request('GET', adminB('/records/contact_2')))).items.length).toBeGreaterThan(0);
		// Ben is in the workspace but not named: the table is there, its records are not for him.
		expect((await ben.request('GET', adminB('/records/contact_2'))).status).toBe(403);
	});

	it('stops at once when the owner stops sharing', async () => {
		await ok(ana.request('DELETE', adminA(`/shares/${shareId}`)));
		const r = await ben.request('GET', adminB('/records/contact'));
		expect(r.status).toBe(503);
		expect(r.body.detail).toContain('stopped sharing');
		expect((await ok(ben.request('GET', adminB('/shares')))).incoming.map((s: any) => s.id)).not.toContain(shareId);
	});

	it("doesn't share onward a table another workspace shared", async () => {
		const r = await cara.request('POST', adminB('/shares'), { recordType: 'contact_2', workspace: wsA });
		expect(r.status).toBe(422);
		expect(r.body.detail).toContain('Only');
	});
});
