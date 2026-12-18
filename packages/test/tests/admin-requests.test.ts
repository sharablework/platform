// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Admin setup requests (§10.9): a system that only lets admin-approved apps connect refuses the sign-in; the person
 * asks their admin, the admin's page explains it, and once someone connects it the person who asked hears about it.
 */
import { connectorsPort, fakeSalesforceHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

/** Start connecting, and come back from Salesforce with `query` (a code, or an error). */
async function signIn(who: Client, query: string): Promise<URL> {
	const start = await who.request('POST', admin('/connections/start'), {
		connector: 'salesforce',
		returnTo: '/studio',
	});
	const state = new URL(start.body.url).searchParams.get('state') as string;
	const back = await env.server.app.request(`/api/connections/callback?state=${state}&${query}`);
	return new URL(back.headers.get('location') ?? '', 'http://x');
}

beforeAll(async () => {
	env = await startTestEnv({
		host: { connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])) },
	});
	owner = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	await owner.request('POST', admin('/members'), { email: 'maker@example.com', role: 'builder' });
});

afterAll(async () => {
	await env?.stop();
});

describe('admin setup requests', () => {
	it("offers to ask the admin when the system refuses an app it hasn't approved", async () => {
		const back = await signIn(
			maker,
			'error=OAUTH_APPROVAL_ERROR_GENERIC&error_description=user+is+not+admin+approved+to+access+this+app',
		);
		expect(back.searchParams.get('adminNeeded')).toBe('salesforce');
		expect(back.searchParams.get('connectError')).toBeNull();
		const mine = (await maker.request('GET', admin('/admin-requests'))).body.items;
		expect(mine).toEqual([expect.objectContaining({ system: 'Salesforce', status: 'needed', mine: true })]);
		// Other refusals stay errors.
		const other = await signIn(maker, 'error=access_denied&error_description=end-user+denied+authorization');
		expect(other.searchParams.get('connectError')).toMatch(/denied/);
		expect(other.searchParams.get('adminNeeded')).toBeNull();
	});

	it('makes a request with a page for the admin and a message to send', async () => {
		const r = await maker.request('POST', admin('/admin-requests'), {
			connector: 'salesforce',
			note: "It's for the support team's case tracker.",
		});
		expect(r.status).toBe(201);
		expect(r.body).toMatchObject({ status: 'open', system: 'Salesforce' });
		expect(r.body.url).toMatch(new RegExp(`/w/${ws}/workspace/admin-requests/adm_`));
		expect(r.body.message).toContain(r.body.url);
		expect(r.body.message).toContain("support team's case tracker");
		expect(r.body.message).toContain('Mo Maker');
		// Asking again is the same request.
		const again = await maker.request('POST', admin('/admin-requests'), { connector: 'salesforce' });
		expect(again.body.id).toBe(r.body.id);
	});

	it("shows the admin what Sharable will do, what it asks for and the steps; others can't close it", async () => {
		const waiting = (await owner.request('GET', admin('/admin-requests'))).body.items;
		expect(waiting).toEqual([expect.objectContaining({ requestedBy: 'Mo Maker', status: 'open', mine: false })]);
		const page = (await owner.request('GET', admin(`/admin-requests/${waiting[0].id}`))).body;
		expect(page.scopes).toEqual(['api', 'refresh_token', 'offline_access']);
		expect(page.instructions).toMatch(/Connected Apps OAuth Usage/);
		expect(page.uses.join(' ')).toMatch(/as each person who connects/);
		expect(page.connected).toBe(false);
		expect((await maker.request('POST', admin(`/admin-requests/${waiting[0].id}/dismiss`))).status).toBe(403);
	});

	it('is done once someone connects the system, and the person who asked hears about it once', async () => {
		const back = await signIn(owner, 'code=good-code');
		expect(back.searchParams.get('connected')).toMatch(/^con_/);
		let mine = (await maker.request('GET', admin('/admin-requests'))).body.items;
		expect(mine).toEqual([expect.objectContaining({ status: 'done', news: true })]);
		expect((await owner.request('GET', admin('/admin-requests'))).body.items).toEqual([]);
		await maker.request('POST', admin(`/admin-requests/${mine[0].id}/seen`));
		mine = (await maker.request('GET', admin('/admin-requests'))).body.items;
		expect(mine).toEqual([]);
	});
});
