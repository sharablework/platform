// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * End-to-end integration test for Communications Data Flows (Gmail & Google Meet ingestion),
 * automatic domain/email record attachment (`matchRecords`), reactive target triggers,
 * end-user `/_connections` API, and ADR 0003 3-mode Library sharing.
 */
import { connectorsPort, fakeGoogleGmailHandle, fakeGoogleMeetHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const rows = async (table: string) =>
	(await maker.request('GET', admin(`/records/${table}?limit=100`))).body.items as any[];

async function connectFakeOAuth(client: Client, connector: string, returnTo = '/'): Promise<string> {
	const start = await client.request('POST', admin('/connections/start'), { connector, returnTo });
	expect(start.status).toBe(200);
	const authUrl = new URL(start.body.url);
	const state = authUrl.searchParams.get('state')!;
	const cb = await client.request('GET', `/api/connections/callback?state=${encodeURIComponent(state)}&code=good-code`);
	expect(cb.status).toBe(302);
	const loc = new URL(cb.headers.get('location')!, 'http://localhost');
	return loc.searchParams.get('connected')!;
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

describe('communications data flows (Gmail + Google Meet + record attachment)', () => {
	let gmailTable: string;
	let meetTable: string;
	let bridgeProjectId: string;

	it('connects Gmail & Google Meet, installs synced perUser tables, and syncs clean emails + summary-first meeting notes', async () => {
		const gmailConnId = await connectFakeOAuth(maker, 'google-gmail');
		const meetConnId = await connectFakeOAuth(maker, 'google-meet');

		const gmailInstall = await maker.request('POST', admin(`/connections/${gmailConnId}/install`), {
			object: 'emails',
		});
		expect(gmailInstall.status).toBe(201);
		expect(gmailInstall.body).toMatchObject({ storage: 'synced', userConnection: 'perUser' });
		gmailTable = gmailInstall.body.table;

		const meetInstall = await maker.request('POST', admin(`/connections/${meetConnId}/install`), {
			object: 'meeting_notes',
		});
		expect(meetInstall.status).toBe(201);
		expect(meetInstall.body).toMatchObject({ storage: 'synced', userConnection: 'perUser' });
		meetTable = meetInstall.body.table;

		// Verify deletionStrategy defaulted to 'none' and userConnection to 'perUser'.
		const gmailDef = (await maker.request('GET', admin(`/tables/${gmailTable}`))).body.definition;
		expect(gmailDef.sync.deletionStrategy).toBe('none');
		expect(gmailDef.connection.userConnection).toBe('perUser');

		await env.runJobs();

		const emails = await rows(gmailTable);
		expect(emails.length).toBe(3);
		const bridgeEmail = emails.find((e) => e.subject?.includes('Bridge Renovation'));
		expect(bridgeEmail).toBeDefined();
		expect(bridgeEmail.body.value).not.toContain('Can you confirm the steel date?');
		expect(bridgeEmail.participant_emails).not.toContain('secret-hidden@acme-builders.co.uk');

		const notes = await rows(meetTable);
		expect(notes.length).toBe(2);
		const kickoff = notes.find((n) => n.title?.includes('Contractor Kickoff'));
		expect(kickoff).toBeDefined();
		expect(kickoff.summary.value).toContain('Reviewed crane mobilization');
		// Summary-first: raw transcript is null by default
		expect(kickoff.transcript ?? null).toBeNull();
	});

	it('creates a communications data flow, filters noise, attaches matching emails & meeting notes to Projects, and exposes /_connections', async () => {
		// Create a Projects table & app.
		const projTableRes = await maker.request('PUT', admin('/tables/projects'), {
			label: 'Project',
			pluralLabel: 'Projects',
			storage: 'native',
			capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
			fields: [
				{
					name: 'name',
					label: 'Project name',
					type: 'text',
					required: true,
					createable: true,
					updateable: true,
					role: 'title',
				},
				{
					name: 'contractor_url',
					label: 'Contractor website',
					type: 'url',
					required: false,
					createable: true,
					updateable: true,
				},
				{
					name: 'contractor_email',
					label: 'Contractor email',
					type: 'email',
					required: false,
					createable: true,
					updateable: true,
				},
			],
		});
		expect([200, 201]).toContain(projTableRes.status);

		const appRes = await maker.request('PUT', admin('/apps/pm'), {
			name: 'Project Tracker',
			assets: ['recordType:projects'],
			uses: [],
			updates: 'compatible',
			navigation: [{ kind: 'view', view: 'projects_list', label: 'Projects' }],
			roles: [
				{
					name: 'member',
					label: 'Member',
					default: true,
					permissions: [
						{ recordType: 'projects', operations: { create: true, read: true, update: true, delete: true } },
					],
				},
			],
			audience: { kind: 'workspace' },
			mcp: { enabled: true, toolStyle: 'generic' },
			api: { enabled: true },
		});
		expect([200, 201]).toContain(appRes.status);

		// Add a Project whose contractor website domain is acme-builders.co.uk.
		const created = await maker.request('POST', admin('/records/projects'), {
			name: 'Bridge Renovation',
			contractor_url: 'https://www.acme-builders.co.uk/services',
		});
		expect(created.status).toBe(201);
		bridgeProjectId = created.body.id;

		// Create the communications data flow combining Gmail + Google Meet with ingestPolicy.
		const flowRes = await maker.request('PUT', admin('/apps/pm/pipelines/comms_hub'), {
			label: 'Project communications',
			kind: 'communications',
			output: 'communications',
			sources: [
				{
					table: gmailTable,
					columns: [
						{ from: 'message_id', to: 'external_key' },
						{ from: 'subject', to: 'title' },
						{ from: 'sent_at', to: 'occurred_at' },
						{ from: 'snippet', to: 'snippet' },
						{ from: 'body', to: 'content' },
						{ from: 'from_email', to: 'from_email' },
						{ from: 'participant_emails', to: 'participant_emails' },
						{ from: 'participant_domains', to: 'participant_domains' },
						{ from: 'signals', to: 'signals' },
					],
				},
				{
					table: meetTable,
					columns: [
						{ from: 'calendar_event_id', to: 'external_key' },
						{ from: 'title', to: 'title' },
						{ from: 'meeting_at', to: 'occurred_at' },
						{ from: 'snippet', to: 'snippet' },
						{ from: 'summary', to: 'content' },
						{ from: 'organizer_email', to: 'from_email' },
						{ from: 'participant_emails', to: 'participant_emails' },
						{ from: 'participant_domains', to: 'participant_domains' },
						{ from: 'signals', to: 'signals' },
					],
				},
			],
			steps: [
				{ step: 'dedupe', keys: ['external_key'], keep: 'mostComplete' },
				{
					step: 'ingestPolicy',
					channel: 'communications',
					fields: {
						from: 'from_email',
						participants: 'participant_emails',
						domains: 'participant_domains',
						subject: 'title',
						signals: 'signals',
					},
					internalDomains: ['sharable.example'],
					rules: { skipDrafts: true, skipAutomated: true, skipInternalOnly: true, mode: 'live' },
					extractDomainsTo: 'matched_domains',
				},
			],
		});
		expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(200);
		await env.runJobs();

		// Attach communications to `projects` via Admin API (auto-discovers contractor_url & contractor_email + adds DetailView section).
		const attachRes = await maker.request('POST', admin('/apps/pm/pipelines/comms_hub/attach'), {
			targetTable: 'projects',
			ignoreDomains: ['sharable.example'],
			viewMode: 'feed',
			addDetailSection: true,
		});
		expect(attachRes.status).toBe(200);
		expect(attachRes.body).toMatchObject({
			pipeline: 'comms_hub',
			output: 'communications',
			downstream: false,
			matchedFields: ['contractor_url', 'contractor_email'],
		});
		await env.runJobs();

		// Only the 2 external communications (Bridge email + Kickoff meeting notes) survive ingestPolicy; internal & newsletter skipped!
		const comms = await rows('communications');
		expect(comms).toHaveLength(2);
		for (const c of comms) {
			expect(c.projects).toEqual([{ id: bridgeProjectId, display: 'Bridge Renovation' }]);
		}

		// Verify the DetailView gained the `related` Communications section with `feed` mode list view.
		const projDetail = (await maker.request('GET', admin('/views/projects_detail'))).body.definition;
		expect(projDetail.sections.some((s: any) => s.kind === 'related' && s.recordType === 'communications')).toBe(true);

		// Verify querying via the App Data API with the exact `related` filter (`eq` on many-reference) returns both items.
		const relatedRes = await maker.request(
			'GET',
			`/api/w/${ws}/apps/pm/preview/v1/communications?filter=${encodeURIComponent(JSON.stringify({ field: 'projects', op: 'eq', value: bridgeProjectId }))}`,
		);
		expect(relatedRes.status).toBe(200);
		expect(relatedRes.body.items).toHaveLength(2);

		// Verify end-user `/_connections` preview endpoint surfaces Gmail & Google Meet with `preview: true`.
		const connsRes = await maker.request('GET', `/api/w/${ws}/apps/pm/preview/v1/_connections`);
		expect(connsRes.status).toBe(200);
		expect(connsRes.body.preview).toBe(true);
		expect(connsRes.body.items.map((i: any) => i.connector).sort()).toEqual(['google-gmail', 'google-meet']);
	});

	it('shares a communications flow to the Library (ADR 0003) and lets a second app attach via an uncoupled downstream flow', async () => {
		// Create a clean unattached communications flow and share it with mode: 'flow'.
		const sharedRes = await maker.request('PUT', admin('/apps/pm/pipelines/shared_comms'), {
			label: 'Shared communications',
			kind: 'communications',
			output: 'shared_comms_out',
			sources: [
				{
					table: gmailTable,
					columns: [
						{ from: 'message_id', to: 'external_key' },
						{ from: 'subject', to: 'title' },
						{ from: 'sent_at', to: 'occurred_at' },
						{ from: 'snippet', to: 'snippet' },
						{ from: 'from_email', to: 'from_email' },
						{ from: 'participant_emails', to: 'participant_emails' },
						{ from: 'participant_domains', to: 'participant_domains' },
					],
				},
			],
			steps: [{ step: 'dedupe', keys: ['external_key'], keep: 'mostComplete' }],
		});
		expect(sharedRes.status).toBe(200);
		await env.runJobs();

		const share = await maker.request('POST', admin('/assets/pipeline:shared_comms/share'), { mode: 'flow' });
		expect([200, 201]).toContain(share.status);

		// Second app uses the shared communications flow and attaches it to its own `vendors` table.
		await maker.request('PUT', admin('/tables/vendors'), {
			label: 'Vendor',
			pluralLabel: 'Vendors',
			storage: 'native',
			capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
			fields: [
				{
					name: 'name',
					label: 'Vendor name',
					type: 'text',
					required: true,
					createable: true,
					updateable: true,
					role: 'title',
				},
				{ name: 'website', label: 'Website', type: 'url', required: false, createable: true, updateable: true },
			],
		});
		await maker.request('PUT', admin('/apps/procurement'), {
			name: 'Procurement',
			assets: ['recordType:vendors'],
			uses: [],
			updates: 'compatible',
			navigation: [{ kind: 'view', view: 'vendors_list', label: 'Vendors' }],
			roles: [],
			audience: { kind: 'workspace' },
			mcp: { enabled: true, toolStyle: 'generic' },
			api: { enabled: true },
		});
		const use = await maker.request('POST', admin('/apps/procurement/uses'), {
			asset: 'pipeline:shared_comms',
			scaffold: false,
		});
		expect(use.status).toBe(200);

		const vendor = await maker.request('POST', admin('/records/vendors'), {
			name: 'Acme Builders',
			website: 'https://acme-builders.co.uk',
		});
		expect(vendor.status).toBe(201);

		const attachDownstream = await maker.request('POST', admin('/apps/procurement/pipelines/shared_comms/attach'), {
			targetTable: 'vendors',
			ignoreDomains: ['sharable.example'],
		});
		expect(attachDownstream.status).toBe(200);
		expect(attachDownstream.body.downstream).toBe(true);
		await env.runJobs();

		const vendorComms = await rows(attachDownstream.body.output);
		const acmeMsg = vendorComms.find((r) => r.title?.includes('Bridge Renovation'));
		expect(acmeMsg.vendors).toEqual([{ id: vendor.body.id, display: 'Acme Builders' }]);
	});
});
