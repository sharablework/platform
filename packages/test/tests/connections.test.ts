// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Connections and live tables (§4, §5.3, §11.4) against a fake Salesforce org: connect with OAuth, keep the
 * credential encrypted, install objects from the catalog, then read, filter and summarise live, as the person.
 */
import { connectorsPort, fakeSalesforceHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const preview = (p = '') => `/api/w/${ws}/apps/sales/preview/v1${p}`;
let connection: string;

beforeAll(async () => {
	env = await startTestEnv({
		host: { connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])) },
	});
	maker = await signUp(env, 'seller@example.com', 'Sal Esperson');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('connections and live tables', () => {
	it('connects with OAuth and keeps the credential encrypted', async () => {
		const start = await maker.request('POST', admin('/connections/start'), {
			connector: 'salesforce',
			returnTo: '/studio',
		});
		expect(start.status).toBe(200);
		const url = new URL(start.body.url);
		expect(url.pathname).toBe('/services/oauth2/authorize');
		const state = url.searchParams.get('state') as string;
		const cb = await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
		expect(cb.status).toBe(302);
		expect(cb.headers.get('location')).toMatch(/\/studio\?connected=con_/);
		// The state is single-use.
		const again = await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
		expect(again.headers.get('location')).toMatch(/connectError=/);

		const list = await maker.request('GET', admin('/connections'));
		expect(list.body.available).toEqual([
			expect.objectContaining({
				name: 'salesforce',
				label: 'Salesforce',
				site: expect.objectContaining({ label: 'Your Salesforce address' }),
				brand: expect.objectContaining({ buttonStyle: 'branded-light' }),
				connectOptions: [
					expect.objectContaining({ name: 'sandbox', kind: 'boolean', placement: 'advanced' }),
					expect.objectContaining({ name: 'subdomain', kind: 'domain', suffix: '.my.salesforce.com' }),
				],
			}),
		]);
		// Structured SDK options resolve to the expected Salesforce login host.
		const sandboxStart = await maker.request('POST', admin('/connections/start'), {
			connector: 'salesforce',
			returnTo: '/studio',
			options: { sandbox: true, subdomain: 'acme--dev' },
		});
		expect(sandboxStart.status).toBe(200);
		expect(new URL(sandboxStart.body.url).origin).toBe('https://acme--dev.sandbox.my.salesforce.com');
		// An address that isn't Salesforce's is refused before anything is sent there (both legacy `site` and `options`).
		const bad = await maker.request('POST', admin('/connections/start'), {
			connector: 'salesforce',
			returnTo: '/studio',
			site: 'login.evil.example',
		});
		expect(bad.status).toBe(422);
		expect(bad.body.detail).toMatch(/isn't a Salesforce address/);
		const badOptions = await maker.request('POST', admin('/connections/start'), {
			connector: 'salesforce',
			returnTo: '/studio',
			options: { sandbox: false, subdomain: 'login.evil.example' },
		});
		expect(badOptions.status).toBe(422);
		expect(badOptions.body.detail).toMatch(/isn't a Salesforce address/);
		expect(list.body.items).toEqual([
			expect.objectContaining({ name: 'salesforce', account: 'Ada Admin', status: 'active', mine: true }),
		]);
		connection = list.body.items[0].id;
		const stored = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('connections').select('credential').executeTakeFirstOrThrow());
		expect(stored.credential).not.toContain('fake-access');
	});

	it('browses the catalog and installs objects as live tables, linking them', async () => {
		const objects = (await maker.request('GET', admin(`/connections/${connection}/catalog`))).body.objects;
		expect(objects.map((o: any) => o.name)).toEqual(['Account', 'Opportunity', 'Case']);
		const opp = await maker.request('POST', admin(`/connections/${connection}/install`), { object: 'Opportunity' });
		expect(opp.status).toBe(201);
		expect(opp.body).toMatchObject({ table: 'opportunity', created: true });
		let table = (await maker.request('GET', admin('/tables/opportunity'))).body.definition;
		expect(table).toMatchObject({ storage: 'live', connection: { connection: 'salesforce', object: 'Opportunity' } });
		expect(table.fields.find((f: any) => f.name === 'account').type).toBe('text');
		const acct = await maker.request('POST', admin(`/connections/${connection}/install`), { object: 'Account' });
		expect(acct.body).toMatchObject({ table: 'account', linked: ['opportunity'] });
		table = (await maker.request('GET', admin('/tables/opportunity'))).body.definition;
		expect(table.fields.find((f: any) => f.name === 'account')).toMatchObject({
			type: 'reference',
			reference: { targets: ['account'] },
		});
		const app = await maker.request('PUT', admin('/apps/sales'), { name: 'Sales', assets: ['opportunity', 'account'] });
		expect(app.status).toBe(201);
	});

	it('reads live, through the filters, with linked titles', async () => {
		const all = await maker.request('GET', preview('/opportunity?count=true&totals=sum:amount'));
		expect(all.status).toBe(200);
		expect(all.body.total).toBe(5);
		expect(all.body.totals['sum:amount']).toBe(170_000);
		expect(all.body.items.find((r: any) => r.name === 'Pilot').account).toEqual({ id: '001B', display: 'Bolt' });
		const won = await maker.request(
			'GET',
			preview(
				`/opportunity?filter=${encodeURIComponent(JSON.stringify({ field: 'stage_name', op: 'eq', value: 'Closed Won' }))}`,
			),
		);
		expect(won.body.items.map((r: any) => r.name)).toEqual(['Licences']);
		const one = await maker.request('GET', preview('/opportunity/006D'));
		expect(one.body).toMatchObject({ name: 'Clinic rollout', amount: 95_000 });
	});

	it('writes through to Salesforce, as the person, with its checks and its answers', async () => {
		// Salesforce's required fields are checked here first, in words.
		const missing = await maker.request('POST', preview('/opportunity'), { name: 'Nope', stage_name: 'Prospecting' });
		expect(missing.status).toBe(422);
		expect(JSON.stringify(missing.body)).toMatch(/Close Date/);
		const made = await maker.request('POST', preview('/opportunity'), {
			name: 'Expansion',
			stage_name: 'Prospecting',
			close_date: '2027-03-01',
			amount: 20_000,
			account: '001A',
		});
		expect(made.status).toBe(201);
		// Read back from Salesforce: its id, what it worked out, the linked title.
		expect(made.body.id).toMatch(/^006N/);
		expect(made.body).toMatchObject({ name: 'Expansion', amount: 20_000, account: { id: '001A', display: 'Acme' } });
		const id = made.body.id;
		const changed = await maker.request('PATCH', preview(`/opportunity/${id}`), { stage_name: 'Negotiation' });
		expect(changed.status).toBe(200);
		expect((await maker.request('GET', preview(`/opportunity/${id}`))).body.stage_name).toBe('Negotiation');
		// Fields Salesforce works out can't be set.
		expect((await maker.request('PATCH', preview(`/opportunity/${id}`), { is_closed: true })).status).toBe(422);
		expect((await maker.request('DELETE', preview(`/opportunity/${id}`))).status).toBe(204);
		expect((await maker.request('GET', preview(`/opportunity/${id}`))).status).toBe(404);
		// Deleted in Salesforce, restored there.
		expect((await maker.request('POST', preview(`/opportunity/${id}/restore`))).status).toBe(422);
	});

	it('summarises live, grouped by a link and by month', async () => {
		const put = (name: string, body: Record<string, unknown>) =>
			maker.request('PUT', admin(`/queries/${name}`), { recordType: 'opportunity', ...body });
		expect(
			(
				await put('by_account', {
					groupBy: [{ field: 'account' }],
					measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
				})
			).status,
		).toBe(201);
		const r = await maker.request('GET', preview('/_queries/by_account'));
		expect(r.status).toBe(200);
		expect(r.body.labels.account).toEqual({ '001A': 'Acme', '001B': 'Bolt', '001C': 'Cura' });
		expect(Object.fromEntries(r.body.rows.map((x: any) => [x.account, x.value]))).toEqual({
			'001A': 55_000,
			'001B': 20_000,
			'001C': 95_000,
		});
		await put('by_month', {
			groupBy: [{ field: 'close_date', bucket: 'month' }],
			measures: [{ name: 'n', fn: 'count' }],
		});
		const m = await maker.request('GET', preview('/_queries/by_month'));
		expect(m.body.rows.map((x: any) => x.close_date)).toEqual(['2026-10-01', '2026-11-01', '2027-01-01', '2027-02-01']);
	});

	it('lets another member read through the connection when they have none of their own', async () => {
		const other = await signUp(env, 'colleague@example.com', 'Col League');
		await maker.request('POST', admin('/members'), { email: 'colleague@example.com', role: 'builder' });
		const list = await other.request('GET', `/api/admin/v1/w/${ws}/records/opportunity?limit=2`);
		expect(list.status).toBe(200);
		expect(list.body.items).toHaveLength(2);
		const mine = (await other.request('GET', `/api/admin/v1/w/${ws}/connections`)).body.items;
		expect(mine[0]).toMatchObject({ mine: false, owner: 'Sal Esperson' });
		expect((await other.request('DELETE', `/api/admin/v1/w/${ws}/connections/${connection}`)).status).toBe(403);
	});

	it('opens a live record shared on its own, and nothing more', async () => {
		const rita = await signUp(env, 'rita@example.com', 'Rita Rep');
		await maker.request('POST', admin('/members'), { email: 'rita@example.com', role: 'member' });
		const data = (p = '') => `/api/w/${ws}/apps/sales/v1${p}`;
		// Reps see the Pilot only.
		const app = (await maker.request('GET', admin('/apps/sales'))).body;
		const put = await maker.request(
			'PUT',
			admin('/apps/sales'),
			{
				audience: { kind: 'workspace' },
				roles: [
					{
						name: 'rep',
						label: 'Rep',
						default: true,
						permissions: [
							{
								recordType: 'opportunity',
								operations: { create: false, read: true, update: true, delete: false },
								rowFilter: { field: 'name', op: 'eq', value: 'Pilot' },
							},
							{ recordType: 'account', operations: { create: false, read: true, update: false, delete: false } },
						],
					},
				],
			},
			{ 'if-match': `"${app.revision}"` },
		);
		expect(put.status, JSON.stringify(put.body)).toBe(200);
		expect((await maker.request('POST', admin('/apps/sales/publish'))).status).toBe(201);
		expect((await rita.request('GET', data('/opportunity'))).body.items.map((r: any) => r.name)).toEqual(['Pilot']);
		expect((await rita.request('GET', data('/opportunity/006D'))).status).toBe(404);

		const shared = await maker.request('POST', data('/_share'), {
			people: ['rita@example.com'],
			record: { type: 'opportunity', id: '006D' },
			recordLevel: 'edit',
			silent: true,
		});
		expect(shared.status, JSON.stringify(shared.body)).toBe(200);
		expect(shared.body.results[0]).toMatchObject({ recordGranted: 'edit' });
		// That one record opens, and changes; the list stays as the row filter says.
		expect((await rita.request('GET', data('/opportunity/006D'))).body).toMatchObject({ name: 'Clinic rollout' });
		const changed = await rita.request('PATCH', data('/opportunity/006D'), { stage_name: 'Negotiation' });
		expect(changed.status).toBe(200);
		expect(changed.body.stage_name).toBe('Negotiation');
		// Who it belongs to (what the row filter reads) stays as it is.
		expect((await rita.request('PATCH', data('/opportunity/006D'), { name: 'Mine now' })).status).toBe(422);
		expect((await rita.request('GET', data('/opportunity'))).body.items.map((r: any) => r.name)).toEqual(['Pilot']);
		const other = (await maker.request('GET', data('/opportunity'))).body.items.find(
			(r: any) => r.name !== 'Pilot' && r.id !== '006D',
		);
		expect((await rita.request('GET', data(`/opportunity/${other.id}`))).status).toBe(404);
		expect((await rita.request('DELETE', data('/opportunity/006D'))).status).not.toBe(204);
	});
});

describe('catalog sanitization for real vendor schemas (reserved names, empty picklists)', () => {
	it('installs and queries live when a connector returns reserved field names like created_by and empty picklists', async () => {
		const sf = fakeSalesforceHandle('https://login.fake');
		const baseCatalog = sf.connector.catalog.bind(sf.connector);
		const baseQuery = sf.connector.records.query?.bind(sf.connector.records);
		// Wrap the Salesforce connector to inject the exact real-org fields fakeOrg omits:
		// CreatedById (relationshipName 'CreatedBy' → 'created_by') and an empty picklist.
		const realish: typeof sf = {
			...sf,
			connector: {
				...sf.connector,
				async catalog(ctx, req) {
					const res = await baseCatalog(ctx, req);
					if (req.object !== 'Opportunity') return res;
					return {
						objects: res.objects.map((o) => ({
							...o,
							fields: [
								...(o.fields ?? []),
								{
									name: 'created_by',
									label: 'Created By ID',
									type: 'reference',
									reference: { targets: ['User'], cardinality: 'one' },
									required: false,
									createable: false,
									updateable: false,
									capabilities: {
										filter: ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
										sort: true,
										search: false,
										aggregate: false,
									},
									source: { connector: 'salesforce', nativeName: 'CreatedById', nativeType: 'reference' },
								},
								{
									name: 'legacy_source',
									label: 'Legacy Source',
									type: 'select',
									required: false,
									createable: true,
									updateable: true,
									capabilities: {
										filter: ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
										sort: true,
										search: false,
										aggregate: true,
									},
									source: { connector: 'salesforce', nativeName: 'Legacy_Source__c', nativeType: 'picklist' },
								},
							],
						})),
					};
				},
				records: {
					...sf.connector.records,
					async query(ctx, req) {
						// Strip our injected native fields before delegating to fakeOrg, then decorate returned rows.
						const filtered = req.fields.filter((f) => f !== 'CreatedById' && f !== 'Legacy_Source__c');
						if (!baseQuery) throw new Error('Expected query handler');
						const page = await baseQuery(ctx, { ...req, fields: filtered });
						return {
							...page,
							items: page.items.map((item) => ({
								...item,
								values: {
									...item.values,
									...(req.fields.includes('CreatedById') ? { CreatedById: { id: '005USER1' } } : {}),
									...(req.fields.includes('Legacy_Source__c') ? { Legacy_Source__c: null } : {}),
								},
							})),
						};
					},
				},
			},
		};
		const testEnv = await startTestEnv({
			host: { connectors: connectorsPort(new Map([['salesforce', realish]])) },
		});
		try {
			const user = await signUp(testEnv, 'realsf@example.com', 'Real SF');
			const slug = (await user.request('GET', '/api/me')).body.workspaces[0].slug;
			const a = (p = '') => `/api/admin/v1/w/${slug}${p}`;
			const start = await user.request('POST', a('/connections/start'), {
				connector: 'salesforce',
				returnTo: '/studio',
			});
			const state = new URL(start.body.url).searchParams.get('state') as string;
			await testEnv.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
			const connId = (await user.request('GET', a('/connections'))).body.items[0].id;

			// browse_catalog reports the sanitized field name (`created_by_id`), never `created_by`.
			const browsed = (await user.request('GET', a(`/connections/${connId}/catalog?object=Opportunity`))).body
				.objects[0];
			expect(browsed.fields.some((f: any) => f.name === 'created_by')).toBe(false);
			expect(browsed.fields.find((f: any) => f.source.nativeName === 'CreatedById').name).toBe('created_by_id');
			expect(browsed.fields.find((f: any) => f.source.nativeName === 'Legacy_Source__c').constraints?.allowCustom).toBe(
				true,
			);

			// install_table succeeds instead of failing with `'created_by' is reserved`.
			const installed = await user.request('POST', a(`/connections/${connId}/install`), { object: 'Opportunity' });
			expect(installed.status, JSON.stringify(installed.body)).toBe(201);

			// Live query maps CreatedById → created_by_id cleanly.
			const rows = await user.request('GET', a('/records/opportunity?limit=2'));
			expect(rows.status, JSON.stringify(rows.body)).toBe(200);
			expect(rows.body.items[0].created_by_id).toEqual({ id: '005USER1' });
		} finally {
			await testEnv.stop();
		}
	});
});
