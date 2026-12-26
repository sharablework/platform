// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Sharing with people (§11.6): the access list is live (no publish), invitations land new people signed in without
 * a password, someone with an account signs in first, the data's cap still applies to people outside, removing
 * someone ends their access at once, and requests for access come back to the app's builders.
 */
import type { Outbox } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
/** Ada, outside the workspace, on the list once she signs in. */
let ada: Client;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const outbox = () => env.server.core.host.mail as Outbox;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201, 204]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

/** A browser of one's own: keeps the cookies it is given. */
function browser() {
	const jar = new Map<string, string>();
	const request = async (method: string, path: string, body?: unknown) => {
		const r = await env.server.app.request(path, {
			method,
			redirect: 'manual',
			headers: {
				...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
				...(body !== undefined ? { 'content-type': 'application/json' } : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		for (const c of r.headers.getSetCookie()) {
			const [pair] = c.split(';');
			const i = (pair ?? '').indexOf('=');
			if (i > 0) jar.set(pair!.slice(0, i), pair!.slice(i + 1));
		}
		const text = await r.text();
		const json = (r.headers.get('content-type') ?? '').includes('json');
		return { status: r.status, body: text ? (json ? JSON.parse(text) : text) : null, headers: r.headers };
	};
	return { request, jar };
}

/** The invite link in the newest email to an address, and its token. */
function lastInvite(to: string): { url: string; token: string; mail: Outbox['messages'][number] } {
	const mail = [...outbox().messages].reverse().find((m) => m.to === to && m.tag === 'invite');
	if (!mail) throw new Error(`no invite to ${to}`);
	const url = /https?:\/\/\S+\/invite#t=[\w-]+/.exec(mail.text)?.[0] ?? '';
	return { url, token: url.split('#t=')[1] ?? '', mail };
}

async function share(people: string[], extra: Record<string, unknown> = {}) {
	return (await ok(maker.request('POST', admin('/apps/crm/people'), { people, ...extra }))).results;
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	// Only the owner, to start with.
	await ok(maker.request('PUT', admin('/apps/crm'), { audience: { kind: 'private' } }));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
});

afterAll(async () => {
	await env?.stop();
});

describe('sharing an app with people', () => {
	it('lands someone new in the app, signed in, without a password and without a publish', async () => {
		const versionsBefore = (await ok(maker.request('GET', admin('/apps/crm/versions')))).items.length;
		const [r] = await share(['Nina@New.example'], { note: 'Have a look at the deals', title: 'Deals' });
		expect(r).toMatchObject({ outcome: 'added', email: 'nina@new.example', level: 'view', emailed: true });
		expect((await ok(maker.request('GET', admin('/apps/crm/versions')))).items.length).toBe(versionsBefore);

		const { token, mail } = lastInvite('nina@new.example');
		expect(mail.subject).toBe('Olu Owner shared “CRM › Deals” with you');
		expect(mail.text).toContain('Have a look at the deals');
		expect(mail.replyTo).toBe('owner@example.com');

		const nina = browser();
		expect((await nina.request('POST', '/api/invites/info', { token })).body).toMatchObject({
			state: 'valid',
			email: 'nina@new.example',
			hasAccount: false,
			from: 'Olu Owner',
		});
		// No name, no account.
		expect((await nina.request('POST', '/api/invites/accept', { token })).status).toBe(422);
		const start = await nina.request('POST', '/api/invites/accept', { token, name: 'Nina New' });
		expect(start.body.signIn).toBe('link');
		// The sign-in link is handed back, never emailed.
		expect(outbox().messages.some((m) => m.to === 'nina@new.example' && m.tag === 'sign-in-link')).toBe(false);
		const link = new URL(start.body.url);
		const verified = await nina.request('GET', `${link.pathname}${link.search}`);
		expect(verified.status).toBe(302);
		expect(verified.headers.get('location')).toMatch(/\/invite$/);
		const used = await nina.request('POST', '/api/invites/accept', { token });
		expect(used.body.path).toBe(`/w/${ws}/a/crm`);
		expect((await nina.request('GET', '/api/me')).body.user).toMatchObject({
			name: 'Nina New',
			email: 'nina@new.example',
		});

		// In, seeing only (someone outside, in an app without roles).
		expect((await nina.request('GET', data('/deal'))).status).toBe(200);
		expect((await nina.request('POST', data('/deal'), { title: 'Mine' })).status).toBe(403);
		// The link works once.
		expect((await browser().request('POST', '/api/invites/accept', { token, name: 'Someone' })).status).toBe(410);
	});

	it('lists people with their invitations, and removing someone ends their access at once', async () => {
		const { people } = await ok(maker.request('GET', admin('/apps/crm/people')));
		const nina = people.find((x: any) => x.email === 'nina@new.example');
		expect(nina).toMatchObject({ kind: 'guest', level: 'view', name: 'Nina New' });
		expect(nina.invite).toBeUndefined();

		const [r] = await share(['sam@new.example']);
		expect(r.outcome).toBe('added');
		const sam = (await ok(maker.request('GET', admin('/apps/crm/people')))).people.find(
			(x: any) => x.email === 'sam@new.example',
		);
		expect(sam.invite.state).toBe('pending');
		await ok(maker.request('DELETE', admin(`/apps/crm/people/${sam.id}`)));
		// Their unused invitation stops working.
		const { token } = lastInvite('sam@new.example');
		expect((await browser().request('POST', '/api/invites/info', { token })).body.state).toBe('unknown');
	});

	it('asks someone with an account to sign in first, then lets them in', async () => {
		const existing = await signUp(env, 'ada@elsewhere.example', 'Ada Elsewhere');
		ada = existing;
		await share(['ada@elsewhere.example']);
		const { token, mail } = lastInvite('ada@elsewhere.example');
		expect(mail.text).not.toContain('no password needed');
		expect((await browser().request('POST', '/api/invites/accept', { token, name: 'x' })).body).toEqual({
			signIn: 'account',
			email: 'ada@elsewhere.example',
		});
		// Signed in as someone else: refused, and the invitation still works for Ada.
		const other = await signUp(env, 'mallory@elsewhere.example');
		expect((await other.request('POST', '/api/invites/accept', { token })).status).toBe(403);
		expect((await ok(existing.request('POST', '/api/invites/accept', { token }))).path).toBe(`/w/${ws}/a/crm`);
		expect((await existing.request('GET', data('/deal'))).status).toBe(200);
		expect((await other.request('GET', data('/deal'))).status).toBe(404);
	});

	it('gives teammates the level chosen, and changes it live', async () => {
		const tess = await signUp(env, 'tess@example.com', 'Tess Teammate');
		await ok(maker.request('POST', admin('/members'), { email: 'tess@example.com', role: 'member' }));
		// A private app: not in yet.
		expect((await tess.request('GET', data('/deal'))).status).toBe(404);
		const [r] = await share(['tess@example.com'], { level: 'edit' });
		expect(r).toMatchObject({ outcome: 'added', level: 'edit', name: 'Tess Teammate' });
		const company = (await ok(maker.request('GET', data('/company')))).items[0].id;
		expect((await tess.request('POST', data('/deal'), { title: 'Tess deal', company, amount: 5 })).status).toBe(201);
		const entry = (await ok(maker.request('GET', admin('/apps/crm/people')))).people.find(
			(x: any) => x.email === 'tess@example.com',
		);
		expect(entry.kind).toBe('member');
		await ok(maker.request('PATCH', admin(`/apps/crm/people/${entry.id}`), { level: 'view' }));
		expect((await tess.request('POST', data('/deal'), { title: 'Another', company, amount: 5 })).status).toBe(403);
		expect((await tess.request('GET', data('/deal'))).status).toBe(200);
	});

	it('never lets someone outside edit an app without roles', async () => {
		const [r] = await share(['vic@new.example'], { level: 'edit' });
		expect(r.level).toBe('view');
	});

	it('checks the data before inviting someone outside', async () => {
		// Confidential numbers: only people at the workspace may see this app (§12.4), so nobody outside is invited.
		const amount = (level: string) => async () => {
			const t = (await ok(maker.request('GET', admin('/tables/deal')))).definition;
			t.fields = t.fields.map((f: any) =>
				f.name === 'amount' ? { ...f, classification: { level, labels: [], source: 'confirmed' } } : f,
			);
			await ok(maker.request('PUT', admin('/tables/deal'), t));
			await ok(maker.request('POST', admin('/apps/crm/publish')));
		};
		await amount('confidential')();
		const [blocked] = await share(['zed@outside.example']);
		expect(blocked.outcome).toBe('blocked');
		expect(blocked.reason).toMatch(/outside/);
		expect(outbox().messages.some((m) => m.to === 'zed@outside.example')).toBe(false);
		// Ada, already on the list, is held out by the same rule while the data says so.
		expect((await ada.request('GET', data('/deal'))).status).toBe(404);
		// Teammates still can be.
		const [teammate] = await share(['tess@example.com']);
		expect(teammate.outcome).not.toBe('blocked');
		await amount('internal')();
		expect((await ada.request('GET', data('/deal'))).status).toBe(200);
	});

	it('refuses addresses that are not addresses', async () => {
		const [r] = await share(['not an email']);
		expect(r.outcome).toBe('invalid');
	});
});

describe('requests for access', () => {
	it('lets someone signed in ask, tells the owner, and lets them in when the owner says yes', async () => {
		// Outsiders may ask only where the app lets people from outside in at all.
		const rae = await signUp(env, 'rae@outside.example', 'Rae Requester');
		expect((await rae.request('GET', `/api/access-requests/${ws}/crm`)).status).toBe(404);
		await ok(maker.request('PUT', admin('/apps/crm'), { audience: { kind: 'authenticated', external: true } }));
		await ok(maker.request('POST', admin('/apps/crm/publish')));
		expect((await ok(rae.request('GET', `/api/access-requests/${ws}/crm`))).requested).toBe(false);
		await ok(
			rae.request('POST', `/api/access-requests/${ws}/crm`, {
				path: '/v/deal_list?sort=amount',
				note: 'For the pipeline review',
			}),
		);
		expect((await ok(rae.request('GET', `/api/access-requests/${ws}/crm`))).requested).toBe(true);
		const mail = outbox().messages.at(-1);
		expect(mail).toMatchObject({ to: 'owner@example.com', tag: 'access-request', replyTo: 'rae@outside.example' });

		const { items } = await ok(maker.request('GET', admin('/apps/crm/access-requests')));
		expect(items[0]).toMatchObject({ email: 'rae@outside.example', note: 'For the pipeline review' });
		// The owner's bell has it, opening the request page.
		const bell = await ok(maker.request('GET', `/api/notifications/${ws}`));
		expect(bell.items[0]).toMatchObject({
			kind: 'access-request',
			title: 'Rae Requester asks to open CRM',
			body: 'For the pipeline review',
			link: `/w/${ws}/requests/${items[0].id}`,
			read: false,
		});
		expect(items[0].path).toBe(`/w/${ws}/a/crm/v/deal_list?sort=amount`);
		expect((await rae.request('GET', data('/deal'))).status).toBe(404);
		await ok(maker.request('POST', admin(`/apps/crm/access-requests/${items[0].id}`), { approve: true }));
		expect((await rae.request('GET', data('/deal'))).status).toBe(200);
		expect(outbox().messages.at(-1)).toMatchObject({ to: 'rae@outside.example', tag: 'access-granted' });
		// Answered: read for the owner; the requester's bell says they're in.
		expect((await ok(maker.request('GET', `/api/notifications/${ws}`))).items[0].read).toBe(true);
		const raes = await ok(rae.request('GET', `/api/notifications/${ws}`));
		expect(raes.items[0]).toMatchObject({
			kind: 'request-approved',
			title: 'Olu Owner let you into CRM',
			link: `/w/${ws}/a/crm/v/deal_list?sort=amount`,
		});
	});

	it('lets a view-only member request a higher level (edit) and upgrades them when approved', async () => {
		const viewer = await signUp(env, 'val@example.com', 'Val Viewer');
		await ok(maker.request('POST', admin('/members'), { email: 'val@example.com', role: 'member' }));
		await share(['val@example.com'], { level: 'view' });
		const company = await ok(maker.request('POST', data('/company'), { name: 'Acme Co' }));
		const created = await ok(
			maker.request('POST', data('/deal'), { title: 'Acme Renewal', company: company.id, amount: 5000 }),
		);
		// Val can read the deal, but cannot edit it yet.
		expect((await viewer.request('GET', data(`/deal/${created.id}`))).status).toBe(200);
		expect((await viewer.request('PATCH', data(`/deal/${created.id}`), { amount: 6000 })).status).toBe(403);

		// Request context gives workspace members the available levels.
		const ctx = await ok(viewer.request('GET', `/api/access-requests/${ws}/crm`));
		expect(ctx.requested).toBe(false);
		expect(ctx.levels).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ value: 'view' }),
				expect.objectContaining({ value: 'edit', label: 'Can edit' }),
			]),
		);

		// Val asks for Can edit access.
		await ok(
			viewer.request('POST', `/api/access-requests/${ws}/crm`, {
				path: `/r/deal/${created.id}`,
				level: 'edit',
				note: 'Need to update deal amounts',
			}),
		);
		const ctxAfter = await ok(viewer.request('GET', `/api/access-requests/${ws}/crm`));
		expect(ctxAfter).toMatchObject({ requested: true, requestedLevel: 'edit' });

		const { items } = await ok(maker.request('GET', admin('/apps/crm/access-requests')));
		const req = items.find((r: { email: string }) => r.email === 'val@example.com');
		expect(req).toMatchObject({
			email: 'val@example.com',
			requestedLevel: 'edit',
			requestedLevelLabel: 'Can edit',
			note: 'Need to update deal amounts',
		});

		// Approving without overriding level automatically grants the requested 'edit' level.
		await ok(maker.request('POST', admin(`/apps/crm/access-requests/${req.id}`), { approve: true }));
		expect((await viewer.request('PATCH', data(`/deal/${created.id}`), { amount: 6000 })).status).toBe(200);
	});
});

