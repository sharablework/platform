// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * GitHub sync (§8.6) against a fake GitHub: an admin installs the Sharable App, a builder links an app to a
 * repository folder, and each publish writes the package there as one commit (or a pull request), with the version,
 * the note and provenance trailers. A refusal from GitHub shows on the link and never affects the publish.
 */
import { fakeGitHub } from '@sharablework/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

const gh = fakeGitHub({ account: 'acme', repos: ['acme/apps'] });
let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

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
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
});

afterAll(async () => {
	await env?.stop();
});

describe('GitHub sync', () => {
	it('connects the Sharable GitHub App to the workspace', async () => {
		const start = await ok(maker.request('POST', admin('/github/install'), { returnTo: `/w/${ws}/studio/apps/crm` }));
		const url = new URL(start.url);
		expect(url.origin + url.pathname).toBe('https://github.com/apps/sharable-test/installations/new');
		const state = url.searchParams.get('state') as string;
		const back = await env.server.app.request(
			`/api/github/callback?installation_id=4242&setup_action=install&state=${state}`,
		);
		expect(back.status).toBe(302);
		expect(back.headers.get('location')).toMatch(/\/studio\/apps\/crm\?github=connected$/);
		// The state works once.
		const again = await env.server.app.request(`/api/github/callback?installation_id=4242&state=${state}`);
		expect(again.headers.get('location')).toMatch(/githubError=/);
		expect(await ok(maker.request('GET', admin('/github')))).toEqual({
			available: true,
			accounts: [{ installation: '4242', account: 'acme' }],
		});
		expect((await ok(maker.request('GET', admin('/github/repos')))).items).toEqual([
			{ repo: 'acme/apps', defaultBranch: 'main', installation: '4242' },
		]);
	});

	it('commits the package on publish, with the version, the note and who', async () => {
		const linked = await ok(maker.request('PUT', admin('/apps/crm/github'), { repo: 'acme/apps' }));
		expect(linked.link).toMatchObject({ repo: 'acme/apps', branch: 'main', folder: 'apps/crm', mode: 'push' });
		await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'First release' }));
		await env.runJobs();
		const files = gh.files('acme/apps', 'main');
		expect(files['README.md']).toBe('# acme/apps\n');
		expect(files['apps/crm/sharable.yaml']).toContain('slug: crm');
		expect(files['apps/crm/TRANSPARENCY.md']).toContain('# How CRM works');
		const [last] = gh.commits('acme/apps', 'main');
		expect(last.message).toBe(
			'CRM: version 1\n\nFirst release\n\nPublished from Sharable.\n\nCo-authored-by: Olu Owner <owner@example.com>',
		);
		const link = (await ok(maker.request('GET', admin('/apps/crm/github')))).link;
		expect(link.last).toMatchObject({ status: 'synced', version: 1, error: null });
		expect(link.last.url).toMatch(/^https:\/\/github\.com\/acme\/apps\/commit\//);
		// Writing the same package again changes nothing.
		const now = await ok(maker.request('POST', admin('/apps/crm/github/sync')));
		expect(now.link.last.status).toBe('unchanged');
	});

	it('removes files that left the package, only inside the app’s folder', async () => {
		// Something else in the repository, and a stale file in the app's folder.
		gh.put('acme/apps', 'main', 'docs/notes.md', 'Team notes');
		gh.put('acme/apps', 'main', 'apps/crm/views/old-list.list.yaml', 'name: old_list');
		await ok(maker.request('PUT', admin('/record-types/company'), { pluralLabel: 'Customers' }));
		await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'Rename' }));
		await env.runJobs();
		const files = gh.files('acme/apps', 'main');
		expect(files['README.md']).toBeDefined();
		expect(files['docs/notes.md']).toBe('Team notes');
		expect(files['apps/crm/views/old-list.list.yaml']).toBeUndefined();
		expect(files['apps/crm/record-types/company.yaml']).toContain('pluralLabel: Customers');
	});

	it('opens a pull request in pull-request mode, leaving the branch as it is', async () => {
		await ok(maker.request('PUT', admin('/apps/crm/github'), { repo: 'acme/apps', mode: 'pr' }));
		const before = gh.files('acme/apps', 'main');
		await ok(maker.request('PUT', admin('/record-types/company'), { pluralLabel: 'Accounts' }));
		await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'Accounts' }));
		await env.runJobs();
		expect(gh.pulls).toHaveLength(1);
		expect(gh.pulls[0]).toMatchObject({ repo: 'acme/apps', title: 'CRM: version 3', base: 'main' });
		expect(gh.files('acme/apps', 'main')).toEqual(before);
		expect(gh.files('acme/apps', gh.pulls[0].head)['apps/crm/record-types/company.yaml']).toContain('Accounts');
		expect((await ok(maker.request('GET', admin('/apps/crm/github')))).link.last.url).toBe(gh.pulls[0].url);
	});

	it('shows a refusal on the link and still publishes', async () => {
		gh.failWrites('acme/apps', 403, 'Resource not accessible by integration');
		await ok(maker.request('PUT', admin('/record-types/company'), { pluralLabel: 'Firms' }));
		const pub = await maker.request('POST', admin('/apps/crm/publish'));
		expect(pub.status).toBe(201);
		await env.runJobs();
		const link = (await ok(maker.request('GET', admin('/apps/crm/github')))).link;
		expect(link.last).toMatchObject({ status: 'failed', version: 4 });
		expect(link.last.error).toMatch(/Resource not accessible by integration/);
	});

	it('lets only admins connect, and only reachable repositories be linked', async () => {
		const builder = await signUp(env, 'bo@example.com', 'Bo Builder');
		await ok(maker.request('POST', admin('/members'), { email: 'bo@example.com', role: 'builder' }));
		expect((await builder.request('POST', admin('/github/install'), {})).status).toBe(403);
		const bad = await maker.request('PUT', admin('/apps/crm/github'), { repo: 'someone/else' });
		expect(bad.status).toBe(422);
	});
});
