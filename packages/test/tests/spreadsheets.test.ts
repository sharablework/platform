// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Starting from a spreadsheet (§10.9): a Google Sheets tab copied into Sharable and kept in sync, and an Airtable
 * table read live, both through the same connections, catalog and records API as Salesforce.
 */
import { connectorsPort } from '@sharablework/api/connectors';
import { airtableConnector } from '@sharablework/connector-airtable';
import { fakeAirtable } from '@sharablework/connector-airtable/fake';
import { googleSheetsConnector } from '@sharablework/connector-google-sheets';
import { fakeGoogleSheets } from '@sharablework/connector-google-sheets/fake';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
let workspaceId: string;
const google = fakeGoogleSheets();
const airtable = fakeAirtable();
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const app = (p = '') => `/api/w/${ws}/apps/club/preview/v1${p}`;

async function connect(connector: string): Promise<string> {
	const start = await maker.request('POST', admin('/connections/start'), { connector, returnTo: '/' });
	expect(start.status).toBe(200);
	const state = new URL(start.body.url).searchParams.get('state') as string;
	const back = await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
	return new URL(back.headers.get('location') ?? '', 'http://x').searchParams.get('connected') as string;
}

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			connectors: connectorsPort(
				new Map([
					[
						'google-sheets',
						{ connector: googleSheetsConnector({ clientId: 'c', clientSecret: 's' }), fetch: google.fetch },
					],
					['airtable', { connector: airtableConnector({ clientId: 'c', clientSecret: 's' }), fetch: airtable.fetch }],
				]),
			),
		},
	});
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	const me = (await maker.request('GET', '/api/me')).body.workspaces[0];
	ws = me.slug;
	workspaceId = me.id;
});

afterAll(async () => {
	await env?.stop();
});

describe('Google Sheets', () => {
	it('copies a tab into Sharable, with types from its values, and keeps it in sync', async () => {
		const conn = await connect('google-sheets');
		expect(conn).toMatch(/^con_/);
		const list = (await maker.request('GET', admin('/connections'))).body.items;
		expect(list[0]).toMatchObject({ connector: 'google-sheets', account: 'ada@acme.example' });
		const objects = (await maker.request('GET', admin(`/connections/${conn}/catalog`))).body.objects;
		expect(objects.map((o: any) => o.label)).toContain('Customers – Customers');
		const r = await maker.request('POST', admin(`/connections/${conn}/install`), {
			object: 'sheetCustomers/0',
			name: 'customers',
			label: 'Customer',
			storage: 'synced',
		});
		expect(r.status, JSON.stringify(r.body)).toBe(201);
		const table = (await maker.request('GET', admin('/tables/customers'))).body.definition;
		const type = (n: string) => table.fields.find((f: any) => f.name === n).type;
		expect([type('email'), type('seats'), type('signed_up')]).toEqual(['email', 'number', 'date']);
		// Emails are personal: the usual detection runs on spreadsheet columns too.
		expect(table.fields.find((f: any) => f.name === 'email').classification.labels).toContain('pii');
		await maker.request('PUT', admin('/apps/club'), { name: 'Club', assets: ['customers'] });
		await env.runJobs();
		const rows = (await maker.request('GET', app('/customers?sort=-seats'))).body.items;
		expect(rows.map((x: any) => [x.name, x.seats])).toEqual([
			['Chen Li', 40],
			['Ada Park', 12],
			['Dee Ng', 5],
			['Ben Ortiz', 1],
		]);
	});

	it('adds and changes rows in the sheet from the app', async () => {
		const made = await maker.request('POST', app('/customers'), {
			name: 'Eve Ruiz',
			email: 'eve@echo.example',
			seats: 3,
		});
		expect(made.status).toBe(201);
		expect(google.files[0].sheets[0].rows.at(-1)?.slice(0, 2)).toEqual(['Eve Ruiz', 'eve@echo.example']);
		const changed = await maker.request('PATCH', app(`/customers/${made.body.id}`), { seats: 4 });
		expect(changed.status).toBe(200);
		expect(google.files[0].sheets[0].rows.at(-1)?.[3]).toBe('4');
		// Rows can't be deleted from here: that would renumber the rows below.
		expect((await maker.request('DELETE', app(`/customers/${made.body.id}`))).status).toBe(403);
	});

	it('picks up a change made in the sheet on the next sync', async () => {
		google.edit('sheetCustomers', 2, 3, '2');
		const tableId = (await maker.request('GET', admin('/tables/customers'))).body.definition.id;
		const run = await env.server.core.streams.run(workspaceId, 'production', tableId, {
			trigger: 'manual',
			startedBy: 'test',
		});
		expect(run?.status).toBe('completed');
		const ben = (await maker.request('GET', app('/customers'))).body.items.find((x: any) => x.name === 'Ben Ortiz');
		expect(ben.seats).toBe(2);
	});
});

describe('Airtable', () => {
	it('reads a table live, with its filters pushed down and its links', async () => {
		const conn = await connect('airtable');
		const objects = (await maker.request('GET', admin(`/connections/${conn}/catalog`))).body.objects;
		expect(objects.map((o: any) => o.name)).toEqual(['appStudio/tblMembers', 'appStudio/tblClasses']);
		await maker.request('POST', admin(`/connections/${conn}/install`), {
			object: 'appStudio/tblClasses',
			name: 'classes',
		});
		const r = await maker.request('POST', admin(`/connections/${conn}/install`), {
			object: 'appStudio/tblMembers',
			name: 'members',
		});
		expect(r.status).toBe(201);
		const table = (await maker.request('GET', admin('/tables/members'))).body.definition;
		expect(table.storage).toBe('live');
		expect(table.fields.find((f: any) => f.name === 'classes')).toMatchObject({
			type: 'reference',
			reference: { targets: ['classes'] },
		});
		await maker.request('PUT', admin('/apps/club'), { name: 'Club', assets: ['customers', 'members', 'classes'] });
		const filter = encodeURIComponent(JSON.stringify({ field: 'plan', op: 'eq', value: 'Monthly' }));
		const monthly = (await maker.request('GET', app(`/members?filter=${filter}`))).body.items;
		expect(monthly.map((m: any) => m.name).sort()).toEqual(['Ada Park', 'Dee Ng']);
		const ada = monthly.find((m: any) => m.name === 'Ada Park');
		expect(ada.classes).toEqual([{ id: 'recFlow', display: 'Morning flow' }]);
	});

	it('writes through to Airtable', async () => {
		const made = await maker.request('POST', app('/members'), { name: 'Eve Ruiz', plan: 'Annual', visits: 1 });
		expect(made.status).toBe(201);
		expect(made.body.id).toMatch(/^recN/);
		const row = airtable.bases[0].tables[0].records.find((x) => x.id === made.body.id);
		expect(row?.fields).toMatchObject({ fldName: 'Eve Ruiz', fldPlan: 'Annual', fldVisits: 1 });
		expect((await maker.request('DELETE', app(`/members/${made.body.id}`))).status).toBe(204);
	});
});
