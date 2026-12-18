/** `sharable pull` and `push` round-trip both apps of the Phase 2 exit scenario (§17). */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api, type FetchLike, login, pull, push } from '@sharablework/cli';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let api: Api;
let ws: string;

beforeAll(async () => {
	env = await startTestEnv();
	const maker = await signUp(env, 'cli@example.com', 'Cleo Line');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const core = env.server.core;
	const p = await core.workspaces.principalFor(maker.userId, ws);
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(core, p);
	await core.versions.publish(p, 'crm');
	await core.versions.shareAsset(p, 'recordType:deal');
	await core.definitions.put(p, 'app', 'forecast', { name: 'Forecast' });
	await core.versions.useAsset(p, 'forecast', 'recordType:deal');
	await core.versions.publish(p, 'forecast');

	process.env.SHARABLE_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'sharable-cli-'));
	const fetchImpl: FetchLike = async (url, init) =>
		env.server.app.request(url.replace('http://sharable.test', ''), init);
	const creds = await login('http://sharable.test', 'cli@example.com', 'password-1234', fetchImpl);
	api = new Api(creds, fetchImpl);
});

afterAll(async () => {
	await env?.stop();
});

describe('sharable pull / push', () => {
	for (const app of ['crm', 'forecast']) {
		it(`round-trips ${app} without changes, then carries an edit`, async () => {
			const dir = await mkdtemp(join(tmpdir(), `sharable-${app}-`));
			const pulled = await pull(api, app, dir);
			expect(pulled.written).toBeGreaterThan(4);
			expect(await readFile(join(dir, 'sharable.yaml'), 'utf8')).toContain(`slug: ${app}`);

			expect(await push(api, dir)).toMatchObject({ app, changed: [], errors: [] });

			const view = app === 'crm' ? 'views/company-list.list.yaml' : 'views/forecast-deal-list.list.yaml';
			const before = await readFile(join(dir, view), 'utf8');
			await writeFile(join(dir, view), before.replace(/^label: .*$/m, 'label: Edited from the CLI'));
			const r = await push(api, dir);
			expect(r.errors).toEqual([]);
			expect(r.changed).toHaveLength(1);

			const again = await mkdtemp(join(tmpdir(), `sharable-${app}-again-`));
			await pull(api, app, again);
			expect(await readFile(join(again, view), 'utf8')).toContain('label: Edited from the CLI');
			expect(await push(api, again)).toMatchObject({ changed: [], errors: [] });
		});
	}

	it('refuses edits to read-only shared copies', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'sharable-shared-'));
		await pull(api, 'forecast', dir);
		const r = await push(api, dir);
		expect(r.errors).toEqual([]);
		await mkdir(join(dir, 'record-types'), { recursive: true });
		await writeFile(join(dir, 'record-types/deal.yaml'), 'name: deal\nlabel: Hacked\n');
		const bad = await push(api, dir);
		expect(bad.errors[0].message).toContain("'deal' is shared");
	});

	it('pulls a published version', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'sharable-v1-'));
		const r = await pull(api, 'crm', dir, { version: 1 });
		expect(r.version).toBe(1);
		expect(await readFile(join(dir, 'sharable.lock.yaml'), 'utf8')).toContain('appVersion: 1');
	});
});
