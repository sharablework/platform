import { type CallContext, ConnectorError, connectorRoutes } from '@sharablework/connector-sdk';
import { runContractSuite } from '@sharablework/connector-sdk/contract';
import { describe, expect, it } from 'vitest';
import { fakeSalesforce } from './fake.ts';
import { salesforceConnector, salesforceLoginUrl } from './index.ts';
import { quote, where } from './soql.ts';

const sf = salesforceConnector({ clientId: 'cid', clientSecret: 'secret', loginUrl: 'https://login.fake' });
const fake = fakeSalesforce();
const ctx = (): CallContext => ({ credential: fake.credential, fetch: fake.fetch });

runContractSuite({
	connector: sf,
	context: ctx,
	object: 'Opportunity',
	filterField: { name: 'AccountId', value: '001B' },
});

describe('Salesforce connector', () => {
	it('maps describe to the uniform model', async () => {
		const [opp] = (await sf.catalog(ctx(), { object: 'Opportunity' })).objects;
		const by = Object.fromEntries((opp.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(by.Name).toMatchObject({ name: 'name', type: 'text', role: 'title', required: true });
		expect(by.AccountId).toMatchObject({ name: 'account', type: 'reference', reference: { targets: ['Account'] } });
		expect(by.StageName).toMatchObject({ name: 'stage_name', type: 'select', role: 'status' });
		expect(by.StageName.options?.map((o) => o.value)).toContain('Closed Won');
		expect(by.Amount).toMatchObject({ type: 'currency', constraints: { scale: 2 } });
		expect(by.IsClosed).toMatchObject({ type: 'boolean', createable: false, required: false });
		expect(by.Next_Step__c.name).toBe('next_step');
		expect(by.Id).toMatchObject({ name: 'salesforce_id', role: 'key', createable: false });
		const [acct] = (await sf.catalog(ctx(), { object: 'Account' })).objects;
		expect(acct.unsupportedFields).toEqual([{ name: 'BillingAddress', type: 'address' }]);
		expect(acct.fields?.find((f) => f.source.nativeName === 'Phone')?.classification?.labels).toEqual(['pii']);
	});

	it('escapes every value, so text can never change the query', async () => {
		const types = new Map([['Name', 'string']]);
		expect(quote("O'Brien")).toBe("'O\\'Brien'");
		expect(where({ field: 'Name', op: 'eq', value: "x' OR Name != '" }, types)).toBe("Name = 'x\\' OR Name != \\''");
		const page = await sf.records.query?.(ctx(), {
			object: 'Opportunity',
			fields: ['Name'],
			pageSize: 10,
			filter: { field: 'Name', op: 'eq', value: "O'Brien's renewal" },
		});
		expect(page?.items.map((r) => r.values.Name)).toEqual(["O'Brien's renewal"]);
		const injection = await sf.records.query?.(ctx(), {
			object: 'Opportunity',
			fields: ['Name'],
			pageSize: 10,
			filter: { field: 'Name', op: 'eq', value: "x' OR Name != '" },
		});
		expect(injection?.items).toEqual([]);
		expect(() => where({ field: 'Amount', op: 'gt', value: 'lots' }, new Map([['Amount', 'currency']]))).toThrow(
			ConnectorError,
		);
	});

	it('reads links as {id} and sorts by any field, paging with offsets', async () => {
		const first = await sf.records.query?.(ctx(), {
			object: 'Opportunity',
			fields: ['Name', 'AccountId', 'Amount'],
			sort: [{ field: 'Amount', direction: 'desc' }],
			pageSize: 2,
		});
		expect(first?.items.map((r) => r.values.Amount)).toEqual([95_000, 40_000]);
		expect(first?.items[0].values.AccountId).toEqual({ id: '001C' });
		const second = await sf.records.query?.(ctx(), {
			object: 'Opportunity',
			fields: ['Amount'],
			sort: [{ field: 'Amount', direction: 'desc' }],
			pageSize: 2,
			cursor: first?.pagination.cursor,
		});
		expect(second?.items.map((r) => r.values.Amount)).toEqual([15_000, 12_000]);
	});

	it('summarises with GROUP BY, dates bucketed by month', async () => {
		const byStage = await sf.records.aggregate?.(ctx(), {
			object: 'Opportunity',
			filter: { field: 'IsClosed', op: 'eq', value: false },
			groupBy: [{ field: 'StageName' }],
			measures: [
				{ name: 'n', fn: 'count' },
				{ name: 'value', fn: 'sum', field: 'Amount' },
			],
			sort: [{ field: 'value', direction: 'desc' }],
		});
		expect(byStage).toEqual([
			{ StageName: 'Negotiation', n: 1, value: 95_000 },
			{ StageName: 'Proposal', n: 1, value: 40_000 },
			{ StageName: 'Qualification', n: 1, value: 8_000 },
		]);
		const byMonth = await sf.records.aggregate?.(ctx(), {
			object: 'Opportunity',
			groupBy: [{ field: 'CloseDate', bucket: 'month' }],
			measures: [{ name: 'n', fn: 'count' }],
		});
		expect(byMonth).toEqual([
			{ CloseDate: '2026-10-01', n: 1 },
			{ CloseDate: '2026-11-01', n: 1 },
			{ CloseDate: '2027-01-01', n: 2 },
			{ CloseDate: '2027-02-01', n: 1 },
		]);
		expect(fake.queries.at(-1)).toContain('GROUP BY CALENDAR_YEAR(CloseDate), CALENDAR_MONTH(CloseDate)');
	});

	it('writes with a result per record, leaving out fields Salesforce sets itself', async () => {
		const created = await sf.records.create?.(ctx(), {
			object: 'Opportunity',
			records: [
				{
					clientId: 'a',
					values: {
						Name: 'New',
						StageName: 'Prospecting',
						CloseDate: '2027-03-01',
						IsClosed: true,
						AccountId: { id: '001A' },
					},
				},
				{ clientId: 'b', values: { Name: 'No date', StageName: 'Prospecting' } },
			],
		});
		expect(created?.[0]).toMatchObject({ ref: 'a', ok: true });
		expect(created?.[0].warnings?.[0]).toMatch(/can't be set/);
		expect(created?.[1]).toMatchObject({ ref: 'b', ok: false, error: { fields: ['CloseDate'] } });
		const id = created?.[0].id as string;
		expect(fake.org.rows.Opportunity.find((r) => r.Id === id)).toMatchObject({ AccountId: '001A' });
		const updated = await sf.records.update?.(ctx(), {
			object: 'Opportunity',
			records: [{ id, values: { Amount: 10 } }],
		});
		expect(updated?.[0].ok).toBe(true);
		const removed = await sf.records.delete?.(ctx(), { object: 'Opportunity', ids: [id] });
		expect(removed?.[0].ok).toBe(true);
	});

	it('signs in, refreshes, and says when to connect again', async () => {
		const url = new URL(sf.auth?.authorizeUrl({ redirectUri: 'https://app/cb', state: 's1' }) ?? '');
		expect(url.origin + url.pathname).toBe('https://login.fake/services/oauth2/authorize');
		expect(url.searchParams.get('scope')).toBe('api refresh_token offline_access');
		const cred = await sf.auth?.exchange({ code: 'good-code', redirectUri: 'https://app/cb' }, fake.fetch);
		expect(cred).toMatchObject({
			accessToken: 'fake-access',
			refreshToken: 'fake-refresh',
			instanceUrl: fake.credential.instanceUrl,
		});
		expect(Date.parse(String(cred?.expiresAt))).toBeGreaterThan(Date.now());
		const again = await sf.auth?.refresh(cred ?? {}, fake.fetch);
		expect(again?.refreshToken).toBe('fake-refresh');
		expect(await sf.auth?.check(ctx())).toEqual({ status: 'ok', account: 'Ada Admin' });
		await expect(
			sf.records.query?.(
				{ credential: { ...fake.credential, accessToken: 'stale' }, fetch: fake.fetch },
				{
					object: 'Opportunity',
					fields: ['Name'],
					pageSize: 1,
				},
			),
		).rejects.toMatchObject({ problem: 'credentials_expired' });
	});

	it('syncs changes after the cursor, then deletions, and asks for a full read when the cursor is too old', async () => {
		const org = fakeSalesforce();
		const c = (): CallContext => ({ credential: org.credential, fetch: org.fetch });
		const fields = ['Name', 'Amount'];
		const first = await sf.records.changes?.(c(), { object: 'Opportunity', fields, pageSize: 50 });
		expect(first?.items).toHaveLength(5);
		expect(first?.hasMore).toBe(false);
		// One change: only that record comes back.
		await sf.records.update?.(c(), { object: 'Opportunity', records: [{ id: '006C', values: { Amount: 9_000 } }] });
		const second = await sf.records.changes?.(c(), {
			object: 'Opportunity',
			fields,
			pageSize: 50,
			cursor: first?.cursor,
		});
		expect(second?.items).toEqual([{ id: '006C', values: { Name: 'Pilot', Amount: 9_000 } }]);
		// A deletion is read on the next sync once a minute has passed since the last one.
		await sf.records.delete?.(c(), { object: 'Opportunity', ids: ['006A'] });
		const aged = (cur: string | undefined, ms: number) => {
			const v = JSON.parse(Buffer.from(cur ?? '', 'base64url').toString('utf8'));
			v.d = new Date(Date.parse(v.d) - ms).toISOString();
			return Buffer.from(JSON.stringify(v)).toString('base64url');
		};
		const third = await sf.records.changes?.(c(), {
			object: 'Opportunity',
			fields,
			pageSize: 50,
			cursor: aged(second?.cursor, 120_000),
		});
		expect(third?.deletedIds).toEqual(['006A']);
		expect(third?.items).toEqual([]);
		const old = await sf.records.changes?.(c(), {
			object: 'Opportunity',
			fields,
			pageSize: 50,
			cursor: aged(third?.cursor, 20 * 86_400_000),
		});
		expect(old?.expired).toBe(true);
	});

	it('serves the contract over HTTP', async () => {
		const app = connectorRoutes(sf, { fetch: fake.fetch });
		const hello = await (await app.request('/v1/hello')).json();
		expect(hello).toMatchObject({ contractVersion: '1', manifest: { name: 'salesforce' } });
		const r = await app.request('/v1/records/aggregate', {
			method: 'POST',
			body: JSON.stringify({
				credential: fake.credential,
				object: 'Account',
				groupBy: [],
				measures: [{ name: 'n', fn: 'count' }],
			}),
		});
		expect(await r.json()).toEqual([{ n: 3 }]);
		const bad = await app.request('/v1/records/query', {
			method: 'POST',
			body: JSON.stringify({
				credential: fake.credential,
				object: 'Account',
				fields: ['Name'],
				pageSize: 5,
				filter: { field: 'Nope', op: 'eq', value: 1 },
			}),
		});
		expect(bad.status).toBe(400);
		expect(bad.headers.get('content-type')).toContain('problem+json');
	});
});

describe('signing in at the org’s own address', () => {
	it('reads what people type or paste into a Salesforce sign-in address', () => {
		expect(salesforceLoginUrl('')).toBe('https://login.salesforce.com');
		expect(salesforceLoginUrl('sandbox')).toBe('https://test.salesforce.com');
		expect(salesforceLoginUrl('acme')).toBe('https://acme.my.salesforce.com');
		expect(salesforceLoginUrl('https://Acme.my.salesforce.com/')).toBe('https://acme.my.salesforce.com');
		expect(
			salesforceLoginUrl('https://acme-dev-ed.develop.my.salesforce-setup.com/lightning/setup/SetupOneHome/home'),
		).toBe('https://acme-dev-ed.develop.my.salesforce.com');
		expect(salesforceLoginUrl('acme--uat.sandbox.lightning.force.com/lightning/page/home')).toBe(
			'https://acme--uat.sandbox.my.salesforce.com',
		);
	});

	it('refuses anything that is not Salesforce’s own host (the client secret goes there)', () => {
		for (const bad of [
			'evil.com',
			'acme.my.salesforce.com.evil.io',
			'https://acme.my.salesforce.com@evil.com',
			'salesforce.com',
			'http://169.254.169.254/latest',
			'acme.my.salesforce.com.',
		])
			expect(() => salesforceLoginUrl(bad), bad).toThrow(/isn't a Salesforce address/);
	});

	it('signs in, exchanges and refreshes at that address', async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: string) => {
			calls.push(String(url));
			return new Response(
				JSON.stringify({
					access_token: 'at',
					refresh_token: 'rt',
					instance_url: 'https://acme.my.salesforce.com',
					id: 'https://acme.my.salesforce.com/id/x',
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const auth = salesforceConnector({ clientId: 'id', clientSecret: 'secret' }).auth;
		const site = 'https://acme.my.salesforce.com';
		expect(auth?.authorizeUrl({ redirectUri: 'https://u/cb', state: 's', site })).toMatch(
			/^https:\/\/acme\.my\.salesforce\.com\/services\/oauth2\/authorize\?/,
		);
		const cred = await auth?.exchange({ code: 'c', redirectUri: 'https://u/cb', site }, fetchImpl);
		expect(cred?.loginUrl).toBe(site);
		await auth?.refresh(cred as never, fetchImpl);
		expect(calls.filter((c) => c.endsWith('/services/oauth2/token'))).toEqual([
			`${site}/services/oauth2/token`,
			`${site}/services/oauth2/token`,
		]);
		// Without an address, login.salesforce.com as before.
		expect(auth?.authorizeUrl({ redirectUri: 'https://u/cb', state: 's' })).toMatch(
			/^https:\/\/login\.salesforce\.com\//,
		);
	});
});
