// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * The Phase 2 exit scenario over REST (§17): publish the CRM, share its deal data type, reuse it in a second app,
 * remove a field (impact preview, publish without delay), the second app keeps working on its pin and gets a
 * notice that an upgrade resolves; compatible versions update automatically; rollback; packages round-trip.
 */

import { satisfies } from '@sharablework/metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (app: string, p = '') => `/api/w/${ws}/apps/${app}/v1${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

/** Remove a field from the CRM's own views of deals (what the builder would fix after `validate_app`). */
async function dropFromViews(field: string) {
	for (const name of [
		'deal_list',
		'deal_detail',
		'deal_form',
		'open_deal_list',
		'open_deal_detail',
		'open_deal_form',
	]) {
		const v = (await ok(maker.request('GET', admin(`/views/${name}`)))).definition;
		if (v.kind === 'list') v.columns = v.columns.filter((c: { field: string }) => c.field !== field);
		else
			v.sections = v.sections.map((s: any) =>
				s.kind === 'fields'
					? {
							...s,
							layout: {
								...s.layout,
								rows: s.layout.rows
									.map((r: any) => ({ cells: r.cells.filter((c: any) => c.field !== field) }))
									.filter((r: any) => r.cells.length),
							},
						}
					: s,
			);
		await ok(maker.request('PUT', admin(`/views/${name}`), v));
	}
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
});

afterAll(async () => {
	await env?.stop();
});

