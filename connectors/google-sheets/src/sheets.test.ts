import type { CallContext } from '@sharablework/connector-sdk';
import { runContractSuite } from '@sharablework/connector-sdk/contract';
import { describe, expect, it } from 'vitest';
import { fakeGoogleSheets } from './fake.ts';
import { googleSheetsConnector } from './index.ts';

const gs = googleSheetsConnector({ clientId: 'cid', clientSecret: 'secret' });
const fake = fakeGoogleSheets();
const ctx = (): CallContext => ({ credential: fake.credential, fetch: fake.fetch });
const OBJECT = 'sheetCustomers/0';

runContractSuite({ connector: gs, context: ctx, object: OBJECT, filterField: { name: 'Plan', value: 'Pro' } });

describe('Google Sheets connector', () => {
	it('lists each tab of recent spreadsheets, and reads the header row as fields with inferred types', async () => {
		const list = (await gs.catalog(ctx(), {})).objects.map((o) => [o.name, o.label]);
		expect(list).toEqual([
			['sheetCustomers/0', 'Customers – Customers'],
			['sheetCustomers/77', 'Customers – Notes'],
		]);
		const [obj] = (await gs.catalog(ctx(), { object: OBJECT })).objects;
		const by = Object.fromEntries((obj.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(by.Name).toMatchObject({ name: 'name', type: 'text', role: 'title' });
		expect(by.Email).toMatchObject({ name: 'email', type: 'email' });
		expect(by.Seats).toMatchObject({ type: 'number' });
		expect(by['Signed up']).toMatchObject({ name: 'signed_up', type: 'date' });
		expect(obj.capabilities).toMatchObject({ create: true, update: true, delete: false, aggregate: false });
	});

	it('reads typed values, filtered and sorted', async () => {
		const page = await gs.records.query?.(ctx(), {
			object: OBJECT,
			fields: ['Name', 'Seats'],
			pageSize: 10,
			filter: { field: 'Seats', op: 'gte', value: 5 },
			sort: [{ field: 'Seats', direction: 'desc' }],
		});
		expect(page?.items.map((r) => r.values)).toEqual([
			{ Name: 'Chen Li', Seats: 40 },
			{ Name: 'Ada Park', Seats: 12 },
			{ Name: 'Dee Ng', Seats: 5 },
		]);
		expect(page?.items[0].id).toBe('sheetCustomers.0.4');
	});

	it('appends rows and changes cells as the person', async () => {
		const [made] =
			(await gs.records.create?.(ctx(), {
				object: OBJECT,
				records: [{ clientId: 'n', values: { Name: 'Eve Ruiz', Email: 'eve@echo.example', Seats: 3 } }],
			})) ?? [];
		expect(made).toMatchObject({ ok: true, id: 'sheetCustomers.0.6' });
		expect(fake.files[0].sheets[0].rows[5]).toEqual(['Eve Ruiz', 'eve@echo.example', '', '3', '']);
		await gs.records.update?.(ctx(), {
			object: OBJECT,
			records: [{ id: 'sheetCustomers.0.6', values: { Plan: 'Team' } }],
		});
		expect(fake.files[0].sheets[0].rows[5][2]).toBe('Team');
		await expect(
			gs.records.update?.(ctx(), { object: OBJECT, records: [{ id: 'sheetCustomers.0.6', values: { Nope: 1 } }] }),
		).rejects.toThrow(/no column 'Nope'/);
	});

	it('syncs: nothing while the file is unchanged, everything again once it changes', async () => {
		const changes = gs.records.changes as NonNullable<typeof gs.records.changes>;
		const first = await changes(ctx(), { object: OBJECT, fields: ['Name'], pageSize: 100 });
		expect(first.items).toHaveLength(5);
		const quiet = await changes(ctx(), { object: OBJECT, fields: ['Name'], pageSize: 100, cursor: first.cursor });
		expect(quiet).toMatchObject({ items: [], hasMore: false });
		expect(quiet.expired).toBeFalsy();
		fake.edit('sheetCustomers', 2, 2, 'Pro');
		const moved = await changes(ctx(), { object: OBJECT, fields: ['Name'], pageSize: 100, cursor: first.cursor });
		expect(moved.expired).toBe(true);
	});
});
