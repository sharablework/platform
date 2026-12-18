// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Sharing from inside an app (§11.6.3): people using the app share at most their own level, add people who don't
 * have access only as the app's setting allows, and sharing one record their teammate's row filter hides gives the
 * teammate that record and no other. "Shared with you" lists it; removing the person takes it away.
 */
import type { Outbox } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let sam: Client;
let tess: Client;
let ws: string;
let company: string;
let samDeal: string;
let makerDeal: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const outbox = () => env.server.core.host.mail as Outbox;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201, 204]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

const seller = {
	name: 'seller',
	label: 'Seller',
	default: true,
	permissions: [
		{
			recordType: 'deal',
			operations: { create: true, read: true, update: true, delete: true },
			rowFilter: { field: 'owner', op: 'eq', value: { context: 'currentUser' } },
		},
		{ recordType: 'company', operations: { create: false, read: true, update: false, delete: false } },
	],
};
const manager = {
	name: 'manager',
	label: 'Manager',
	permissions: [{ recordType: 'deal', operations: { create: true, read: true, update: true, delete: true } }],
};

async function setApp(patch: Record<string, unknown>) {
	const app = await ok(maker.request('GET', admin('/apps/crm')));
	await ok(maker.request('PUT', admin('/apps/crm'), patch, { 'if-match': `"${app.revision}"` }));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	sam = await signUp(env, 'sam@example.com', 'Sam Seller');
	tess = await signUp(env, 'tess@example.com', 'Tess Teammate');
	for (const email of ['sam@example.com', 'tess@example.com'])
		await ok(maker.request('POST', admin('/members'), { email, role: 'member' }));
	await setApp({ audience: { kind: 'private' }, roles: [seller, manager] });
	// Sam is on the app; Tess isn't yet.
	await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['sam@example.com'], silent: true }));
	company = (await ok(maker.request('GET', data('/company')))).items[0].id;
	makerDeal = (await ok(maker.request('GET', data('/deal')))).items[0].id;
	samDeal = (await ok(sam.request('POST', data('/deal'), { title: 'Sam deal', company, amount: 10 }))).id;
});

afterAll(async () => {
	await env?.stop();
});