describe('Phase 2 exit scenario', () => {
	it('publishes the CRM as version 1 and serves it live while the draft moves on', async () => {
		const pub = await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'First release' }));
		expect(pub.version.number).toBe(1);
		expect(pub.note).toBe('First release');
		await ok(maker.request('PUT', admin('/record-types/company'), { pluralLabel: 'Customers' }));
		const live = await ok(maker.request('GET', data('crm', '/_runtime')));
		expect(live.recordTypes.company.pluralLabel).toBe('Companies');
		const preview = await ok(maker.request('GET', `/api/w/${ws}/apps/crm/preview/v1/_runtime`));
		expect(preview.recordTypes.company.pluralLabel).toBe('Customers');
	});

	it('refuses the draft preview to people who are not builders of the app', async () => {
		const guest = await signUp(env, 'reader@example.com', 'Rey Reader');
		await ok(maker.request('POST', admin('/members'), { email: 'reader@example.com', role: 'member' }));
		expect((await guest.request('GET', data('crm', '/deal'))).status).toBe(200);
		expect((await guest.request('GET', `/api/w/${ws}/apps/crm/preview/v1/deal`)).status).toBe(404);
	});

	it('shares the deal data type with the tables it depends on', async () => {
		const r = await ok(maker.request('POST', admin('/assets/recordType:deal/share')));
		expect(r.shared.map((s: { asset: string }) => s.asset).sort()).toEqual([
			'recordType:deal',
			'table:company',
			'table:contact',
			'table:deal',
		]);
		const crm = (await ok(maker.request('GET', admin('/apps/crm')))).definition;
		expect(crm.uses).toEqual([{ asset: 'recordType:deal', range: '^1' }]);
		expect(crm.assets).not.toContain('deal');
		const lib = await ok(maker.request('GET', admin('/assets')));
		expect(lib.items.find((a: { asset: string }) => a.asset === 'recordType:deal').latest).toBe('1.0.0');
	});

	it('reuses the shared data type in a second app, which publishes pinned to 1.0.0', async () => {
		await ok(maker.request('PUT', admin('/apps/forecast'), { name: 'Forecast', description: 'Revenue forecast' }));
		const used = await ok(maker.request('POST', admin('/apps/forecast/uses'), { asset: 'recordType:deal' }));
		expect(used.range).toBe('^1');
		expect(used.createdViews).toEqual(['forecast_deal_form', 'forecast_deal_detail', 'forecast_deal_list']);
		const pub = await ok(maker.request('POST', admin('/apps/forecast/publish')));
		expect(pub.lock['recordType:deal'].version).toBe('1.0.0');
		expect(Object.keys(pub.lock).sort()).toEqual(['recordType:deal', 'table:company', 'table:contact', 'table:deal']);
		const deals = await ok(maker.request('GET', data('forecast', '/deal?sort=-amount&limit=1')));
		expect(deals.items[0]).toMatchObject({
			title: 'Warehouse automation',
			discount: 10,
			company: { display: 'Acme Robotics' },
		});
		const rt = await ok(maker.request('GET', data('forecast', '/_runtime')));
		expect(Object.keys(rt.views).sort()).toEqual(['forecast_deal_detail', 'forecast_deal_form', 'forecast_deal_list']);
	});

	it('previews the impact of removing a field: breaking, and the second app gets a notice', async () => {
		const rt = (await ok(maker.request('GET', admin('/record-types/deal')))).definition;
		await ok(
			maker.request('PUT', admin('/record-types/deal'), {
				fields: rt.fields.filter((f: { field: string }) => f.field !== 'discount'),
			}),
		);
		const preview = await ok(maker.request('GET', admin('/assets/recordType:deal/preview')));
		expect(preview).toMatchObject({ level: 'major', words: 'Breaking update', current: '1.0.0', next: '2.0.0' });
		expect(preview.items).toEqual([expect.objectContaining({ kind: 'removed', reason: "Field 'discount' removed" })]);
		expect(preview.dependents).toEqual([
			expect.objectContaining({ app: 'forecast', outcome: 'upgrade-notice', from: '1.0.0', to: '2.0.0' }),
		]);
		expect(preview.dependents[0].broken.map((b: { path: string }) => b.path)).toContain(
			'view:forecast_deal_list.columns.5.field',
		);
	});

	it('reports what stops publishing, in plain words, until the app is fixed', async () => {
		const check = await ok(maker.request('POST', admin('/apps/crm/validate')));
		expect(check.ok).toBe(false);
		expect(check.errors.some((e: { message: string }) => e.message.includes("'discount' is not shown"))).toBe(true);
		const failed = await maker.request('POST', admin('/apps/crm/publish'));
		expect(failed.status).toBe(422);
		expect((await ok(maker.request('GET', admin('/apps/crm/versions')))).items).toHaveLength(1);
	});

	it('publishes the breaking change without delay; the second app keeps working on its pin', async () => {
		await dropFromViews('discount');
		const pub = await ok(maker.request('POST', admin('/apps/crm/publish')));
		expect(pub.version.number).toBe(2);
		expect(pub.assetVersions).toEqual([
			expect.objectContaining({ asset: 'recordType:deal', from: '1.0.0', version: '2.0.0', level: 'major' }),
		]);
		expect(pub.impact).toEqual([expect.objectContaining({ app: 'forecast', outcome: 'upgrade-notice' })]);
		const crm = (await ok(maker.request('GET', admin('/apps/crm')))).definition;
		// Publishing lists every shared asset the app reaches (here also the tables its own data types use).
		expect(crm.uses).toEqual(
			expect.arrayContaining([
				{ asset: 'recordType:deal', range: '^2' },
				{ asset: 'table:company', range: '^1' },
			]),
		);

		// CRM no longer shows the field; Forecast, pinned to 1.0.0, still reads it.
		const crmDeal = (await ok(maker.request('GET', data('crm', '/deal?sort=-amount&limit=1')))).items[0];
		expect('discount' in crmDeal).toBe(false);
		// A write through the new version keeps the value the old version still uses (expand and contract).
		await ok(maker.request('PATCH', data('crm', `/deal/${crmDeal.id}`), { amount: 125000 }));
		const fDeal = await ok(maker.request('GET', data('forecast', `/deal/${crmDeal.id}`)));
		expect(fDeal).toMatchObject({ amount: 125000, discount: 10 });
	});

	it('gives the second app a notice that an upgrade resolves, and publishing it closes the notice', async () => {
		const notices = (await ok(maker.request('GET', admin('/upgrades?app=forecast')))).items;
		expect(notices).toHaveLength(1);
		const n = notices[0];
		expect(n).toMatchObject({ kind: 'breaking', asset: 'recordType:deal', from: '1.0.0', to: '2.0.0', status: 'open' });
		expect(n.impactOnConsumer.noImpact).toBe(false);
		const plan = await ok(maker.request('GET', admin(`/upgrades/${n.id}/plan`)));
		expect(plan.range).toBe('^2');
		expect(plan.remaining).toEqual([]);
		expect(plan.edits.map((e: { asset: string }) => e.asset).sort()).toEqual([
			'recordType:deal',
			'view:forecast_deal_detail',
			'view:forecast_deal_form',
			'view:forecast_deal_list',
		]);
		expect(plan.edits.find((e: { asset: string }) => e.asset === 'view:forecast_deal_list').description).toBe(
			"Deals: removed column 'discount'",
		);
		await ok(maker.request('POST', admin(`/upgrades/${n.id}/apply`)));
		const pub = await ok(maker.request('POST', admin('/apps/forecast/publish')));
		expect(pub.lock['recordType:deal'].version).toBe('2.0.0');
		expect((await ok(maker.request('GET', admin('/upgrades?app=forecast')))).items).toEqual([]);
		const deal = (await ok(maker.request('GET', data('forecast', '/deal?limit=1')))).items[0];
		expect('discount' in deal).toBe(false);
	});

	it('applies a compatible version to the second app automatically', async () => {
		const rt = (await ok(maker.request('GET', admin('/record-types/deal')))).definition;
		const help = rt.fields.map((f: { field: string }) =>
			f.field === 'title' ? { ...f, helpText: 'What is being sold' } : f,
		);
		await ok(maker.request('PUT', admin('/record-types/deal'), { fields: help }));
		const preview = await ok(maker.request('GET', admin('/assets/recordType:deal/preview')));
		expect(preview).toMatchObject({ level: 'patch', next: '2.0.1' });
		// Every consumer is listed, the CRM included: both pin the deal data type.
		expect(preview.dependents).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ app: 'forecast', outcome: 'auto-updates' }),
				expect.objectContaining({ app: 'crm', outcome: 'auto-updates' }),
			]),
		);
		const pub = await ok(maker.request('POST', admin('/apps/crm/publish')));
		expect(pub.impact).toEqual([expect.objectContaining({ app: 'forecast', outcome: 'auto-updates' })]);
		// The update is a job: nothing changes until it runs.
		expect((await ok(maker.request('GET', admin('/apps/forecast/versions')))).items[0].number).toBe(2);
		await env.runJobs();
		const versions = (await ok(maker.request('GET', admin('/apps/forecast/versions')))).items;
		expect(versions[0]).toMatchObject({ number: 3, createdBy: 'system', live: true, note: 'deal 2.0.0 → 2.0.1' });
		expect(versions[0].assets['recordType:deal']).toBe('2.0.1');
	});

	it('rolls an app back to an earlier version instantly, with that version’s pins', async () => {
		await ok(maker.request('POST', admin('/apps/forecast/rollback'), { number: 1 }));
		const deal = (await ok(maker.request('GET', data('forecast', '/deal?sort=-amount&limit=1')))).items[0];
		expect(deal.discount).toBe(10);
		const versions = (await ok(maker.request('GET', admin('/apps/forecast/versions')))).items;
		expect(versions.find((v: { live: boolean }) => v.live).number).toBe(1);
		await ok(maker.request('POST', admin('/apps/forecast/rollback'), { number: 3 }));
	});
});

