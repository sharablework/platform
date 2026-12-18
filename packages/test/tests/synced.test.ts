// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Synced tables (§5.3, §13.1) against a fake Salesforce org: install objects as synced, copy them in a first full
 * read, then copy only what changed, archive what was deleted, and pause when the sign-in ends.
 */
import { connectorsPort } from '@sharablework/api/connectors';
import { salesforceConnector } from '@sharablework/connector-salesforce';
import { fakeSalesforce } from '@sharablework/connector-salesforce/fake';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
let workspaceId: string;
const org = fakeSalesforce();
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const preview = (p = '') => `/api/w/${ws}/apps/sales/preview/v1${p}`;
let connection: string;

const tableId = async (name: string) =>
	(await maker.request('GET', admin(`/tables/${name}`))).body.definition.id as string;

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			connectors: connectorsPort(
				new Map([
					[
						'salesforce',
						{
							connector: salesforceConnector({ clientId: 'c', clientSecret: 's', loginUrl: 'https://login.fake' }),
							fetch: org.fetch,
						},
					],
				]),
			),
		},
	});
	maker = await signUp(env, 'seller@example.com', 'Sal Esperson');
	const me = (await maker.request('GET', '/api/me')).body.workspaces[0];
	ws = me.slug;
	workspaceId = me.id;
	const start = await maker.request('POST', admin('/connections/start'), { connector: 'salesforce', returnTo: '/' });
	const state = new URL(start.body.url).searchParams.get('state') as string;
	await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
	connection = (await maker.request('GET', admin('/connections'))).body.items[0].id;
});

afterAll(async () => {
	await env?.stop();
});