describe('workspace invitations', () => {
	it('invites someone who has not signed up, and makes them a member when they use it', async () => {
		const r = await ok(maker.request('POST', admin('/members'), { email: 'newbie@example.com', role: 'builder' }));
		expect(r.invited).toMatchObject({ email: 'newbie@example.com', emailed: true });
		const mail = [...outbox().messages].reverse().find((m) => m.to === 'newbie@example.com');
		const token = /#t=([\w-]+)/.exec(mail?.text ?? '')?.[1] ?? '';
		const b = browser();
		const start = await b.request('POST', '/api/invites/accept', { token, name: 'New Bie' });
		const link = new URL(start.body.url);
		await b.request('GET', `${link.pathname}${link.search}`);
		expect((await b.request('POST', '/api/invites/accept', { token })).body.path).toBe(`/w/${ws}`);
		const me = (await b.request('GET', '/api/me')).body;
		expect(me.workspaces.map((w: any) => w.slug)).toContain(ws);
		expect((await ok(maker.request('GET', `/api/notifications/${ws}`))).items[0]).toMatchObject({
			kind: 'invite-accepted',
			title: `New Bie accepted your invitation to ${me.workspaces.find((w: any) => w.slug === ws).name}`,
			link: `/w/${ws}/workspace/members`,
		});
	});
});

