// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * GitHub import (§8.6, two-way): a developer edits the app's package in GitHub and the change appears in the draft,
 * from GitHub in the change log. Where the draft changed the same file since they last agreed, the change waits and
 * the person chooses, file by file. Publishing still happens in Sharable.
 */
import { createHash } from 'node:crypto';
import { fakeGitHub, mergePackages } from '@sharablework/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

const gh = fakeGitHub({ account: 'acme', repos: ['acme/apps'] });
let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>): Promise<T> {
	const res = await r;
	if (res.status >= 300) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

const viewFile = 'views/deal-list.list.yaml';
const repoPath = `apps/crm/${viewFile}`;

beforeAll(async () => {
	env = await startTestEnv({
		github: {
			appId: '1',
			slug: 'sharable-test',
			privateKey: gh.privateKey,
			apiUrl: 'https://api.github.test',
			fetch: gh.fetch,
		},
	});
	maker = await signUp(env, 'dev@example.com', 'Dee Dev');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	const start = await ok(maker.request('POST', admin('/github/install'), { returnTo: '/' }));
	const state = new URL(start.url).searchParams.get('state') as string;
	await env.server.app.request(`/api/github/callback?installation_id=4242&setup_action=install&state=${state}`);
	await ok(maker.request('PUT', admin('/apps/crm/github'), { repo: 'acme/apps' }));
	await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'First' }));
	await env.runJobs();
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('merging by file', () => {
	it('takes each side’s change where the other side kept still, and flags the rest', () => {
		const h = (s: string) => createHash('sha256').update(s).digest('hex');
		const base = { 'a.yaml': h('a'), 'b.yaml': h('b'), 'c.yaml': h('c') };
		const r = mergePackages(
			base,
			{ 'a.yaml': 'a', 'b.yaml': 'b-ours', 'c.yaml': 'c-ours', 'README.md': 'x' },
			{ 'a.yaml': 'a-theirs', 'b.yaml': 'b', 'c.yaml': 'c-theirs', 'd.yaml': 'new', 'README.md': 'y' },
		);
		expect(r.merged['a.yaml']).toBe('a-theirs');
		expect(r.merged['b.yaml']).toBe('b-ours');
		expect(r.merged['d.yaml']).toBe('new');
		expect(r.conflicts.map((c) => c.path)).toEqual(['c.yaml']);
		expect(r.changed).toEqual(['a.yaml', 'd.yaml']);
	});
});

describe('GitHub import', () => {
	it('starts from what it wrote: nothing to bring in', async () => {
		const link = (await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link;
		expect(link.import.status).toBeNull();
		expect(gh.files('acme/apps', 'main')[repoPath]).toBeDefined();
	});

	it('brings a developer’s edit in GitHub into the draft', async () => {
		const before = gh.files('acme/apps', 'main')[repoPath] as string;
		expect(before).toMatch(/^label: /m);
		gh.put('acme/apps', 'main', repoPath, before.replace(/^label: .*$/m, 'label: Every deal'), 'Rename the list');
		const link = (await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link;
		expect(link.import).toMatchObject({ status: 'imported', error: null });
		const view = (await ok(maker.request('GET', admin('/views/deal_list')))).definition;
		expect(view.label).toBe('Every deal');
		// In the change log, from GitHub, as a draft change: the live app is unchanged until someone publishes.
		const history = (await ok(maker.request('GET', admin('/views/deal_list/history')))).items;
		expect(history[0]).toMatchObject({ origin: 'github' });
		const versions = (await ok(maker.request('GET', admin('/apps/crm/versions')))).items;
		expect(versions).toHaveLength(1);
		// Looking again finds nothing new.
		expect((await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link.import.status).toBe('imported');
	});

	it('refuses a change that doesn’t fit, and says why', async () => {
		const current = gh.files('acme/apps', 'main')[repoPath] as string;
		gh.put('acme/apps', 'main', repoPath, current.replace('recordType: deal', 'recordType: no_such_type'), 'Oops');
		const link = (await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link;
		expect(link.import.status).toBe('failed');
		expect(link.import.error).toContain("don't fit");
		expect((await ok(maker.request('GET', admin('/views/deal_list')))).definition.recordType).toBe('deal');
		gh.put('acme/apps', 'main', repoPath, current, 'Undo');
		expect((await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link.import.status).not.toBe(
			'failed',
		);
	});

	it('waits for a choice when the same file changed on both sides', async () => {
		const view = (await ok(maker.request('GET', admin('/views/deal_list')))).definition;
		await ok(maker.request('PUT', admin('/views/deal_list'), { ...view, label: 'Deals here' }));
		const current = gh.files('acme/apps', 'main')[repoPath] as string;
		gh.put('acme/apps', 'main', repoPath, current.replace(/^label: .*$/m, 'label: Deals there'), 'Rename again');
		const link = (await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link;
		expect(link.import.status).toBe('conflict');
		expect(link.import.pending.conflicts).toHaveLength(1);
		const c = link.import.pending.conflicts[0];
		expect(c.path).toBe(viewFile);
		expect(c.sharable).toContain('Deals here');
		expect(c.github).toContain('Deals there');
		// The draft keeps its own until someone chooses.
		expect((await ok(maker.request('GET', admin('/views/deal_list')))).definition.label).toBe('Deals here');
		const missing = await maker.request('POST', admin('/apps/crm/github/resolve'), { choices: {} });
		expect(missing.status).toBe(422);
		const done = (
			await ok(maker.request('POST', admin('/apps/crm/github/resolve'), { choices: { [viewFile]: 'github' } }))
		).link;
		expect(done.import.status).toBe('imported');
		expect(done.import.pending).toBeUndefined();
		expect((await ok(maker.request('GET', admin('/views/deal_list')))).definition.label).toBe('Deals there');
	});

	it('agrees with GitHub again after the next publish', async () => {
		await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'Second' }));
		await env.runJobs();
		expect(gh.files('acme/apps', 'main')[repoPath]).toContain('label: Deals there');
		const link = (await ok(maker.request('POST', admin('/apps/crm/github/import'), {}))).link;
		expect(link.last.status).toBe('synced');
		expect(link.import.pending).toBeUndefined();
	});
});
