// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Governance (§12): sensitive data is detected, the default data rules shape what each person and channel gets,
 * the audience narrows by what an app shows (never blocking a publish), classification changes apply live, and
 * every version explains itself ("How this app works", TRANSPARENCY.md).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let reader: Client;
let guest: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

async function classify(table: string, field: string, classification: Record<string, unknown>) {
	const t = (await ok(maker.request('GET', admin(`/tables/${table}`)))).definition;
	t.fields = t.fields.map((f: any) => (f.name === field ? { ...f, classification } : f));
	await ok(maker.request('PUT', admin(`/tables/${table}`), t));
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	reader = await signUp(env, 'reader@example.com', 'Rey Reader');
	await ok(maker.request('POST', admin('/members'), { email: 'reader@example.com', role: 'member' }));
	guest = await signUp(env, 'guest@example.com', 'Gus Guest');
	await ok(maker.request('POST', admin('/members'), { email: 'guest@example.com', role: 'guest' }));
});

afterAll(async () => {
	await env?.stop();
});

describe('governance', () => {
	it('suggests sensitive data from column names and types', async () => {
		const contact = (await ok(maker.request('GET', admin('/tables/contact')))).definition;
		const email = contact.fields.find((f: any) => f.name === 'email');
		expect(email.classification).toEqual({ level: 'confidential', labels: ['pii'], source: 'suggested' });
		const added = await ok(
			maker.request('PUT', admin('/tables/contact'), {
				...contact,
				fields: [...contact.fields, { label: 'Passport number', type: 'text' }, { label: 'API key', type: 'text' }],
			}),
		);
		expect(added).toBeTruthy();
		const after = (await ok(maker.request('GET', admin('/tables/contact')))).definition;
		const by = (n: string) => after.fields.find((f: any) => f.name === n).classification;
		expect(by('passport_number')).toMatchObject({ level: 'restricted', labels: ['pii'] });
		expect(by('api_key')).toMatchObject({ level: 'restricted', labels: ['credential'] });
		// Put the table back as it was.
		await ok(maker.request('PUT', admin('/tables/contact'), contact));
	});

	it('publishes at the requested audience when the data allows it, and explains itself', async () => {
		const pub = await ok(maker.request('POST', admin('/apps/crm/publish')));
		expect(pub.audiences.ui).toMatchObject({ requested: 'workspace', effective: 'workspace', reasons: [] });
		const report = await ok(maker.request('GET', admin('/apps/crm/explain')));
		expect(report.version.number).toBe(1);
		expect(report.version.publishedBy).toBe('Olu Owner');
		const contacts = report.data.find((d: any) => d.recordType === 'contact');
		expect(contacts.source).toBe('Stored in Sharable');
		expect(contacts.fields.find((f: any) => f.name === 'email')).toMatchObject({
			sensitive: 'Personal',
			suggested: true,
		});
		expect(report.audiences[0]).toMatchObject({ surface: 'ui', effective: 'everyone in the workspace' });
		expect(report.access.rules).toEqual(
			expect.arrayContaining([{ field: 'Email', recordType: 'Contacts', effect: 'Partly hidden from guests' }]),
		);
		const md = await maker.request('GET', admin('/apps/crm/explain?format=markdown'));
		expect(md.status).toBe(200);
		expect(md.body).toContain('# How CRM works');
		expect(md.body).toContain('- Email: Personal (suggested)');
		const pkg = await ok(maker.request('GET', admin('/apps/crm/package?version=1')));
		expect(pkg.files['TRANSPARENCY.md']).toContain('## Who can open it');
	});

	it('records reads of financial data in the audit log', async () => {
		await classify('deal', 'amount', { level: 'internal', labels: ['financial'], source: 'confirmed' });
		await ok(reader.request('GET', data('/deal')));
		const rows = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('audit_log').selectAll().where('action', '=', 'record.read').execute());
		expect(rows.some((r: any) => r.target_id === 'deal' && r.detail.fields.includes('amount'))).toBe(true);
	});

	it('narrows the audience at once when a field it shows becomes restricted, without unpublishing', async () => {
		expect((await reader.request('GET', data('/contact'))).status).toBe(200);
		await classify('contact', 'email', { level: 'restricted', labels: ['pii'], source: 'confirmed' });
		// The live version still runs; only the people who can reach it change.
		expect((await reader.request('GET', data('/contact'))).status).toBe(404);
		expect((await maker.request('GET', data('/contact'))).status).toBe(200);
		const apps = await ok(reader.request('GET', `/api/w/${ws}/apps`));
		expect((apps.items ?? apps).map((a: any) => a.slug)).not.toContain('crm');
		const report = await ok(maker.request('GET', admin('/apps/crm/explain')));
		const ui = report.audiences.find((a: any) => a.surface === 'ui');
		expect(ui.effective).toBe('specific people');
		expect(ui.reasons[0]).toContain('Email on Contacts');
		expect(ui.suggestions).toContain('Hide Email from Contacts in this app.');
		// Publishing is never blocked: it records the narrowed audience with its reasons.
		const pub = await ok(maker.request('POST', admin('/apps/crm/publish')));
		expect(pub.audiences.ui.effective).toBe('members');
		expect(pub.audiences.ui.reasons).toHaveLength(1);
		// Restricted data never goes to AI.
		expect(report.access.rules).toContainEqual({
			field: 'Email',
			recordType: 'Contacts',
			effect: 'Never sent to Claude or other AI',
		});
		// Dismissing the suggestion opens the app up again.
		await classify('contact', 'email', { level: 'internal', labels: [], source: 'confirmed' });
		expect((await reader.request('GET', data('/contact'))).status).toBe(200);
	});

	it('partly hides personal data from guests, who cannot filter on it', async () => {
		await classify('contact', 'email', { level: 'confidential', labels: ['pii'], source: 'confirmed' });
		const app = (await ok(maker.request('GET', admin('/apps/crm')))).definition;
		const guestId = (await ok(guest.request('GET', '/api/me'))).workspaces[0]?.memberId;
		const members = (await ok(maker.request('GET', admin('/members')))).items;
		const gid = guestId ?? members.find((m: any) => m.role === 'guest').id;
		await ok(maker.request('PUT', admin('/apps/crm'), { ...app, audience: { kind: 'members' } }));
		await ok(maker.request('POST', admin('/apps/crm/publish')));
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: [gid] }));
		const list = await ok(guest.request('GET', data('/contact')));
		const ada = list.items.find((c: any) => c.full_name === 'Ada Park');
		expect(ada.email).not.toBe('ada@acme.example');
		expect(ada.email).toMatch(/•+mple$/);
		const own = await ok(maker.request('GET', data('/contact')));
		expect(own.items.find((c: any) => c.full_name === 'Ada Park').email).toBe('ada@acme.example');
		const filtered = await guest.request(
			'GET',
			`${data('/contact')}?filter=${encodeURIComponent(JSON.stringify({ field: 'email', op: 'eq', value: 'ada@acme.example' }))}`,
		);
		expect(filtered.status).toBe(422);
	});
});