describe('sharing from inside an app', () => {
	it('offers people using the app their own level and no more', async () => {
		const ctx = await ok(sam.request('GET', data('/_share')));
		expect(ctx).toMatchObject({ builder: false, invite: 'teammates' });
		expect(ctx.levels.map((l: any) => l.value)).toEqual(['role:seller']);
		const r = await sam.request('POST', data('/_share'), { people: ['tess@example.com'], level: 'role:manager' });
		expect(r.status).toBe(403);
		// Someone the app doesn't let in can't share it.
		expect((await tess.request('GET', data('/_share'))).status).toBe(403);
	});

	it('adds a teammate and gives them the record their row filter hides, and no other', async () => {
		const { results } = await ok(
			sam.request('POST', data('/_share'), {
				people: ['tess@example.com'],
				path: `/r/deal/${samDeal}`,
				title: 'Sam deal',
				note: 'Can you check this?',
				record: { type: 'deal', id: samDeal },
			}),
		);
		expect(results[0]).toMatchObject({ outcome: 'added', level: 'role:seller', recordGranted: 'view', emailed: true });
		const mail = outbox().messages.at(-1);
		expect(mail).toMatchObject({ to: 'tess@example.com', subject: 'Sam Seller shared “CRM › Sam deal” with you' });

		expect((await ok(tess.request('GET', data(`/deal/${samDeal}`)))).title).toBe('Sam deal');
		expect((await ok(tess.request('GET', data('/deal')))).items.map((d: any) => d.id)).toEqual([samDeal]);
		expect((await tess.request('GET', data(`/deal/${makerDeal}`))).status).toBe(404);
		// Seen, not changed.
		expect((await tess.request('PATCH', data(`/deal/${samDeal}`), { title: 'Tess was here' })).status).toBe(404);
	});

	it('lets them change it when shared to edit, but never who owns it, and never delete it', async () => {
		const { results } = await ok(
			sam.request('POST', data('/_share'), {
				people: ['tess@example.com'],
				record: { type: 'deal', id: samDeal },
				recordLevel: 'edit',
				silent: true,
			}),
		);
		expect(results[0]).toMatchObject({ outcome: 'unchanged', recordGranted: 'edit' });
		expect((await ok(tess.request('PATCH', data(`/deal/${samDeal}`), { title: 'Checked' }))).title).toBe('Checked');
		const members = (await ok(maker.request('GET', admin('/members')))).items;
		const tessId = members.find((m: any) => m.email === 'tess@example.com').id;
		expect((await tess.request('PATCH', data(`/deal/${samDeal}`), { owner: tessId })).status).toBe(422);
		expect((await tess.request('DELETE', data(`/deal/${samDeal}`))).status).toBe(404);
	});

	it("won't share a record the sharer can't see", async () => {
		const r = await sam.request('POST', data('/_share'), {
			people: ['tess@example.com'],
			record: { type: 'deal', id: makerDeal },
			silent: true,
		});
		expect(r.status).toBe(404);
	});

	it('lists what was shared with someone', async () => {
		const { items } = await ok(tess.request('GET', `/api/w/${ws}/shared-with-me`));
		expect(items.map((i: any) => i.kind).sort()).toEqual(['app', 'record']);
		const rec = items.find((i: any) => i.kind === 'record');
		expect(rec).toMatchObject({ from: 'Sam Seller', note: 'Can you check this?', title: 'Sam deal', level: 'edit' });
		expect(rec.path).toBe(`/w/${ws}/a/crm/r/deal/${samDeal}`);
	});

	it('follows the app setting for adding people who have no access yet', async () => {
		const [outside] = (
			await ok(sam.request('POST', data('/_share'), { people: ['pat@outside.example'], silent: true }))
		).results;
		expect(outside.outcome).toBe('blocked');
		expect(outside.reason).toMatch(/only the people who build CRM/);

		await setApp({ sharing: { invite: 'nobody' } });
		const una = await signUp(env, 'una@example.com', 'Una Teammate');
		await ok(maker.request('POST', admin('/members'), { email: 'una@example.com', role: 'member' }));
		const [blocked] = (await ok(sam.request('POST', data('/_share'), { people: ['una@example.com'], silent: true })))
			.results;
		expect(blocked.outcome).toBe('blocked');
		expect((await una.request('GET', data('/deal'))).status).toBe(404);
		// Tess already has access, so the screen still goes to her.
		const [sent] = (await ok(sam.request('POST', data('/_share'), { people: ['tess@example.com'], silent: true })))
			.results;
		expect(sent.outcome).toBe('unchanged');
		await setApp({ sharing: { invite: 'teammates' } });
	});

	it('takes the record away with the person', async () => {
		const { people } = await ok(maker.request('GET', admin('/apps/crm/people')));
		const entry = people.find((x: any) => x.email === 'tess@example.com');
		await ok(maker.request('DELETE', admin(`/apps/crm/people/${entry.id}`)));
		expect((await tess.request('GET', data(`/deal/${samDeal}`))).status).toBe(404);
		expect((await ok(tess.request('GET', `/api/w/${ws}/shared-with-me`))).items).toEqual([]);
	});

	it('gives no records of a data type that turns grants off', async () => {
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['tess@example.com'], silent: true }));
		const rt = (await ok(maker.request('GET', admin('/record-types/deal')))).definition;
		await ok(maker.request('PUT', admin('/record-types/deal'), { ...rt, allowRecordGrants: false }));
		await ok(maker.request('POST', admin('/apps/crm/publish')));
		const [r] = (
			await ok(
				sam.request('POST', data('/_share'), {
					people: ['tess@example.com'],
					record: { type: 'deal', id: samDeal },
					silent: true,
				}),
			)
		).results;
		expect(r.recordHidden).toBe(true);
		expect(r.reason).toMatch(/can't see this record/);
		expect((await tess.request('GET', data(`/deal/${samDeal}`))).status).toBe(404);
	});

	it('offers editing on the one record shared to change, not on the rest', async () => {
		// Sellers only see deals now; the owner shares Sam's deal with Tess to change.
		const seeOnly = {
			...seller,
			permissions: [
				{ ...seller.permissions[0], operations: { create: false, read: true, update: false, delete: false } },
				seller.permissions[1],
			],
		};
		const rt = (await ok(maker.request('GET', admin('/record-types/deal')))).definition;
		await ok(maker.request('PUT', admin('/record-types/deal'), { ...rt, allowRecordGrants: true }));
		await setApp({ roles: [seeOnly, manager] });
		const [r] = (
			await ok(
				maker.request('POST', data('/_share'), {
					people: ['tess@example.com'],
					record: { type: 'deal', id: samDeal },
					recordLevel: 'edit',
					silent: true,
				}),
			)
		).results;
		expect(r.recordGranted).toBe('edit');
		const deal = (await ok(tess.request('GET', data('/_runtime')))).recordTypes.deal;
		expect(deal.operations.update).toBe(false);
		expect(deal.editableRecords).toEqual({ ids: [samDeal], lockedFields: ['owner'] });
		expect((await ok(tess.request('PATCH', data(`/deal/${samDeal}`), { title: 'Edited' }))).title).toBe('Edited');
	});

	it('lists records shared on their own for builders, who can take one back', async () => {
		const { records } = await ok(maker.request('GET', admin('/apps/crm/people')));
		const grant = records.find((r: any) => r.recordId === samDeal && r.email === 'tess@example.com');
		expect(grant).toMatchObject({ recordType: 'deal', level: 'edit', name: 'Tess Teammate', addedBy: 'Olu Owner' });
		expect((await sam.request('DELETE', admin(`/apps/crm/record-grants/${grant.id}`))).status).toBe(403);
		await ok(maker.request('DELETE', admin(`/apps/crm/record-grants/${grant.id}`)));
		expect((await tess.request('GET', data(`/deal/${samDeal}`))).status).toBe(404);
	});

	it('keeps a surface with fewer people of its own closed to the list', async () => {
		// Tess is on the list; the data API is kept to its builders.
		const deal = (await ok(tess.request('GET', data('/deal'), undefined, { 'sharable-channel': 'ui' }))).items;
		expect(Array.isArray(deal)).toBe(true);
		await setApp({ api: { enabled: true, audience: { kind: 'private' } } });
		expect((await tess.request('GET', data('/deal'))).status).toBe(404);
		expect((await tess.request('GET', data('/deal'), undefined, { 'sharable-channel': 'ui' })).status).toBe(200);
		await setApp({ api: { enabled: true } });
		expect((await tess.request('GET', data('/deal'))).status).toBe(200);
	});
});
