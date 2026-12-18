import type { CallContext } from '@sharablework/connector-sdk';
import { runContractSuite } from '@sharablework/connector-sdk/contract';
import { describe, expect, it } from 'vitest';
import { fakeAirtable } from './fake.ts';
import { airtableConnector } from './index.ts';

const at = airtableConnector({ clientId: 'cid', clientSecret: 'secret' });
const fake = fakeAirtable();
const ctx = (): CallContext => ({ credential: fake.credential, fetch: fake.fetch });
const MEMBERS = 'appStudio/tblMembers';

runContractSuite({ connector: at, context: ctx, object: MEMBERS, filterField: { name: 'fldPlan', value: 'Monthly' } });

describe('Airtable connector', () => {
	it('signs in with PKCE: the code verifier matches the challenge it started with', async () => {
		const url = new URL(at.auth?.authorizeUrl({ redirectUri: 'https://api.example/cb', state: 'st4te' }) ?? '');
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		fake.expectChallenge(url.searchParams.get('code_challenge') ?? '');
		const cred = await at.auth?.exchange(
			{ code: 'good-code', redirectUri: 'https://api.example/cb', state: 'st4te' },
			fake.fetch,
		);
		expect(cred?.accessToken).toBe('fake-airtable');
		await expect(
			at.auth?.exchange({ code: 'good-code', redirectUri: 'https://api.example/cb', state: 'other' }, fake.fetch),
		).rejects.toThrow(/code_verifier/);
		// Airtable rotates refresh tokens: the new one replaces the old.
		const again = await at.auth?.refresh({ accessToken: 'x', refreshToken: 'fake-airtable-refresh' }, fake.fetch);
		expect(again?.refreshToken).toMatch(/^fake-airtable-refresh-\d+$/);
	});

	it('lists every table of every base, and maps fields by id with their types', async () => {
		const list = (await at.catalog(ctx(), {})).objects.map((o) => o.name);
		expect(list).toEqual(['appStudio/tblMembers', 'appStudio/tblClasses']);
		const [obj] = (await at.catalog(ctx(), { object: MEMBERS })).objects;
		const by = Object.fromEntries((obj.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(by.fldName).toMatchObject({ name: 'name', type: 'text', role: 'title' });
		expect(by.fldEmail).toMatchObject({ type: 'email' });
		expect(by.fldPlan).toMatchObject({
			type: 'select',
			options: [{ value: 'Drop-in' }, { value: 'Monthly' }, { value: 'Annual' }],
		});
		expect(by.fldVisits).toMatchObject({ type: 'number', constraints: { scale: 0 } });
		expect(by.fldClasses).toMatchObject({
			type: 'reference',
			reference: { targets: ['appStudio/tblClasses'], cardinality: 'many' },
		});
		expect(obj.unsupportedFields).toEqual([{ name: 'Photo', type: 'multipleAttachments' }]);
	});

	it('pushes filters and sorts down as Airtable formulas', async () => {
		const page = await at.records.query?.(ctx(), {
			object: MEMBERS,
			fields: ['fldName', 'fldVisits', 'fldClasses'],
			pageSize: 10,
			filter: {
				and: [
					{ field: 'fldVisits', op: 'gte', value: 5 },
					{ field: 'fldActive', op: 'eq', value: true },
				],
			},
			sort: [{ field: 'fldVisits', direction: 'desc' }],
		});
		expect(page?.items.map((r) => r.values.fldName)).toEqual(['Chen Li', 'Ada Park', 'Dee Ng']);
		expect(page?.items[1].values.fldClasses).toEqual([{ id: 'recFlow' }]);
		const joined = await at.records.query?.(ctx(), {
			object: MEMBERS,
			fields: ['fldName'],
			pageSize: 10,
			filter: { field: 'fldJoined', op: 'between', value: ['2026-05-01', '2026-08-01'] },
		});
		expect(joined?.items.map((r) => r.values.fldName)).toEqual(['Ben Ortiz', 'Chen Li']);
		const found = await at.records.query?.(ctx(), {
			object: MEMBERS,
			fields: ['fldName'],
			pageSize: 10,
			search: 'ort',
		});
		expect(found?.items.map((r) => r.values.fldName)).toEqual(['Ben Ortiz']);
		await expect(
			at.records.query?.(ctx(), {
				object: MEMBERS,
				fields: ['fldName'],
				pageSize: 10,
				filter: { field: 'fldClasses', op: 'eq', value: 'recFlow' },
			}),
		).rejects.toThrow(/can't filter 'Classes'/);
	});

	it('syncs what changed since the last read', async () => {
		const changes = at.records.changes as NonNullable<typeof at.records.changes>;
		const first = await changes(ctx(), { object: MEMBERS, fields: ['fldName', 'fldVisits'], pageSize: 100 });
		expect(first.items).toHaveLength(4);
		fake.edit('tblMembers', 'recBen', { fldVisits: 3 });
		const next = await changes(ctx(), {
			object: MEMBERS,
			fields: ['fldName', 'fldVisits'],
			pageSize: 100,
			cursor: first.cursor,
		});
		expect(next.items).toEqual([{ id: 'recBen', values: { fldName: 'Ben Ortiz', fldVisits: 3 } }]);
	});

	it('creates, changes and deletes, with links as ids', async () => {
		const [made] =
			(await at.records.create?.(ctx(), {
				object: MEMBERS,
				records: [{ clientId: 'n', values: { fldName: 'Eve Ruiz', fldClasses: [{ id: 'recFlow' }] } }],
			})) ?? [];
		expect(made).toMatchObject({ ok: true, id: expect.stringMatching(/^recN/) });
		const row = fake.bases[0].tables[0].records.find((r) => r.id === made.id);
		expect(row?.fields).toMatchObject({ fldName: 'Eve Ruiz', fldClasses: ['recFlow'] });
		const [changed] =
			(await at.records.update?.(ctx(), {
				object: MEMBERS,
				records: [{ id: made.id as string, values: { fldPlan: 'Annual' } }],
			})) ?? [];
		expect(changed.ok).toBe(true);
		const [gone] = (await at.records.delete?.(ctx(), { object: MEMBERS, ids: [made.id as string] })) ?? [];
		expect(gone.ok).toBe(true);
		expect(fake.bases[0].tables[0].records.some((r) => r.id === made.id)).toBe(false);
		const [bad] =
			(await at.records.update?.(ctx(), { object: MEMBERS, records: [{ id: 'recAda', values: { fldNope: 1 } }] })) ??
			[];
		expect(bad).toMatchObject({ ok: false, error: { message: expect.stringMatching(/no field fldNope/) } });
	});
});