describe('the bell', () => {
	it('tells someone what was shared with them, and forgets nothing until read', async () => {
		const nia = await signUp(env, 'nia@example.com', 'Nia Noted');
		await ok(maker.request('POST', admin('/members'), { email: 'nia@example.com', role: 'member' }));
		await share(['nia@example.com'], { note: 'Have a look', path: '/v/deal_list' });
		await share(['nia@example.com'], { silent: true });
		const bell = await ok(nia.request('GET', `/api/notifications/${ws}`));
		expect(bell.unread).toBe(1);
		expect(bell.items).toEqual([
			expect.objectContaining({
				kind: 'shared',
				title: 'Olu Owner shared CRM with you',
				body: 'Have a look',
				link: `/w/${ws}/a/crm/v/deal_list`,
				read: false,
			}),
		]);
		// Nobody else's bell shows it.
		expect((await ok(maker.request('GET', `/api/notifications/${ws}`))).items.map((n: any) => n.kind)).not.toContain(
			'shared',
		);
		await ok(nia.request('POST', `/api/notifications/${ws}/read`, { all: true }));
		expect((await ok(nia.request('GET', `/api/notifications/${ws}`))).unread).toBe(0);
		expect((await browser().request('GET', `/api/notifications/${ws}`)).status).toBe(401);
	});
});

