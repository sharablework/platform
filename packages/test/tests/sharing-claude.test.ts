// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies and tool results freely
/**
 * Sharing, the rest of the way (§11.6, Phase 9d): Claude shares through the same pipeline (`share_app` on the Builder
 * MCP, `share` on an app's MCP) and never sees the invite links; people who haven't used an invitation get one
 * reminder; and the owner answers a request for access from the page their email opens.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Outbox } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let sam: ApiClient;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const outbox = () => env.server.core.host.mail as Outbox;
const DAY = 24 * 60 * 60 * 1000;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201, 204]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

async function connect(path: string, token: string): Promise<Client> {
	const client = new Client({ name: 'claude-test', version: '1.0.0' });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`http://sharable.test${path}`), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const mailsTo = (to: string, tag?: string) => outbox().messages.filter((m) => m.to === to && (!tag || m.tag === tag));

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	await ok(maker.request('PUT', admin('/apps/crm'), { audience: { kind: 'private' } }));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
	sam = await signUp(env, 'sam@example.com', 'Sam Seller');
	await signUp(env, 'tess@example.com', 'Tess Teammate');
	for (const email of ['sam@example.com', 'tess@example.com'])
		await ok(maker.request('POST', admin('/members'), { email, role: 'member' }));
	await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['sam@example.com'], silent: true }));
});

afterAll(async () => {
	await env?.stop();
});

describe('sharing through Claude', () => {
	it('shares an app from the Builder MCP, and keeps the invite links out of the conversation', async () => {
		const builder = await connect('/mcp/builder', maker.token);
		const { results } = await call(builder, 'share_app', {
			workspace: ws,
			app: 'crm',
			people: ['kim@new.example'],
			note: 'The pipeline we talked about',
			path: '/v/deal_list',
		});
		expect(results[0]).toMatchObject({ outcome: 'added', email: 'kim@new.example', emailed: true });
		expect(results[0].inviteUrl).toBeUndefined();
		const [mail] = mailsTo('kim@new.example', 'invite');
		expect(mail).toMatchObject({ subject: 'Olu Owner shared “CRM” with you', replyTo: 'owner@example.com' });
		expect(mail?.text).toContain('The pipeline we talked about');

		const listed = await call(builder, 'list_app_people', { workspace: ws, app: 'crm' });
		expect(listed.people.find((p: any) => p.email === 'kim@new.example').invite.state).toBe('pending');
		expect(listed.levels.map((l: any) => l.value)).toEqual(['view', 'edit']);
	});

	it('shares a record from an app’s MCP, by a teammate’s name, as the person Claude helps', async () => {
		const deal = (await ok(sam.request('GET', data('/deal')))).items[0];
		const crm = await connect(`/mcp/w/${ws}/apps/crm`, sam.token);
		const r = await call(crm, 'share', {
			people: ['Tess Teammate'],
			recordType: 'deal',
			id: deal.id,
			note: 'Yours now?',
		});
		expect(r.results[0]).toMatchObject({ outcome: 'added', name: 'Tess Teammate', level: 'view' });
		expect(r.results[0].inviteUrl).toBeUndefined();
		expect(r.link).toMatch(new RegExp(`/w/${ws}/a/crm/r/deal/${deal.id}$`));
		const mail = mailsTo('tess@example.com', 'invite').at(-1);
		expect(mail).toMatchObject({ subject: 'Sam Seller shared “CRM › Deal” with you', replyTo: 'sam@example.com' });
		// Sam can view only: nothing more to give.
		await expect(call(crm, 'share', { people: ['x@example.com'], view: 'nope' })).rejects.toThrow(/no list/);
	});
});

describe('reminders for unused invitations', () => {
	it('reminds someone new once, a few days in, with a link that works', async () => {
		const sharing = env.server.core.sharing;
		// Someone who already has an account isn't reminded: the list lets them in without the invitation.
		await signUp(env, 'acct@new.example', 'Has Account');
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['acct@new.example'] }));
		// Someone removed since isn't either.
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['gone@new.example'] }));
		const { people } = await ok(maker.request('GET', admin('/apps/crm/people')));
		await ok(
			maker.request('DELETE', admin(`/apps/crm/people/${people.find((p: any) => p.email === 'gone@new.example').id}`)),
		);

		expect(await sharing.remindAll('http://web.test', new Date(Date.now() + DAY))).toBe(0);
		expect(await sharing.remindAll('http://web.test', new Date(Date.now() + 4 * DAY))).toBe(1);
		const [reminder] = mailsTo('kim@new.example', 'invite-reminder');
		expect(reminder?.subject).toBe('Reminder: Olu Owner shared “CRM” with you');
		const token = /#t=([\w-]+)/.exec(reminder?.text ?? '')?.[1] ?? '';
		expect((await maker.request('POST', '/api/invites/info', { token })).body).toMatchObject({
			state: 'valid',
			email: 'kim@new.example',
		});
		// Once only.
		expect(await sharing.remindAll('http://web.test', new Date(Date.now() + 5 * DAY))).toBe(0);
		expect(mailsTo('acct@new.example', 'invite-reminder')).toEqual([]);
		expect(mailsTo('gone@new.example', 'invite-reminder')).toEqual([]);
	});
});

describe('answering a request from the email', () => {
	it('opens a page with the request for the people who build the app, and nobody else', async () => {
		await ok(maker.request('PUT', admin('/apps/crm'), { audience: { kind: 'authenticated', external: true } }));
		await ok(maker.request('POST', admin('/apps/crm/publish')));
		const rae = await signUp(env, 'rae@outside.example', 'Rae Requester');
		await ok(rae.request('POST', `/api/access-requests/${ws}/crm`, { path: '/v/deal_list', note: 'For the review' }));
		const mail = mailsTo('owner@example.com', 'access-request').at(-1);
		const id = new RegExp(`/w/${ws}/requests/(req_\\w+)`).exec(mail?.text ?? '')?.[1] ?? '';
		expect(id).toMatch(/^req_/);

		const req = await ok(maker.request('GET', admin(`/access-requests/${id}`)));
		expect(req).toMatchObject({
			app: { slug: 'crm', name: 'CRM' },
			email: 'rae@outside.example',
			name: 'Rae Requester',
			note: 'For the review',
			status: 'open',
			path: `/w/${ws}/a/crm/v/deal_list`,
		});
		expect((await rae.request('GET', admin(`/access-requests/${id}`))).status).not.toBe(200);
		expect((await sam.request('GET', admin(`/access-requests/${id}`))).status).toBe(403);

		await ok(maker.request('POST', admin(`/apps/crm/access-requests/${id}`), { approve: true }));
		expect(await ok(maker.request('GET', admin(`/access-requests/${id}`)))).toMatchObject({
			status: 'approved',
			decidedBy: 'Olu Owner',
		});
		expect((await rae.request('GET', data('/deal'))).status).toBe(200);
	});
});

describe('requests from a copied link', () => {
	it('go to the builder who copied it, or tell the owner who passed it on', async () => {
		const tess = await signUp(env, 'tess2@example.com', 'Tess Builder');
		await ok(maker.request('POST', admin('/members'), { email: 'tess2@example.com', role: 'builder' }));
		const members = (await ok(maker.request('GET', admin('/members')))).items;
		const tessId = members.find((m: any) => m.email === 'tess2@example.com').id;
		const samId = members.find((m: any) => m.email === 'sam@example.com').id;
		const app = await ok(maker.request('GET', admin('/apps/crm')));
		await ok(
			maker.request('PUT', admin('/apps/crm'), { editors: [{ member: tessId }] }, { 'if-match': `"${app.revision}"` }),
		);
		await ok(maker.request('POST', admin('/apps/crm/publish')));

		const una = await signUp(env, 'una@outside.example', 'Una Outside');
		await ok(
			una.request('POST', `/api/access-requests/${ws}/crm`, { path: `/v/deal_list?from=${tessId}`, from: tessId }),
		);
		const toTess = mailsTo('tess2@example.com', 'access-request').at(-1);
		expect(toTess?.subject).toBe('Una Outside asks to open CRM');
		const id = /\/requests\/(req_\w+)/.exec(toTess?.text ?? '')?.[1] ?? '';
		// The screen asked for, without who sent it.
		expect((await ok(tess.request('GET', admin(`/access-requests/${id}`)))).path).toBe(`/w/${ws}/a/crm/v/deal_list`);

		const vic = await signUp(env, 'vic@outside.example', 'Vic Outside');
		const before = mailsTo('owner@example.com', 'access-request').length;
		await ok(vic.request('POST', `/api/access-requests/${ws}/crm`, { from: samId }));
		const toOwner = mailsTo('owner@example.com', 'access-request');
		expect(toOwner.length).toBe(before + 1);
		expect(toOwner.at(-1)?.text).toContain('that Sam Seller passed on');
	});
});

describe('the outbox', () => {
	it('is only offered on a computer of one’s own, never where it could show someone else’s links', async () => {
		expect(env.server.core.host.name).not.toBe('local');
		expect((await maker.request('GET', '/api/dev/outbox')).status).toBe(404);
	});
});