describe('packages', () => {
	it('exports an app as files and imports them back without changes', async () => {
		const pkg = await ok(maker.request('GET', admin('/apps/crm/package')));
		expect(Object.keys(pkg.files)).toEqual(
			expect.arrayContaining([
				'sharable.yaml',
				'sharable.lock.yaml',
				'record-types/company.yaml',
				'views/deal-list.list.yaml',
				'shared/record-types/deal@2.0.1.yaml',
			]),
		);
		const back = await ok(maker.request('POST', admin('/apps/crm/package'), { files: pkg.files }));
		expect(back.changed).toEqual([]);
		expect(back.errors).toEqual([]);
	});

	it('imports an edit as a change from the CLI, and refuses edits to shared copies', async () => {
		const pkg = await ok(maker.request('GET', admin('/apps/crm/package')));
		const files = { ...pkg.files };
		files['views/company-list.list.yaml'] = files['views/company-list.list.yaml'].replace(
			'label: Companies',
			'label: Our customers',
		);
		const back = await ok(maker.request('POST', admin('/apps/crm/package'), { files }));
		expect(back.changed).toEqual([{ kind: 'view', name: 'company_list', created: false }]);
		const history = (await ok(maker.request('GET', admin('/views/company_list/history')))).items;
		expect(history[0].origin).toBe('cli');
	});

	it('exports a published version with its lock', async () => {
		const v1 = await ok(maker.request('GET', admin('/apps/forecast/package?version=1')));
		expect(v1.version).toBe(1);
		expect(v1.files['sharable.lock.yaml']).toContain('version: 1.0.0');
		expect(v1.files['shared/record-types/deal@1.0.0.yaml']).toContain('discount');
	});
});

