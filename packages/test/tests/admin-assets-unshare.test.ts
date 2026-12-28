// biome-ignore-all lint/suspicious/noExplicitAny: assertions inspect API response bodies freely
/**
 * Integration tests for:
 * 1. Standalone + shared creation of Tables, Data flows, Email flows, and Transcription flows from Admin.
 * 2. Dependency-validated Unsharing (`GET /assets/:asset/unshare-plan`, `POST /assets/:asset/unshare`, MCP `unshare_asset`):
 *    - Unsharing with 0 consumers → standalone (`scope = null`)
 *    - Unsharing with 1 consumer app → returned privately to that app (`app.uses` → `app.assets`)
 *    - Re-sharing after unsharing → cleanly bumps major version (`2.0.0`) with no PK collision
 *    - Blocking unshare when another app depends on the asset (draft OR live)
 *    - Blocking unshare when another workspace-shared Library asset depends on it
 *    - Blocking unshare when published to an Organisation Library
 * 3. Published consumer apps adopting a `'flow'`-mode shared communications flow still expose `perUser` connections.
 */
import { connectorsPort, fakeGoogleGmailHandle, fakeGoogleMeetHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function connectFakeOAuth(client: Client, connector: string): Promise<string> {
	const start = await client.request('POST', admin('/connections/start'), { connector, returnTo: '/' });
	expect(start.status).toBe(200);
	const state = new URL(start.body.url).searchParams.get('state')!;
	const cb = await client.request('GET', `/api/connections/callback?state=${encodeURIComponent(state)}&code=good-code`);
	expect(cb.status).toBe(302);
	return new URL(cb.headers.get('location')!, 'http://localhost').searchParams.get('connected')!;
}

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			connectors: connectorsPort(
				new Map([
					['google-gmail', fakeGoogleGmailHandle('https://fake-google.local')],
					['google-meet', fakeGoogleMeetHandle('https://fake-google.local')],
				]),
			),
		},
	});
	maker = await signUp(env, 'ada@sharable.example', 'Ada Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('Admin standalone/shared assets & dependency-validated unsharing', () => {
	it('creates a standalone table, shares it, unshares it back to standalone, and re-shares cleanly at 2.0.0', async () => {
		const created = await maker.request('PUT', admin('/tables/vendors'), {
			label: 'Vendor',
			pluralLabel: 'Vendors',
			fields: [{ label: 'Name', type: 'text', required: true }],
		});
		expect(created.status).toBe(201);

		const beforeList = await maker.request('GET', admin('/tables'));
		const vendorEnv = beforeList.body.items.find((t: any) => t.name === 'vendors');
		expect(vendorEnv.shared).toBe(false);
		expect(vendorEnv.ownerApp).toBeUndefined();
		expect(vendorEnv.scope).toBeNull();

		const shared1 = await maker.request('POST', admin('/assets/recordType:vendors/share'));
		expect(shared1.status).toBe(201);
		expect(shared1.body.shared).toEqual(
			expect.arrayContaining([
				{ asset: 'table:vendors', version: '1.0.0' },
				{ asset: 'recordType:vendors', version: '1.0.0' },
			]),
		);

		const sharedList = await maker.request('GET', admin('/tables'));
		expect(sharedList.body.items.find((t: any) => t.name === 'vendors').shared).toBe(true);

		// Preflight shows safe unshare to standalone (0 apps).
		const plan = await maker.request('GET', admin('/assets/recordType:vendors/unshare-plan'));
		expect(plan.status).toBe(200);
		expect(plan.body.canUnshare).toBe(true);
		expect(plan.body.targetApp).toBeNull();
		expect(plan.body.bundle).toEqual(expect.arrayContaining(['table:vendors', 'recordType:vendors']));

		const unshared = await maker.request('POST', admin('/assets/recordType:vendors/unshare'), {});
		expect(unshared.status).toBe(200);
		expect(unshared.body.targetApp).toBeNull();
		expect(unshared.body.unshared).toEqual(expect.arrayContaining(['table:vendors', 'recordType:vendors']));

		const afterUnshare = await maker.request('GET', admin('/tables'));
		expect(afterUnshare.body.items.find((t: any) => t.name === 'vendors').shared).toBe(false);

		// Re-sharing must bump cleanly to 2.0.0 without hitting asset_versions PK conflict.
		const shared2 = await maker.request('POST', admin('/assets/recordType:vendors/share'));
		expect(shared2.status).toBe(201);
		expect(shared2.body.shared).toEqual(
			expect.arrayContaining([
				{ asset: 'table:vendors', version: '2.0.0' },
				{ asset: 'recordType:vendors', version: '2.0.0' },
			]),
		);
	});

	it('allows immediate unshare back to a single owning app, and blocks unshare when another draft or live app depends on the table', async () => {
		// Create table & attach to App A via Admin endpoint.
		expect(
			(
				await maker.request('PUT', admin('/tables/customers'), {
					label: 'Customer',
					pluralLabel: 'Customers',
					fields: [{ label: 'Name', type: 'text', required: true }],
				})
			).status,
		).toBe(201);
		expect(
			(
				await maker.request('PUT', admin('/apps/crm-a'), {
					name: 'CRM A',
					assets: [],
				})
			).status,
		).toBe(201);
		expect((await maker.request('POST', admin('/apps/crm-a/assets'), { asset: 'recordType:customers' })).status).toBe(
			200,
		);
		expect((await maker.request('POST', admin('/apps/crm-a/publish'), {})).status).toBe(201);

		// Share customers, then immediately unshare while ONLY CRM A uses it.
		expect((await maker.request('POST', admin('/assets/recordType:customers/share'))).status).toBe(201);
		const singlePlan = await maker.request('GET', admin('/assets/recordType:customers/unshare-plan'));
		expect(singlePlan.body.canUnshare).toBe(true);
		expect(singlePlan.body.targetApp).toEqual({ slug: 'crm-a', name: 'CRM A' });

		const unsharedToA = await maker.request('POST', admin('/assets/recordType:customers/unshare'), {});
		expect(unsharedToA.status).toBe(200);
		expect(unsharedToA.body.targetApp).toEqual({ slug: 'crm-a', name: 'CRM A' });

		const appADef = (await maker.request('GET', admin('/apps/crm-a'))).body.definition;
		expect(appADef.assets).toContain('recordType:customers');
		expect(appADef.uses.some((u: any) => u.asset === 'recordType:customers')).toBe(false);
		// CRM A still publishes cleanly after unshare.
		expect((await maker.request('POST', admin('/apps/crm-a/publish'), {})).status).toBe(201);

		// Re-share customers and adopt in an UNPUBLISHED draft App B → must BLOCK unshare!
		expect((await maker.request('POST', admin('/assets/recordType:customers/share'))).status).toBe(201);
		expect(
			(
				await maker.request('PUT', admin('/apps/billing-b'), {
					name: 'Billing B',
					assets: [],
				})
			).status,
		).toBe(201);
		expect((await maker.request('POST', admin('/apps/billing-b/uses'), { asset: 'recordType:customers' })).status).toBe(
			200,
		);

		const draftBlockedPlan = await maker.request('GET', admin('/assets/recordType:customers/unshare-plan'));
		expect(draftBlockedPlan.status).toBe(200);
		expect(draftBlockedPlan.body.canUnshare).toBe(false);
		expect(draftBlockedPlan.body.blockers.some((b: any) => b.kind === 'app' && b.ref === 'app:billing-b')).toBe(true);

		const draftBlockedAttempt = await maker.request('POST', admin('/assets/recordType:customers/unshare'), {});
		expect(draftBlockedAttempt.status).toBe(422);
		expect(draftBlockedAttempt.body.errors.some((e: any) => e.code === 'in_use' && e.path === 'app:billing-b')).toBe(
			true,
		);

		// Publish App B → blocker now reports 'both' (published and draft).
		expect((await maker.request('POST', admin('/apps/billing-b/publish'), {})).status).toBe(201);
		const liveBlockedPlan = await maker.request('GET', admin('/assets/recordType:customers/unshare-plan'));
		expect(liveBlockedPlan.body.canUnshare).toBe(false);
		expect(liveBlockedPlan.body.dependentApps.find((d: any) => d.slug === 'billing-b')?.where).toBe('both');

		// Remove customers from App B draft + navigation + views, republish App B → now unshare succeeds back to CRM A!
		expect(
			(
				await maker.request('PUT', admin('/apps/billing-b'), {
					uses: [],
					navigation: [],
				})
			).status,
		).toBe(200);
		// Archive scaffolded views on Billing B so draft appGraph no longer reaches customers.
		for (const v of ['billing_b_customers_list', 'billing_b_customers_detail', 'billing_b_customers_form']) {
			await maker.request('DELETE', admin(`/views/${v}`));
		}
		expect((await maker.request('POST', admin('/apps/billing-b/publish'), {})).status).toBe(201);

		const unblocked = await maker.request('POST', admin('/assets/recordType:customers/unshare'), {});
		expect(unblocked.status).toBe(200);
		expect(unblocked.body.targetApp).toEqual({ slug: 'crm-a', name: 'CRM A' });
	});

	it('blocks unsharing a shared table when another shared Library table references it, and blocks when offered in Organisation Library', async () => {
		expect(
			(
				await maker.request('PUT', admin('/tables/accounts'), {
					label: 'Account',
					pluralLabel: 'Accounts',
					fields: [{ label: 'Name', type: 'text', required: true }],
				})
			).status,
		).toBe(201);
		expect(
			(
				await maker.request('PUT', admin('/tables/opportunities'), {
					label: 'Opportunity',
					pluralLabel: 'Opportunities',
					fields: [
						{ label: 'Name', type: 'text', required: true },
						{ label: 'Account', type: 'reference', reference: { targets: ['accounts'], cardinality: 'one' } },
					],
				})
			).status,
		).toBe(201);
		// Sharing opportunities automatically shares accounts too.
		expect((await maker.request('POST', admin('/assets/recordType:opportunities/share'))).status).toBe(201);

		// Attempting to unshare accounts while opportunities remains shared must be blocked!
		const blockedByAsset = await maker.request('POST', admin('/assets/table:accounts/unshare'), {});
		expect(blockedByAsset.status).toBe(422);
		expect(blockedByAsset.body.errors.some((e: any) => e.path === 'table:opportunities')).toBe(true);

		// Unshare opportunities first, then accounts can be published to an Organisation Library (which must block unsharing accounts).
		expect((await maker.request('POST', admin('/assets/recordType:opportunities/unshare'), {})).status).toBe(200);

		// Publish accounts to an Organisation Library → must block unsharing accounts!
		const org = await maker.request('POST', admin('/organisations'), { name: 'Acme Group' });
		expect(org.status).toBe(201);
		expect(
			(
				await maker.request('POST', admin('/organisations/publish'), {
					organisation: org.body.id,
					asset: 'table:accounts',
				})
			).status,
		).toBe(200);

		const blockedByOrg = await maker.request('POST', admin('/assets/table:accounts/unshare'), {});
		expect(blockedByOrg.status).toBe(422);
		expect(blockedByOrg.body.errors.some((e: any) => /organisation library/i.test(e.message))).toBe(true);
	});

	it('creates standalone shared data flows, email flows, and transcription flows from Admin, exposes perUser connections in published consumer apps, and validates unsharing', async () => {
		// 1. Standalone immediately-shared standard data flow via PUT /pipelines/:name
		const stdFlow = await maker.request('PUT', admin('/pipelines/vendor_directory'), {
			label: 'Vendor Directory',
			output: 'vendor_directory_out',
			sources: [{ table: 'vendors', columns: [{ from: 'name', to: 'name' }] }],
			steps: [],
			share: 'flow',
		});
		expect(stdFlow.status).toBe(200);
		expect(stdFlow.body.shared.mode).toBe('flow');

		// 2. Connect Gmail & Google Meet and install synced perUser tables
		const gmailConn = await connectFakeOAuth(maker, 'google-gmail');
		const meetConn = await connectFakeOAuth(maker, 'google-meet');
		const gmailTbl = (await maker.request('POST', admin(`/connections/${gmailConn}/install`), { object: 'emails' }))
			.body.table;
		const meetTbl = (
			await maker.request('POST', admin(`/connections/${meetConn}/install`), { object: 'meeting_notes' })
		).body.table;
		await env.runJobs();

		// 3. Create standalone, immediately-shared Email flow (no `app`!)
		const emailFlow = await maker.request('POST', admin('/pipelines/communications'), {
			name: 'shared_emails_flow',
			label: 'Shared Emails',
			output: 'shared_clean_emails',
			emailTables: [gmailTbl],
			internalDomains: ['acme.com'],
			share: 'flow',
		});
		expect(emailFlow.status).toBe(201);
		expect(emailFlow.body.channel).toBe('email');
		expect(emailFlow.body.shared.mode).toBe('flow');

		// 4. Create standalone, immediately-shared Transcription flow (no `app`!)
		const meetFlow = await maker.request('POST', admin('/pipelines/communications'), {
			name: 'shared_transcripts_flow',
			label: 'Shared Transcriptions',
			output: 'shared_transcripts',
			transcriptTables: [meetTbl],
			share: 'flow',
		});
		expect(meetFlow.status).toBe(201);
		expect(meetFlow.body.channel).toBe('transcription');
		expect(meetFlow.body.shared.mode).toBe('flow');

		// Verify channel classification in workspace pipelines list
		const allFlows = (await maker.request('GET', admin('/pipelines'))).body.items as any[];
		expect(allFlows.find((f) => f.name === 'vendor_directory').channel).toBe('standard');
		expect(allFlows.find((f) => f.name === 'shared_emails_flow').channel).toBe('email');
		expect(allFlows.find((f) => f.name === 'shared_transcripts_flow').channel).toBe('transcription');

		// 5. Future App C adopts the shared Email flow (`flow` mode), publishes, and still discovers `google-gmail` in /_connections!
		expect((await maker.request('PUT', admin('/apps/future-app'), { name: 'Future App', assets: [] })).status).toBe(
			201,
		);
		expect(
			(await maker.request('POST', admin('/apps/future-app/uses'), { asset: 'pipeline:shared_emails_flow' })).status,
		).toBe(200);
		expect((await maker.request('POST', admin('/apps/future-app/publish'), {})).status).toBe(201);

		const pubConns = await maker.request('GET', `/api/w/${ws}/apps/future-app/v1/_connections`);
		expect(pubConns.status).toBe(200);
		expect(pubConns.body.items.some((c: any) => c.connector === 'google-gmail')).toBe(true);

		// 6. Future App D ALSO adopts the shared Email flow → unsharing must now be BLOCKED!
		expect((await maker.request('PUT', admin('/apps/future-app-2'), { name: 'Future App 2', assets: [] })).status).toBe(
			201,
		);
		expect(
			(await maker.request('POST', admin('/apps/future-app-2/uses'), { asset: 'pipeline:shared_emails_flow' })).status,
		).toBe(200);

		const blockedFlow = await maker.request('POST', admin('/assets/pipeline:shared_emails_flow/unshare'), {});
		expect(blockedFlow.status).toBe(422);
		expect(blockedFlow.body.errors.length).toBeGreaterThanOrEqual(2);

		// 7. Standalone Transcription flow (0 apps) can be unshared & deleted via workspace DELETE /pipelines/:name!
		const unsharedMeet = await maker.request('POST', admin('/assets/pipeline:shared_transcripts_flow/unshare'), {});
		expect(unsharedMeet.status).toBe(200);
		expect(unsharedMeet.body.targetApp).toBeNull();

		const deletedMeet = await maker.request('DELETE', admin('/pipelines/shared_transcripts_flow'));
		expect(deletedMeet.status).toBe(200);
		expect(deletedMeet.body.archived).toBe(true);
	});
});