describe('the Members page', () => {
	it('lists unused invitations, and takes one back', async () => {
		await ok(maker.request('POST', admin('/members'), { email: 'nell@new.example', role: 'builder' }));
		const mail = [...outbox().messages].reverse().find((m) => m.to === 'nell@new.example');
		const token = /#t=([\w-]+)/.exec(mail?.text ?? '')?.[1];
		expect(mail?.tag).toBe('member-invite');
		const pending = (await ok(maker.request('GET', admin('/member-invites')))).items;
		const nell = pending.find((i: any) => i.email === 'nell@new.example');
		expect(nell).toMatchObject({ role: 'builder', state: 'pending', invitedBy: 'Olu Owner' });
		await ok(maker.request('DELETE', admin(`/member-invites/${nell.id}`)));
		expect((await ok(maker.request('GET', admin('/member-invites')))).items.map((i: any) => i.email)).not.toContain(
			'nell@new.example',
		);
		expect((await browser().request('POST', '/api/invites/info', { token })).body.state).toBe('unknown');
	});

	it('changes roles, keeps an owner, and removes someone with what was shared with them', async () => {
		const rex = await signUp(env, 'rex@example.com', 'Rex Removed');
		const added = await ok(maker.request('POST', admin('/members'), { email: 'rex@example.com', role: 'member' }));
		await share([added.id]);
		expect((await rex.request('GET', data('/deal'))).status).toBe(200);

		expect((await ok(maker.request('PATCH', admin(`/members/${added.id}`), { role: 'admin' }))).role).toBe('admin');
		// Rex, now an admin, may not touch the owner.
		const owner = (await ok(maker.request('GET', admin('/members')))).items.find((m: any) => m.role === 'owner');
		expect((await rex.request('PATCH', admin(`/members/${owner.id}`), { role: 'member' })).status).toBe(403);
		// The only owner can't step down.
		const stepDown = await maker.request('PATCH', admin(`/members/${owner.id}`), { role: 'admin' });
		expect(stepDown.status).toBe(422);
		expect(JSON.stringify(stepDown.body)).toMatch(/needs an owner/);
		// Back to member, then out: their place on the app's list goes too.
		await ok(maker.request('PATCH', admin(`/members/${added.id}`), { role: 'member' }));
		expect((await rex.request('DELETE', admin(`/members/${owner.id}`))).status).toBe(403);
		await ok(maker.request('DELETE', admin(`/members/${added.id}`)));
		expect((await ok(maker.request('GET', admin('/members')))).items.map((m: any) => m.email)).not.toContain(
			'rex@example.com',
		);
		const people = (await ok(maker.request('GET', admin('/apps/crm/people')))).people;
		expect(people.map((x: any) => x.memberId)).not.toContain(added.id);
		expect((await rex.request('GET', data('/deal'))).status).not.toBe(200);
	});
});