describe('synced tables', () => {
	it('installs objects as synced and copies them in a first full read', async () => {
		const acct = await maker.request('POST', admin(`/connections/${connection}/install`), {
			object: 'Account',
			storage: 'synced',
		});
		expect(acct.status).toBe(201);
		expect(acct.body).toMatchObject({ table: 'account', storage: 'synced' });
		const opp = await maker.request('POST', admin(`/connections/${connection}/install`), {
			object: 'Opportunity',
			storage: 'synced',
		});
		expect(opp.body).toMatchObject({ table: 'opportunity', storage: 'synced' });
		const table = (await maker.request('GET', admin('/tables/opportunity'))).body.definition;
		expect(table).toMatchObject({
			storage: 'synced',
			sync: { schedule: { everyMinutes: 15 }, deletionStrategy: 'archive' },
		});
		// Copied fields filter like native ones, whatever the vendor allows.
		expect(table.fields.find((f: any) => f.name === 'amount').capabilities.filter).toContain('between');
		await env.runJobs();
		const status = await maker.request('GET', admin('/tables/opportunity/sync'));
		expect(status.status).toBe(200);
		expect(status.body).toMatchObject({
			status: 'healthy',
			state: 'Up to date',
			records: 5,
			schedule: 'Every 15 minutes',
		});
		expect(status.body.runs[0]).toMatchObject({ status: 'completed', full: true, counts: { received: 5, created: 5 } });
		await maker.request('PUT', admin('/apps/sales'), { name: 'Sales', assets: ['opportunity', 'account'] });
	});

	it('reads from the copy: vendor ids, links with titles, sums in Postgres', async () => {
		const queries = org.queries.length;
		const all = await maker.request('GET', preview('/opportunity?count=true&totals=sum:amount'));
		expect(all.status).toBe(200);
		expect(all.body.total).toBe(5);
		expect(all.body.totals['sum:amount']).toBe(170_000);
		const pilot = all.body.items.find((r: any) => r.name === 'Pilot');
		expect(pilot.id).toBe('006C');
		expect(pilot.account).toEqual({ id: '001B', display: 'Bolt' });
		// A filter Salesforce couldn't run is fine on the copy.
		const f = encodeURIComponent(JSON.stringify({ field: 'amount', op: 'between', value: [10_000, 50_000] }));
		const mid = await maker.request('GET', preview(`/opportunity?filter=${f}`));
		expect(mid.body.items.map((r: any) => r.name).sort()).toEqual(['Licences', "O'Brien's renewal", 'Shop fit-out']);
		expect(org.queries.length).toBe(queries);
	});

	it('copies only what changed, and archives what was deleted', async () => {
		// After-hooks hear about every change the sync makes (§9.3, origin sync).
		const heard: string[] = [];
		const streams = env.server.core.streams;
		const forward = streams.onChanges;
		streams.onChanges = async (w, e, t, ids) => {
			heard.push(...ids);
			await forward?.(w, e, t, ids);
		};
		const pilot = org.org.rows.Opportunity.find((r) => r.Id === '006C');
		Object.assign(pilot ?? {}, { Amount: 9_500, SystemModstamp: new Date().toISOString().replace('Z', '+0000') });
		const run = await env.server.core.streams.run(workspaceId, 'production', await tableId('opportunity'), {
			trigger: 'manual',
			startedBy: 'test',
		});
		expect(run).toMatchObject({ status: 'completed', full: false, counts: { received: 1, updated: 1, created: 0 } });
		const one = await maker.request('GET', preview('/opportunity/006C'));
		expect(one.body).toMatchObject({ amount: 9_500, version: 2 });
		expect(heard).toHaveLength(1);
		streams.onChanges = forward;
		// In the record's history like any change, from the sync: what hooks and events fire from.
		const history = (await maker.request('GET', preview('/opportunity/006C/history'))).body.items;
		expect(history[0]).toMatchObject({
			operation: 'update',
			origin: 'sync',
			channel: 'pipeline',
			principal: 'sync:salesforce',
			changed: expect.arrayContaining(['amount', 'system_modstamp']),
			before: { amount: 8_000 },
			after: { amount: 9_500 },
		});
		expect(history.at(-1)).toMatchObject({ operation: 'create', origin: 'sync' });

		// A deletion shows up once a minute has passed since the last sync's deletion check.
		org.org.rows.Opportunity.splice(
			org.org.rows.Opportunity.findIndex((r) => r.Id === '006A'),
			1,
		);
		org.org.deleted.push({ id: '006A', object: 'Opportunity', at: new Date().toISOString() });
		await env.server.core.db.systemWrite('test').run(async (tx) => {
			const s = await tx
				.selectFrom('streams')
				.select('cursor')
				.where('workspace_id', '=', workspaceId)
				.where('table_id', '=', await tableId('opportunity'))
				.executeTakeFirstOrThrow();
			const c = JSON.parse(Buffer.from(s.cursor ?? '', 'base64url').toString('utf8'));
			c.d = new Date(Date.now() - 5 * 60_000).toISOString();
			await tx
				.updateTable('streams')
				.set({ cursor: Buffer.from(JSON.stringify(c)).toString('base64url') })
				.where('workspace_id', '=', workspaceId)
				.where('table_id', '=', await tableId('opportunity'))
				.execute();
		});
		const del = await env.server.core.streams.run(workspaceId, 'production', await tableId('opportunity'), {
			trigger: 'manual',
			startedBy: 'test',
		});
		expect(del?.counts).toMatchObject({ deleted: 1, received: 0 });
		const left = await maker.request('GET', preview('/opportunity?count=true'));
		expect(left.body.total).toBe(4);
		const removed = (await maker.request('GET', preview('/opportunity/006A/history'))).body.items;
		expect(removed[0]).toMatchObject({ operation: 'delete', origin: 'sync' });

		// A full read again (e.g. after a cursor expired) sweeps what it didn't see, and changes nothing else.
		const full = await env.server.core.streams.run(workspaceId, 'production', await tableId('opportunity'), {
			trigger: 'manual',
			startedBy: 'test',
			full: true,
		});
		expect(full).toMatchObject({ full: true, counts: { received: 4, unchanged: 4, deleted: 0 } });
	});

	it('runs when due on its schedule, and not before', async () => {
		const now = new Date();
		expect(await env.server.core.streams.tick(now)).toBe(0);
		expect(await env.server.core.streams.tick(new Date(now.getTime() + 16 * 60_000))).toBe(2);
		await env.runJobs();
	});

	it('pauses when the sign-in ends, and resumes once connected again', async () => {
		await env.server.core.db
			.systemWrite('test')
			.run((tx) => tx.updateTable('connections').set({ status: 'needs_reconnect' }).execute());
		const run = await env.server.core.streams.run(workspaceId, 'production', await tableId('account'), {
			trigger: 'manual',
			startedBy: 'test',
		});
		expect(run).toMatchObject({ status: 'failed', error: { code: 'AUTH_EXPIRED' } });
		let status = await maker.request('GET', admin('/tables/account/sync'));
		expect(status.body).toMatchObject({
			status: 'auto_paused',
			state: 'Paused until the connection is connected again',
		});
		// Nothing runs while paused, however late it is.
		const later = new Date(Date.now() + 120 * 60_000);
		// Nor does the other table on the same connection.
		expect(await env.server.core.streams.tick(later)).toBe(0);
		await env.runJobs();
		await env.server.core.db
			.systemWrite('test')
			.run((tx) => tx.updateTable('connections').set({ status: 'active' }).execute());
		expect(await env.server.core.streams.tick(later)).toBe(2);
		await env.runJobs();
		status = await maker.request('GET', admin('/tables/account/sync'));
		expect(status.body).toMatchObject({ status: 'healthy' });
	});

	it('writes through to Salesforce, then into the copy: the Support Desk', async () => {
		const install = await maker.request('POST', admin(`/connections/${connection}/install`), {
			object: 'Case',
			storage: 'synced',
		});
		expect(install.body).toMatchObject({ table: 'case', storage: 'synced' });
		await env.runJobs();
		const base = (await maker.request('GET', admin('/record-types/case'))).body.definition;
		const put = await maker.request('PUT', admin('/record-types/support_case'), {
			...base,
			name: 'support_case',
			label: 'Support Case',
			pluralLabel: 'Support Cases',
			operations: { create: true, read: true, update: true, delete: true },
			scope: { field: 'type', op: 'eq', value: 'Support' },
			validations: [
				{
					rule: "status != 'Closed' || (resolution != null && size(resolution) > 0)",
					message: 'Add a resolution before closing the case.',
					fields: ['resolution'],
				},
			],
		});
		expect([200, 201]).toContain(put.status);
		await maker.request('PUT', admin('/apps/support'), { name: 'Support', assets: ['support_case', 'account'] });
		const desk = (p = '') => `/api/w/${ws}/apps/support/preview/v1${p}`;
		expect((await maker.request('GET', desk('/support_case?count=true'))).body.total).toBe(2);

		// A new case: to Salesforce first (stamped with the scope), then the copy, with what Salesforce worked out.
		const made = await maker.request('POST', desk('/support_case'), {
			subject: 'Screen flickers',
			priority: 'Low',
			account: '001B',
		});
		expect(made.status).toBe(201);
		expect(made.body).toMatchObject({
			subject: 'Screen flickers',
			status: 'New',
			account: { id: '001B', display: 'Bolt' },
			version: 1,
		});
		expect(made.body.case_number).toMatch(/^0000\d+$/);
		const id = made.body.id;
		const inSalesforce = org.org.rows.Case.find((r) => r.Id === id);
		expect(inSalesforce).toMatchObject({ Subject: 'Screen flickers', Type: 'Support', Priority: 'Low' });

		// The app's own rule first: Salesforce never sees a change that breaks it.
		const early = await maker.request('PATCH', desk(`/support_case/${id}`), { status: 'Closed' });
		expect(early.status).toBe(422);
		expect(JSON.stringify(early.body)).toMatch(/Add a resolution/);
		expect(inSalesforce?.Status).toBe('New');
		// Salesforce's own rules answer on the field they name, and the copy keeps what Salesforce has.
		const refused = await maker.request('PATCH', desk(`/support_case/${id}`), { status: 'Escalated' });
		expect(refused.status).toBe(422);
		expect(JSON.stringify(refused.body)).toMatch(/Escalated cases must be High priority/);
		expect(JSON.stringify(refused.body)).toMatch(/priority/);
		expect((await maker.request('GET', desk(`/support_case/${id}`))).body).toMatchObject({ status: 'New', version: 1 });

		const closed = await maker.request('PATCH', desk(`/support_case/${id}`), {
			status: 'Closed',
			resolution: 'Updated the display driver.',
		});
		expect(closed.status).toBe(200);
		expect(closed.body).toMatchObject({ status: 'Closed', is_closed: true, version: 2 });
		expect(inSalesforce).toMatchObject({ Status: 'Closed', Resolution__c: 'Updated the display driver.' });
		const history = await maker.request('GET', desk(`/support_case/${id}/history`));
		expect(history.body.items.map((h: any) => h.operation).sort()).toEqual(['create', 'update']);

		// A preview of a change (Proposals) never reaches Salesforce.
		const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
		const preview = await env.server.core.records.preview(
			p,
			'update',
			'support_case',
			id,
			{ subject: 'Changed?' },
			{
				app: 'support',
				draft: true,
			},
		);
		expect(preview.after).toMatchObject({ subject: 'Changed?' });
		expect(inSalesforce?.Subject).toBe('Screen flickers');

		// The next sync finds the copy already right.
		const run = await env.server.core.streams.run(workspaceId, 'production', await tableId('case'), {
			trigger: 'manual',
			startedBy: 'test',
		});
		expect(run?.counts).toMatchObject({ received: 1, unchanged: 1, updated: 0, created: 0 });

		// Deleted in Salesforce first; the copy is archived.
		expect((await maker.request('DELETE', desk(`/support_case/${id}`))).status).toBe(204);
		expect(org.org.rows.Case.some((r) => r.Id === id)).toBe(false);
		expect((await maker.request('GET', desk(`/support_case/${id}`))).status).toBe(404);
	});

	it('notices fields changed in Salesforce: deleted ones are kept, unavailable; new ones added (§8.12)', async () => {
		const d = org.org.describes.Opportunity;
		const before = d.fields.map((f) => ({ ...f }));
		// In Salesforce: Next step deleted, Probability turned into a number, Region added.
		d.fields = d.fields.filter((f) => f.name !== 'Next_Step__c');
		for (const r of org.org.rows.Opportunity) delete r.Next_Step__c;
		const prob = d.fields.find((f) => f.name === 'Probability');
		if (prob) prob.type = 'double';
		d.fields.push({ ...(prob as any), name: 'Region__c', label: 'Region', type: 'string', length: 40 });

		const r = await maker.request('POST', admin('/tables/opportunity/refresh'));
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({
			breaking: true,
			drift: { added: ['Region'], removed: ['Next step'], retyped: ['Probability'] },
			notified: ['sales'],
		});
		const table = (await maker.request('GET', admin('/tables/opportunity'))).body.definition;
		const field = (n: string) => table.fields.find((f: any) => f.name === n);
		expect(field('next_step').source.unavailable.reason).toBe('Deleted in Salesforce');
		expect(field('probability').source.unavailable.reason).toBe('Its type changed in Salesforce');
		expect(field('probability_2')).toMatchObject({ type: 'number', label: 'Probability' });
		expect(field('region')).toMatchObject({ type: 'text' });

		// Syncing still works: it no longer asks Salesforce for what's gone.
		const run = await env.server.core.streams.run(workspaceId, 'production', await tableId('opportunity'), {
			trigger: 'manual',
			startedBy: 'test',
			full: true,
		});
		expect(run?.status).toBe('completed');
		// It reads as empty, and a change that still sends it works: the value is left out.
		const one = await maker.request('GET', preview('/opportunity/006C'));
		expect(one.body.next_step).toBeNull();
		const changed = await maker.request('PATCH', preview('/opportunity/006C'), { next_step: 'Call', amount: 9_900 });
		expect(changed.status).toBe(200);
		expect(org.org.rows.Opportunity.find((x) => x.Id === '006C')).toMatchObject({ Amount: 9_900 });

		// The app hears about it, with what it uses.
		const notices = (await maker.request('GET', admin('/upgrades?app=sales'))).body.items;
		const drift = notices.find((n: any) => n.kind === 'source_drift');
		expect(drift).toMatchObject({ asset: 'table:opportunity', impactOnConsumer: { system: 'Salesforce' } });
		expect(drift.impactOnConsumer.broken).toEqual(expect.arrayContaining([expect.stringContaining('Next step')]));

		// Back in Salesforce: available again.
		d.fields = before;
		const back = await maker.request('POST', admin('/tables/opportunity/refresh'));
		expect(back.body.drift).toMatchObject({ restored: expect.arrayContaining(['Next step', 'Probability']) });
		const again = (await maker.request('GET', admin('/tables/opportunity'))).body.definition;
		expect(again.fields.find((f: any) => f.name === 'next_step').source.unavailable).toBeUndefined();
	});

	it('only builders sync, and only synced tables', async () => {
		const live = await maker.request('POST', admin('/tables/opportunity/sync'));
		expect(live.status).toBe(202);
		const notSynced = await maker.request('PUT', admin('/tables/note'), {
			label: 'Note',
			pluralLabel: 'Notes',
			storage: 'native',
			fields: [{ name: 'text', label: 'Text', type: 'text' }],
		});
		expect([200, 201]).toContain(notSynced.status);
		const r = await maker.request('POST', admin('/tables/note/sync'));
		expect(r.status).toBe(422);
	});
});