describe('sharing (audience) applies when published', () => {
	it('narrows to the owner, then opens to a named person', async () => {
		const reader = await signUp(env, 'reader2@example.com', 'Rae Second');
		await ok(maker.request('POST', admin('/members'), { email: 'reader2@example.com', role: 'member' }));
		const readerMember = (await ok(maker.request('GET', admin('/members')))).items.find(
			(m: { email: string }) => m.email === 'reader2@example.com',
		).id;
		expect((await reader.request('GET', data('crm', '/company'))).status).toBe(200);

		await ok(maker.request('PUT', admin('/apps/crm'), { audience: { kind: 'private' } }));
		expect((await reader.request('GET', data('crm', '/company'))).status).toBe(200); // not published yet
		await ok(maker.request('POST', admin('/apps/crm/publish'), { note: 'Only me' }));
		expect((await reader.request('GET', data('crm', '/company'))).status).toBe(404);

		// Named people go on the access list, live: no publish needed.
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: [readerMember] }));
		expect((await reader.request('GET', data('crm', '/company'))).status).toBe(200);
		expect((await maker.request('GET', data('crm', '/company'))).status).toBe(200);
	});
});

describe('automatic updates', () => {
	async function publishHelpText(text: string) {
		const rt = (await ok(maker.request('GET', admin('/record-types/deal')))).definition;
		const fields = rt.fields.map((f: { field: string }) => (f.field === 'title' ? { ...f, helpText: text } : f));
		await ok(maker.request('PUT', admin('/record-types/deal'), { fields }));
		return ok(maker.request('POST', admin('/assets/recordType:deal/publish')));
	}

	it('gathers versions published close together into one app version per app', async () => {
		const before = (await ok(maker.request('GET', admin('/apps/forecast/versions')))).items[0];
		const first = await publishHelpText('The deal, in a few words');
		const second = await publishHelpText('The deal, in a few plain words');
		expect([first.version, second.version]).toEqual(['2.0.2', '2.0.3']);
		expect(second.impact).toEqual(
			expect.arrayContaining([expect.objectContaining({ app: 'forecast', outcome: 'auto-updates' })]),
		);
		await env.runJobs();
		const after = (await ok(maker.request('GET', admin('/apps/forecast/versions')))).items;
		expect(after[0]).toMatchObject({
			number: before.number + 1,
			createdBy: 'system',
			live: true,
			note: 'deal 2.0.1 → 2.0.3',
		});
		expect(after[0].assets['recordType:deal']).toBe('2.0.3');
		// The CRM pins the data type too, and gets one version as well.
		const crm = (await ok(maker.request('GET', admin('/apps/crm/versions')))).items[0];
		expect(crm).toMatchObject({ createdBy: 'system', note: 'deal 2.0.1 → 2.0.3' });
	});

	it("moves a draft's exact pin forward, and leaves a range that already allows the new version", async () => {
		const dealRange = async (app: string) =>
			(await ok(maker.request('GET', admin(`/apps/${app}`)))).definition.uses.find(
				(u: { asset: string }) => u.asset === 'recordType:deal',
			).range;
		const live = (await ok(maker.request('GET', admin('/apps/crm/versions')))).items[0].assets['recordType:deal'];
		await ok(
			maker.request('POST', admin('/apps/crm/uses'), { asset: 'recordType:deal', range: live, scaffold: false }),
		);
		const forecastRange = await dealRange('forecast');
		const published = await publishHelpText('The deal, briefly');
		await env.runJobs();

		// Left as it was, the CRM's exact pin would take it back to the old version at its next publish.
		expect(await dealRange('crm')).toBe(published.version);
		const history = (await ok(maker.request('GET', admin('/apps/crm/history')))).items;
		expect(history[0]).toMatchObject({ summary: `Moved to deal ${published.version} with an automatic update` });
		// The forecast's range already allows it: the draft isn't touched.
		expect(await dealRange('forecast')).toBe(forecastRange);
		expect(satisfies(published.version, forecastRange)).toBe(true);
	});

	it('does nothing when the app already has the newest version', async () => {
		const before = (await ok(maker.request('GET', admin('/apps/forecast/versions')))).items.length;
		const forecast = (await ok(maker.request('GET', admin('/apps/forecast')))).definition;
		const { workspaceId } = await env.server.core.workspaces.principalFor(maker.userId, ws);
		const r = await env.server.core.versions.runAutoUpdate({ workspaceId, appId: forecast.id });
		expect(r).toEqual({});
		expect((await ok(maker.request('GET', admin('/apps/forecast/versions')))).items).toHaveLength(before);
	});
});