describe('the older lists', () => {
	it('move onto the access list and leave the definitions and versions', async () => {
		const { createKysely, createPool } = await import('@sharablework/database');
		const { up } = await import('../../database/src/migrations/0034_access_list_from_definitions.ts');
		await signUp(env, 'mia@example.com', 'Mia Member');
		await signUp(env, 'bo@example.com', 'Bo Boss');
		for (const email of ['mia@example.com', 'bo@example.com'])
			await ok(maker.request('POST', admin('/members'), { email, role: 'member' }));
		const members = (await ok(maker.request('GET', admin('/members')))).items;
		const idOf = (e: string) => members.find((m: any) => m.email === e).id;
		const roles = [
			{ name: 'staff', label: 'Staff', default: true, permissions: [] },
			{ name: 'boss', label: 'Boss', members: [{ member: idOf('bo@example.com') }], permissions: [] },
		];

		const db: any = createKysely(createPool(env.config.ownerUrl, 1));
		try {
			const app = (
				await db.selectFrom('definitions').select(['workspace_id', 'id', 'body']).where('kind', '=', 'app').execute()
			).find((d: any) => d.body.slug === 'crm');
			// The draft names a member; the newest version invites an email.
			await db
				.updateTable('definitions')
				.set({
					body: JSON.stringify({
						...app.body,
						roles,
						audience: { kind: 'members', members: [idOf('mia@example.com')], groups: ['grp_x'] },
					}),
				})
				.where('id', '=', app.id)
				.execute();
			const version = await db
				.selectFrom('app_versions')
				.select(['id', 'app'])
				.where('app_id', '=', app.id)
				.orderBy('number', 'desc')
				.executeTakeFirstOrThrow();
			await db
				.updateTable('app_versions')
				.set({
					app: JSON.stringify({
						...version.app,
						roles,
						audience: { kind: 'authenticated', external: true, guests: { emails: ['Gus@Outside.example'] } },
					}),
				})
				.where('id', '=', version.id)
				.execute();

			await up(db);

			const access = (
				await db
					.selectFrom('app_access')
					.select(['member_id', 'email', 'level', 'source'])
					.where('app_id', '=', app.id)
					.execute()
			)
				.filter((r: any) => r.source.migrated)
				.map(({ source: _s, ...r }: any) => r);
			expect(access).toEqual(
				expect.arrayContaining([
					{ member_id: idOf('mia@example.com'), email: null, level: 'role:staff' },
					{ member_id: idOf('bo@example.com'), email: null, level: 'role:boss' },
					{ member_id: null, email: 'gus@outside.example', level: 'role:staff' },
				]),
			);
			const draft = (await db.selectFrom('definitions').select('body').where('id', '=', app.id).executeTakeFirst())
				.body;
			expect(draft.audience).toEqual({ kind: 'members' });
			expect(draft.roles[1].members).toBeUndefined();
			const v = (await db.selectFrom('app_versions').select('app').where('id', '=', version.id).executeTakeFirst()).app;
			expect(v.audience).toEqual({ kind: 'authenticated', external: true });
			expect(v.roles[1].members).toBeUndefined();
		} finally {
			await db.destroy();
		}
	});
});
