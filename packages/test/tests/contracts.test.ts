// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * App contract versions (§14.3): each publish gets a contract semver; a breaking change raises the major; clients
 * that send `Sharable-Contract: <previous major>` keep the previous contract for 90 days (extendable to a year),
 * with Deprecation and Sunset headers; after that, or for other majors, a 410 names the current contract.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok(p: Promise<{ status: number; body: any; headers?: Headers }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
const publish = (note: string) => ok(ana.request('POST', admin('/apps/crm/publish'), { note }));

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'contracts@example.com', 'Cora Contract');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('app contract versions', () => {
	it('versions the contract on each publish: first, additions, then nothing new', async () => {
		expect((await publish('First')).contract).toMatchObject({ version: '1.0.0' });
		const t = (await ok(ana.request('GET', admin('/tables/deal')))).definition;
		await ok(
			ana.request('PUT', admin('/tables/deal'), {
				...t,
				fields: [...t.fields, { name: 'region', label: 'Region', type: 'text' }],
			}),
		);
		const rt = (await ok(ana.request('GET', admin('/record-types/deal')))).definition;
		await ok(
			ana.request('PUT', admin('/record-types/deal'), {
				...rt,
				fields: [...rt.fields, { field: 'region', visible: true }],
			}),
		);
		const minor = (await publish('Region')).contract;
		expect(minor).toMatchObject({ version: '1.1.0', level: 'minor', breaking: [] });
		expect(minor.added).toContain("'deal.region'");
		expect((await publish('Same again')).contract).toMatchObject({ version: '1.1.1', level: 'patch' });
	});

	it('raises the major on a breaking change, and keeps serving the previous one', async () => {
		const rt = (await ok(ana.request('GET', admin('/record-types/deal')))).definition;
		await ok(
			ana.request('PUT', admin('/record-types/deal'), {
				...rt,
				fields: rt.fields.filter((f: any) => f.field !== 'region'),
			}),
		);
		const major = (await publish('No more regions')).contract;
		expect(major).toMatchObject({ version: '2.0.0', level: 'major' });
		expect(major.breaking).toContain("'deal.region' is gone");
		const days = (Date.parse(major.previousUntil) - Date.now()) / 86_400_000;
		expect(days).toBeGreaterThan(89);
		expect(days).toBeLessThan(91);

		const now = await ana.request('GET', data('/deal?limit=1'));
		expect(now.headers.get('sharable-contract')).toBe('2.0.0');
		expect(now.headers.get('sunset')).toBeNull();
		expect(now.body.items[0]).not.toHaveProperty('region');

		const old = await ana.request('GET', data('/deal?limit=1'), undefined, { 'sharable-contract': '1' });
		expect(old.status).toBe(200);
		expect(old.headers.get('sharable-contract')).toBe('1.1.1');
		expect(old.headers.get('deprecation')).toMatch(/^@\d+$/);
		expect(Date.parse(old.headers.get('sunset') ?? '')).toBeGreaterThan(Date.now());
		expect(old.body.items[0]).toHaveProperty('region');

		const other = await ana.request('GET', data('/deal'), undefined, { 'sharable-contract': '7' });
		expect(other.status).toBe(410);
		expect(other.body.detail).toContain('Sharable-Contract: 2');

		expect(await ok(ana.request('GET', admin('/apps/crm/contracts')))).toMatchObject({
			current: '2.0.0',
			previous: { version: '1.1.1' },
		});
	});

	it('lets the owner keep the old contract up to a year, then stops serving it', async () => {
		const later = new Date(Date.now() + 200 * 86_400_000).toISOString();
		expect((await ok(ana.request('POST', admin('/apps/crm/contracts/extend'), { until: later }))).sunsetAt).toBe(later);
		const tooLate = new Date(Date.now() + 400 * 86_400_000).toISOString();
		expect((await ana.request('POST', admin('/apps/crm/contracts/extend'), { until: tooLate })).status).toBe(422);
		await env.server.core.db.systemWrite('test').run((tx) =>
			tx
				.updateTable('app_contract_sunsets')
				.set({ sunset_at: new Date(Date.now() - 1000) })
				.execute(),
		);
		const ended = await ana.request('GET', data('/deal'), undefined, { 'sharable-contract': '1' });
		expect(ended.status).toBe(410);
		expect(ended.body.detail).toContain('ended');
		expect(ended.body.detail).toContain('2.0.0');
	});
});
