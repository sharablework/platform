// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * The organisation asset library (§8.7): workspaces of one organisation use each other's shared assets as pinned,
 * read-only copies; new versions from the owning workspace reach them, and their apps, as a publish there would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client; // admin of both workspaces
let wsA: string; // owns the CRM
let wsAId: string;
let wsB: string;
let org: string;
const A = (p = '') => `/api/admin/v1/w/${wsA}${p}`;
const B = (p = '') => `/api/admin/v1/w/${wsB}${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'ana@group.example', 'Ana Group');
	const me = (await ana.request('GET', '/api/me')).body.workspaces[0];
	wsA = me.slug;
	wsAId = me.id;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, wsA));
	const ben = await signUp(env, 'ben@group.example', 'Ben Branch');
	wsB = (await ben.request('GET', '/api/me')).body.workspaces[0].slug;
	await ok(ben.request('POST', `/api/admin/v1/w/${wsB}/members`, { email: 'ana@group.example', role: 'admin' }));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('organisation library', () => {
	it('groups workspaces whose admin is the same person', async () => {
		const made = await ok(ana.request('POST', A('/organisations'), { name: 'Acme Group' }));
		org = made.id;
		const both = await ok(ana.request('POST', A(`/organisations/${org}/workspaces`), { workspace: wsB }));
		expect(both.workspaces.map((w: any) => w.slug)).toEqual([wsA, wsB]);
		const stranger = await signUp(env, 'sam@else.example', 'Sam');
		const theirs = (await stranger.request('GET', '/api/me')).body.workspaces[0].slug;
		expect((await ana.request('POST', A(`/organisations/${org}/workspaces`), { workspace: theirs })).status).toBe(403);
	});

	it('puts a shared asset, with what it depends on, in the library', async () => {
		await ok(ana.request('POST', A('/assets/recordType:company/share')));
		const r = await ok(ana.request('POST', A('/organisations/publish'), { asset: 'recordType:company' }));
		expect(r.assets.sort()).toEqual(['recordType:company', 'table:company']);
		const lib = (await ok(ana.request('GET', B('/organisations')))).library;
		expect(lib).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ asset: 'recordType:company', version: '1.0.0', mine: false, label: 'Companies' }),
			]),
		);
	});

	it('imports it into another workspace as a read-only, pinned copy with its own data', async () => {
		const r = await ok(
			ana.request('POST', B('/organisations/import'), {
				organisation: org,
				workspace: wsAId,
				asset: 'recordType:company',
			}),
		);
		expect(r.imported).toEqual(['table:company', 'recordType:company']);
		const rt = await ok(ana.request('GET', B('/record-types/company')));
		expect(rt.definition.label).toBe('Company');
		const edit = await ana.request('PUT', B('/record-types/company'), { ...rt.definition, label: 'Firm' });
		expect(edit.status).toBe(403);
		expect(edit.body.detail).toContain("organisation's library");
		await ok(ana.request('PUT', B('/apps/accounts'), { name: 'Accounts' }));
		await ok(ana.request('POST', B('/apps/accounts/uses'), { asset: 'recordType:company' }));
		await ok(ana.request('POST', B('/apps/accounts/publish'), {}));
		const lock = (await ok(ana.request('GET', B('/apps/accounts/versions')))).items[0].assets;
		expect(lock['recordType:company']).toBe('1.0.0');
		expect((await ok(ana.request('GET', B('/records/company?count=true')))).total).toBe(0);
		expect((await ok(ana.request('GET', A('/records/company?count=true')))).total).toBeGreaterThan(0);
		const lib = (await ok(ana.request('GET', B('/organisations')))).library;
		expect(lib.find((x: any) => x.asset === 'recordType:company').imported).toBe('1.0.0');
	});

	it('brings the owner’s new versions in, and updates the apps that use them', async () => {
		const t = (await ok(ana.request('GET', A('/tables/company')))).definition;
		await ok(
			ana.request('PUT', A('/tables/company'), {
				...t,
				fields: [...t.fields, { name: 'tier', label: 'Tier', type: 'text' }],
			}),
		);
		const rt = (await ok(ana.request('GET', A('/record-types/company')))).definition;
		await ok(
			ana.request('PUT', A('/record-types/company'), {
				...rt,
				fields: [...rt.fields, { field: 'tier', visible: true }],
			}),
		);
		// The versions reach the other workspace one at a time, before its app's update (which waits a minute) runs:
		// the data type's arrival must still count on the table that arrived just before it.
		const imported = async (asset: string, version: string) => {
			for (let i = 0; i < 100; i++) {
				const lib = (await ok(ana.request('GET', B('/organisations')))).library;
				if (lib.find((x: any) => x.asset === asset)?.imported === version) return;
				await new Promise((r) => setTimeout(r, 50));
			}
			throw new Error(`${asset} ${version} never arrived`);
		};
		await ok(ana.request('POST', A('/assets/table:company/publish'), {}));
		await imported('table:company', '1.1.0');
		const pub = await ok(ana.request('POST', A('/assets/recordType:company/publish'), {}));
		expect(pub.version).toBe('1.1.0');
		await imported('recordType:company', '1.1.0');
		const notices = (await ok(ana.request('GET', B('/upgrades?app=accounts')))).items;
		expect(notices).toEqual([]);
		await env.runJobs();
		const there = (await ok(ana.request('GET', B('/record-types/company')))).definition;
		expect(there.fields.map((f: any) => f.field)).toContain('tier');
		const lib = (await ok(ana.request('GET', B('/organisations')))).library;
		expect(lib.find((x: any) => x.asset === 'recordType:company').imported).toBe('1.1.0');
		const versions = (await ok(ana.request('GET', B('/apps/accounts/versions')))).items;
		expect(versions[0].assets['recordType:company']).toBe('1.1.0');
	});
});
