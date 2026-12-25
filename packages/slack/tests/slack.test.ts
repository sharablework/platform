import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PageDef, ResolvedRecordType, ResolvedView } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import {
	createSlackExtension,
	decodeExternalRef,
	decryptSecret,
	encodeRecordRef,
	encryptSecret,
	MemorySlackStore,
	parseSharableUrl,
	renderDashboardSvg,
	type SharableAppRuntime,
	type SharableQueryResult,
	type SharableRecord,
	signSlackRequest,
	signToken,
	verifySlackSignature,
	verifyToken,
} from '../src/index.ts';

const SIGNING_SECRET = 'test_slack_signing_secret_12345';
const WEB_URL = 'https://app.sharable.test';
const API_URL = 'https://api.sharable.test';
const EXT_URL = 'https://api.sharable.test/api/slack';

function makeDealRecordType(): ResolvedRecordType {
	return {
		id: 'rt_deal',
		name: 'deal',
		label: 'Deal',
		pluralLabel: 'Deals',
		description: 'Sales opportunities',
		table: { id: 'tbl_deal', name: 'deals', storage: 'native' },
		operations: { create: true, read: true, update: true, delete: true },
		display: {
			title: { field: 'name' },
			cardFields: ['stage', 'amount', 'due_date', 'account'],
		},
		ai: {
			expose: true,
			guidance: {},
			confirmWrites: { create: false, update: false, delete: false },
		},
		validations: [],
		actions: ['mark_won'],
		fields: [
			{
				id: 'fld_name',
				name: 'name',
				label: 'Deal Name',
				type: 'text',
				constraints: {},
				allowCustom: false,
				required: true,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				role: 'title',
				capabilities: { filter: ['eq', 'contains'], sort: true, aggregate: false, search: true },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
			{
				id: 'fld_stage',
				name: 'stage',
				label: 'Stage',
				type: 'select',
				constraints: {},
				options: [
					{ value: 'qualified', label: 'Qualified', color: 'blue' },
					{ value: 'proposal', label: 'Proposal', color: 'yellow' },
					{ value: 'won', label: 'Closed Won', color: 'green' },
				],
				allowCustom: false,
				required: true,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				role: 'status',
				capabilities: { filter: ['eq', 'in'], sort: true, aggregate: true, search: false },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
			{
				id: 'fld_amount',
				name: 'amount',
				label: 'Amount',
				type: 'currency',
				constraints: { currencyCode: 'USD', scale: 0, min: 0 },
				allowCustom: false,
				required: false,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				capabilities: { filter: ['gt', 'lt'], sort: true, aggregate: false, search: false },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
			{
				id: 'fld_due',
				name: 'due_date',
				label: 'Close Date',
				type: 'date',
				constraints: {},
				allowCustom: false,
				required: false,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				capabilities: { filter: ['between'], sort: true, aggregate: true, search: false },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
			{
				id: 'fld_account',
				name: 'account',
				label: 'Account',
				type: 'reference',
				reference: { targets: ['account'], cardinality: 'one' },
				constraints: {},
				allowCustom: false,
				required: false,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				capabilities: { filter: ['eq'], sort: false, aggregate: true, search: false },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
		],
	};
}

function makeAccountRecordType(): ResolvedRecordType {
	return {
		id: 'rt_account',
		name: 'account',
		label: 'Account',
		pluralLabel: 'Accounts',
		table: { id: 'tbl_account', name: 'accounts', storage: 'native' },
		operations: { create: true, read: true, update: true, delete: false },
		display: { title: { field: 'name' }, cardFields: ['name'] },
		ai: { expose: true, guidance: {}, confirmWrites: { create: false, update: false, delete: false } },
		validations: [],
		actions: [],
		fields: [
			{
				id: 'fld_aname',
				name: 'name',
				label: 'Account Name',
				type: 'text',
				constraints: {},
				allowCustom: false,
				required: true,
				createable: true,
				updateable: true,
				readOnly: false,
				computed: false,
				volatile: false,
				role: 'title',
				capabilities: { filter: ['eq', 'contains'], sort: true, aggregate: false, search: true },
				classification: { level: 'internal', labels: [], source: 'default' },
			},
		],
	};
}

function makeDashboardPage(): PageDef {
	return {
		id: 'pg_pipeline',
		name: 'pipeline',
		label: 'Sales Pipeline',
		path: '/pipeline',
		kind: 'dashboard',
		parameters: [
			{ name: 'region', label: 'Region', type: 'text', field: 'region' },
			{ name: 'close_date', label: 'Close Date', type: 'date', field: 'due_date' },
		],
		seo: { title: 'Sales Pipeline Overview', description: 'Live Q4 sales pipeline and deals.' },
		layout: {
			columns: 12,
			rows: [
				{
					cells: [
						{
							span: 4,
							block: {
								kind: 'metric',
								title: 'Total Pipeline',
								query: 'pipeline_total',
								measure: 'total_amount',
								format: 'currency',
								compare: { query: 'pipeline_prev', measure: 'total_amount' },
							},
						},
						{
							span: 4,
							block: {
								kind: 'metric',
								title: 'Open Deals',
								query: 'pipeline_total',
								measure: 'deal_count',
								format: 'number',
							},
						},
					],
				},
				{
					cells: [
						{
							span: 6,
							block: {
								kind: 'chart',
								title: 'Pipeline by Stage',
								query: 'by_stage',
								chart: 'bar',
								x: 'stage',
								series: ['total_amount'],
							},
						},
						{
							span: 6,
							block: {
								kind: 'chart',
								title: 'Share by Stage',
								query: 'by_stage',
								chart: 'pie',
								x: 'stage',
								series: ['total_amount'],
							},
						},
					],
				},
				{
					cells: [{ span: 12, block: { kind: 'view', title: 'Top Deals', view: 'all_deals' } }],
				},
			],
		},
	};
}

function makeRuntime(overrides: Partial<SharableAppRuntime> = {}): SharableAppRuntime {
	const deal = makeDealRecordType();
	const account = makeAccountRecordType();
	const listView: ResolvedView = {
		view: {
			kind: 'list',
			id: 'vw_deals',
			name: 'all_deals',
			label: 'All Deals',
			recordType: 'deal',
			modes: ['table', 'board', 'cards'],
			defaultMode: 'table',
			columns: [{ field: 'name' }, { field: 'stage' }, { field: 'amount' }],
			board: { groupField: 'stage' },
			totals: [{ field: 'amount', fn: 'sum' }],
		},
		recordType: deal,
	};
	return {
		app: {
			id: 'app_crm',
			slug: 'crm',
			name: 'Acme CRM',
			description: 'Team deal tracker',
			home: 'page:pipeline',
			navigation: [
				{ kind: 'page', page: 'pipeline' },
				{ kind: 'view', view: 'all_deals' },
			],
		},
		audience: 'workspace',
		canBuild: true,
		roles: ['owner'],
		recordTypes: { deal, account },
		views: { all_deals: listView },
		pages: { pipeline: makeDashboardPage() },
		members: [{ id: 'mem_1', displayName: 'Alice' }],
		timeZone: 'UTC',
		actions: [{ name: 'mark_won', label: 'Mark Won', recordType: 'deal', bulk: false, inputs: [] }],
		...overrides,
	};
}

function createSignedSlackReq(path: string, body: string, contentType = 'application/json') {
	const ts = String(Math.floor(Date.now() / 1000));
	const sig = signSlackRequest(SIGNING_SECRET, ts, body);
	return new Request(`http://localhost${path}`, {
		method: 'POST',
		headers: {
			'content-type': contentType,
			'x-slack-request-timestamp': ts,
			'x-slack-signature': sig,
		},
		body,
	});
}

function setupHarness(
	opts: {
		failBlocksOnce?: boolean;
		publicApp?: boolean;
		viewerUnauthorized?: boolean;
		patchValidationError?: boolean;
	} = {},
) {
	const store = new MemorySlackStore();
	const slackCalls: { method: string; body: Record<string, unknown> }[] = [];
	const sharableCalls: { method: string; path: string; auth?: string | null; body?: unknown }[] = [];
	let unfurlAttempts = 0;

	const runtime = makeRuntime({ audience: opts.publicApp ? 'public' : 'workspace' });
	const deals: Record<string, SharableRecord> = {
		rec_1: {
			id: 'rec_1',
			version: 1,
			created_at: '2026-10-01T00:00:00Z',
			updated_at: '2026-12-01T12:00:00Z',
			created_by: 'mem_1',
			updated_by: 'mem_1',
			archived_at: null,
			name: 'Borant Enterprise Renewal',
			stage: 'proposal',
			amount: 125000,
			due_date: '2026-12-30',
			account: { id: 'acc_1', display: 'Borant Corp' },
		},
	};

	const queries: Record<string, SharableQueryResult> = {
		pipeline_total: {
			recordType: 'deal',
			columns: [
				{ name: 'total_amount', label: 'Total Amount', type: 'currency', kind: 'measure', fn: 'sum', field: 'amount' },
				{ name: 'deal_count', label: 'Deals', type: 'number', kind: 'measure', fn: 'count' },
			],
			rows: [{ total_amount: 250000, deal_count: 8 }],
			labels: {},
		},
		pipeline_prev: {
			recordType: 'deal',
			columns: [
				{ name: 'total_amount', label: 'Total Amount', type: 'currency', kind: 'measure', fn: 'sum', field: 'amount' },
			],
			rows: [{ total_amount: 200000 }],
			labels: {},
		},
		by_stage: {
			recordType: 'deal',
			columns: [
				{ name: 'stage', label: 'Stage', type: 'select', kind: 'group', field: 'stage' },
				{ name: 'total_amount', label: 'Amount', type: 'currency', kind: 'measure', fn: 'sum', field: 'amount' },
			],
			rows: [
				{ stage: 'qualified', total_amount: 60000 },
				{ stage: 'proposal', total_amount: 125000 },
				{ stage: 'won', total_amount: 65000 },
			],
			labels: { stage: { qualified: 'Qualified', proposal: 'Proposal', won: 'Closed Won' } },
		},
	};

	const sharableFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const req = input instanceof Request ? input : new Request(input, init);
		const url = new URL(req.url);
		const auth = req.headers.get('authorization');
		const rawBody = req.method !== 'GET' && req.method !== 'HEAD' ? await req.text() : '';
		const jsonBody = rawBody ? JSON.parse(rawBody) : undefined;
		sharableCalls.push({ method: req.method, path: `${url.pathname}${url.search}`, auth, body: jsonBody });

		const json = (data: unknown, status = 200) =>
			new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

		if (url.pathname === '/api/sites/resolve' && url.searchParams.get('host') === 'crm.acme.com') {
			return json({ workspace: 'acme', app: 'crm' });
		}
		if (url.pathname === '/api/me') {
			if (!auth) return json({ title: 'Unauthorized' }, 401);
			return json({
				user: { id: 'u_alice', name: 'Alice', email: 'alice@acme.com' },
				workspaces: [
					{ id: 'ws_acme', slug: 'acme', name: 'Acme Sales' },
					{ id: 'ws_ops', slug: 'ops', name: 'Acme Ops' },
				],
			});
		}
		if (url.pathname === '/api/auth/sign-in/email') {
			return new Response(JSON.stringify({ token: 'tok_alice_signed_in' }), {
				status: 200,
				headers: { 'content-type': 'application/json', 'set-auth-token': 'tok_alice_signed_in' },
			});
		}
		if (url.pathname === '/api/auth/get-session') {
			const cookie = new Headers(init?.headers).get('cookie') ?? '';
			if (!cookie.includes('better-auth.session_token=valid_cookie')) return json(null, 200);
			return new Response(
				JSON.stringify({
					session: { token: 'tok_alice_cookie' },
					user: { id: 'u_alice', name: 'Alice', email: 'alice@acme.com' },
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);
		}
		if (url.pathname.match(/^\/api\/w\/[^/]+\/apps$/)) {
			if (!auth) return json({ title: 'Unauthorized' }, 401);
			return json({
				items: [{ id: 'app_crm', slug: 'crm', name: 'Acme CRM', description: 'Team deal tracker', canBuild: true }],
			});
		}
		if (url.pathname.startsWith('/api/access-requests/')) {
			if (!auth) return json({ title: 'Unauthorized' }, 401);
			return json({ ok: true }, 201);
		}
		// App Data API routes
		const appMatch = /^\/api\/w\/([^/]+)\/apps\/([^/]+)\/v1(.*)$/.exec(url.pathname);
		if (appMatch) {
			const rest = appMatch[3];
			if (!opts.publicApp && !auth) return json({ title: 'Unauthorized' }, 401);
			if (opts.viewerUnauthorized && auth === 'Bearer tok_bob') {
				return json({ title: 'Forbidden', detail: 'No access to this app.' }, 403);
			}
			if (rest === '/_runtime') return json(runtime);
			if (rest.startsWith('/_queries/')) {
				const qName = rest.slice('/_queries/'.length);
				return queries[qName] ? json(queries[qName]) : json({ title: 'Not found' }, 404);
			}
			if (rest === '/_actions/mark_won' && req.method === 'POST') {
				deals.rec_1 = { ...deals.rec_1, stage: 'won', updated_at: '2026-12-15T00:00:00Z' };
				return json({ status: 'succeeded', run: 'run_1' });
			}
			if (rest === '/deal/rec_1' && req.method === 'GET') return json(deals.rec_1);
			if (rest === '/deal/rec_1' && req.method === 'PATCH') {
				if (opts.patchValidationError) {
					return json(
						{
							title: 'Validation failed',
							detail: 'Invalid fields',
							errors: [{ path: 'amount', message: 'Must be positive' }],
						},
						422,
					);
				}
				deals.rec_1 = { ...deals.rec_1, ...(jsonBody as Record<string, unknown>), version: deals.rec_1.version + 1 };
				return json(deals.rec_1);
			}
			if (rest === '/deal' && req.method === 'GET') {
				return json({ items: [deals.rec_1], nextCursor: null, total: 1, totals: { amount: 125000 } });
			}
			if (rest === '/deal' && req.method === 'POST') {
				const created: SharableRecord = {
					id: 'rec_new',
					version: 1,
					created_at: '2026-12-17T00:00:00Z',
					updated_at: '2026-12-17T00:00:00Z',
					created_by: 'mem_1',
					updated_by: 'mem_1',
					archived_at: null,
					...(jsonBody as Record<string, unknown>),
				};
				deals.rec_new = created;
				return json(created, 201);
			}
			if (rest === '/account' && req.method === 'GET') {
				return json({
					items: [
						{
							id: 'acc_1',
							version: 1,
							created_at: '2026-10-01T00:00:00Z',
							updated_at: '2026-10-01T00:00:00Z',
							created_by: 'mem_1',
							updated_by: 'mem_1',
							archived_at: null,
							name: 'Borant Corp',
						},
					],
					nextCursor: null,
				});
			}
		}
		return json({ title: 'Not found' }, 404);
	};

	const slackFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const method = url.split('/').pop() ?? '';
		const raw = typeof init?.body === 'string' ? init.body : '';
		const body = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : { raw };
		slackCalls.push({ method, body });

		if (method === 'chat.unfurl' && opts.failBlocksOnce && body.unfurls) {
			unfurlAttempts++;
			if (unfurlAttempts === 1) {
				return new Response(JSON.stringify({ ok: false, error: 'invalid_blocks' }), { status: 200 });
			}
		}
		return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
	};

	const pending: Promise<void>[] = [];
	const app = createSlackExtension({
		clientId: 'client_123',
		clientSecret: 'secret_456',
		signingSecret: SIGNING_SECRET,
		sharableApiUrl: API_URL,
		sharableWebUrl: WEB_URL,
		extensionBaseUrl: EXT_URL,
		store,
		sharableFetch,
		slackFetch,
		runBackground: (fn) => {
			pending.push(fn());
		},
	});

	const flush = async () => {
		await Promise.all(pending.splice(0));
	};

	const seedDefaultInstallAndUser = async () => {
		await store.saveInstallation({
			teamId: 'T_MULTI',
			teamName: 'Acme Slack',
			botToken: 'xoxb-test-token',
			scopes: ['links:read', 'links:write', 'chat:write', 'mcp:connect'],
			installedAt: '2026-12-01T00:00:00Z',
		});
		await store.saveUserLink({
			slackTeamId: 'T_MULTI',
			slackUserId: 'U_ALICE',
			sharableUserId: 'u_alice',
			sharableEmail: 'alice@acme.com',
			sharableName: 'Alice',
			sharableToken: 'tok_alice',
			connectedAt: '2026-12-01T00:00:00Z',
		});
	};

	return { app, store, slackCalls, sharableCalls, flush, seedDefaultInstallAndUser, deals };
}

describe('crypto & verification', () => {
	it('verifies valid Slack signatures and rejects tampered or stale timestamps', () => {
		const ts = '1700000000';
		const body = '{"type":"event_callback"}';
		const sig = signSlackRequest(SIGNING_SECRET, ts, body);
		expect(
			verifySlackSignature({
				signingSecret: SIGNING_SECRET,
				timestamp: ts,
				signature: sig,
				rawBody: body,
				nowSeconds: 1700000100,
			}),
		).toBe(true);
		expect(
			verifySlackSignature({
				signingSecret: SIGNING_SECRET,
				timestamp: ts,
				signature: sig,
				rawBody: `${body} `,
				nowSeconds: 1700000100,
			}),
		).toBe(false);
		expect(
			verifySlackSignature({
				signingSecret: SIGNING_SECRET,
				timestamp: ts,
				signature: sig,
				rawBody: body,
				nowSeconds: 1700000900,
			}),
		).toBe(false);
	});

	it('signs/verifies expiring tokens and round-trips AES-256-GCM secrets', () => {
		const tok = signToken({ user: 'U1' }, SIGNING_SECRET, 60, 1_000_000);
		expect(verifyToken<{ user: string }>(tok, SIGNING_SECRET, 1_030_000)?.user).toBe('U1');
		expect(verifyToken(tok, SIGNING_SECRET, 1_090_000)).toBeUndefined();

		const enc = encryptSecret('xoxb-super-secret', SIGNING_SECRET);
		expect(enc.startsWith('v2:')).toBe(true);
		expect(enc).not.toContain('xoxb-super-secret');
		expect(decryptSecret(enc, SIGNING_SECRET)).toBe('xoxb-super-secret');
	});
});

describe('Sharable URL parser & external_ref', () => {
	it('parses records, peeked records, dashboards with filters, lists, forms, proposals, and custom domains', async () => {
		const peek = await parseSharableUrl(`${WEB_URL}/w/acme/a/crm/v/all_deals?open=deal:rec_1&from=mem_1`, {
			webUrl: WEB_URL,
		});
		expect(peek).toMatchObject({
			kind: 'record',
			workspace: 'acme',
			app: 'crm',
			recordType: 'deal',
			recordId: 'rec_1',
			from: 'mem_1',
			sourceView: 'all_deals',
		});

		const dash = await parseSharableUrl(`${WEB_URL}/w/acme/a/crm/pg/pipeline?f.region=EMEA&f.close_date=thisQuarter`, {
			webUrl: WEB_URL,
		});
		expect(dash).toMatchObject({
			kind: 'page',
			page: 'pipeline',
			filters: { region: 'EMEA', close_date: 'thisQuarter' },
		});

		const list = await parseSharableUrl(
			`${WEB_URL}/w/acme/a/crm/v/all_deals?mode=board&tab=1&q=borant&sort=amount:desc&f.stage=proposal`,
			{ webUrl: WEB_URL },
		);
		expect(list).toMatchObject({
			kind: 'view',
			view: 'all_deals',
			mode: 'board',
			tab: 1,
			search: 'borant',
			sort: 'amount:desc',
			filters: { stage: 'proposal' },
		});

		const form = await parseSharableUrl(`${WEB_URL}/w/acme/a/crm/r/deal/new`, { webUrl: WEB_URL });
		expect(form).toMatchObject({ kind: 'form', mode: 'create', recordType: 'deal' });

		const custom = await parseSharableUrl('https://crm.acme.com/pg/pipeline?f.region=US', {
			webUrl: WEB_URL,
			resolveSite: async (host) => (host === 'crm.acme.com' ? { workspace: 'acme', app: 'crm' } : undefined),
		});
		expect(custom).toMatchObject({
			kind: 'page',
			workspace: 'acme',
			app: 'crm',
			page: 'pipeline',
			filters: { region: 'US' },
		});

		const ref = encodeRecordRef('acme', 'crm', 'deal', 'rec_1');
		expect(decodeExternalRef(ref)).toEqual({
			kind: 'record',
			workspace: 'acme',
			app: 'crm',
			recordType: 'deal',
			recordId: 'rec_1',
		});
	});
});

describe('Work Objects unfurl, Flexpane, inline editing, and Request Access', () => {
	it('unfurls a shared record link as a Work Object with summary fields, tag color, entity_ref, and actions', async () => {
		const { app, slackCalls, flush, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();

		const url = `${WEB_URL}/w/acme/a/crm/r/deal/rec_1`;
		const body = JSON.stringify({
			type: 'event_callback',
			team_id: 'T_MULTI',
			event: {
				type: 'link_shared',
				channel: 'C_SALES',
				user: 'U_ALICE',
				message_ts: '170000.001',
				source: 'conversations_history',
				links: [{ domain: 'app.sharable.test', url }],
			},
		});
		const res = await app.fetch(createSignedSlackReq('/events', body));
		expect(res.status).toBe(200);
		await flush();

		const unfurl = slackCalls.find((c) => c.method === 'chat.unfurl');
		expect(unfurl).toBeDefined();
		const entities = (unfurl!.body.metadata as { entities: Record<string, unknown>[] }).entities;
		expect(entities).toHaveLength(1);
		expect(entities[0].entity_type).toBe('slack#/entities/task');
		const ep = entities[0].entity_payload as Record<string, unknown>;
		expect((ep.attributes as { title: { text: string } }).title.text).toBe('Borant Enterprise Renewal');
		expect((ep.fields as { status: { value: string; tag_color: string } }).status).toMatchObject({
			value: 'Proposal',
			tag_color: 'yellow',
		});
		const custom = ep.custom_fields as { key: string; type: string; value?: unknown }[];
		expect(custom.find((f) => f.key === 'amount')?.value).toBe('$125,000');
		expect(custom.find((f) => f.key === 'account')?.type).toBe('slack#/types/entity_ref');
	});

	it('serves links from multiple Sharable workspaces through one Slack workspace installation', async () => {
		const { app, sharableCalls, flush, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();

		const body = JSON.stringify({
			type: 'event_callback',
			team_id: 'T_MULTI',
			event: {
				type: 'link_shared',
				channel: 'C_GEN',
				user: 'U_ALICE',
				message_ts: '170000.002',
				links: [
					{ domain: 'app.sharable.test', url: `${WEB_URL}/w/acme/a/crm/r/deal/rec_1` },
					{ domain: 'app.sharable.test', url: `${WEB_URL}/w/ops/a/crm/r/deal/rec_1` },
				],
			},
		});
		await app.fetch(createSignedSlackReq('/events', body));
		await flush();

		expect(sharableCalls.some((c) => c.path.includes('/api/w/acme/apps/crm/v1/deal/rec_1'))).toBe(true);
		expect(sharableCalls.some((c) => c.path.includes('/api/w/ops/apps/crm/v1/deal/rec_1'))).toBe(true);
	});

	it('presents editable Flexpane for authorized viewer and Request Access partial view for unauthorized viewer', async () => {
		const { app, store, slackCalls, sharableCalls, seedDefaultInstallAndUser } = setupHarness({
			viewerUnauthorized: true,
		});
		await seedDefaultInstallAndUser();
		await store.saveUserLink({
			slackTeamId: 'T_MULTI',
			slackUserId: 'U_BOB',
			sharableUserId: 'u_bob',
			sharableEmail: 'bob@acme.com',
			sharableName: 'Bob',
			sharableToken: 'tok_bob',
			connectedAt: '2026-12-01T00:00:00Z',
		});

		// 1. Alice (authorized) gets editable Flexpane
		const aliceEvt = JSON.stringify({
			type: 'event_callback',
			team_id: 'T_MULTI',
			event: {
				type: 'entity_details_requested',
				user: 'U_ALICE',
				trigger_id: 'trig_alice',
				external_ref: encodeRecordRef('acme', 'crm', 'deal', 'rec_1'),
				entity_url: `${WEB_URL}/w/acme/a/crm/r/deal/rec_1`,
			},
		});
		await app.fetch(createSignedSlackReq('/events', aliceEvt));
		const aliceCall = slackCalls.find(
			(c) => c.method === 'entity.presentDetails' && c.body.trigger_id === 'trig_alice',
		);
		const meta = aliceCall!.body.metadata as {
			entity_payload: {
				fields: Record<string, { edit?: { enabled: boolean } }>;
				custom_fields: { key: string; edit?: { enabled: boolean } }[];
			};
		};
		expect(meta.entity_payload.fields.status.edit?.enabled).toBe(true);
		expect(meta.entity_payload.custom_fields.find((f) => f.key === 'amount')?.edit?.enabled).toBe(true);

		// 2. Bob (unauthorized) gets `custom_partial_view` Request Access card
		const bobEvt = JSON.stringify({
			type: 'event_callback',
			team_id: 'T_MULTI',
			event: {
				type: 'entity_details_requested',
				user: 'U_BOB',
				trigger_id: 'trig_bob',
				external_ref: encodeRecordRef('acme', 'crm', 'deal', 'rec_1'),
				app_unfurl_url: `${WEB_URL}/w/acme/a/crm/r/deal/rec_1?from=mem_1`,
			},
		});
		await app.fetch(createSignedSlackReq('/events', bobEvt));
		const bobCall = slackCalls.find((c) => c.method === 'entity.presentDetails' && c.body.trigger_id === 'trig_bob');
		const err = bobCall!.body.error as { status: string; actions: { action_id: string; value: string }[] };
		expect(err.status).toBe('custom_partial_view');
		expect(err.actions[0].action_id).toBe('sharable_request_access');

		// 3. Bob clicks "Request access" → calls POST /api/access-requests/acme/crm with `from: 'mem_1'`
		const clickPayload = new URLSearchParams({
			payload: JSON.stringify({
				type: 'block_actions',
				team: { id: 'T_MULTI' },
				user: { id: 'U_BOB' },
				trigger_id: 'trig_bob_2',
				actions: [{ action_id: 'sharable_request_access', value: err.actions[0].value }],
			}),
		}).toString();
		await app.fetch(createSignedSlackReq('/interactions', clickPayload, 'application/x-www-form-urlencoded'));
		const reqCall = sharableCalls.find((c) => c.method === 'POST' && c.path === '/api/access-requests/acme/crm');
		expect(reqCall?.body).toMatchObject({ from: 'mem_1' });
	});

	it('applies Flexpane inline edits via PATCH and surfaces 422 validation errors inline', async () => {
		const okHarness = setupHarness();
		await okHarness.seedDefaultInstallAndUser();

		const submitForm = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				trigger_id: 'trig_edit',
				view: {
					type: 'entity_detail',
					external_ref: encodeRecordRef('acme', 'crm', 'deal', 'rec_1'),
					state: {
						values: {
							amount: { 'amount.input': { type: 'number_input', value: '175000' } },
							stage: { 'stage.input': { type: 'static_select', selected_option: { value: 'won' } } },
						},
					},
				},
			}),
		}).toString();
		const res = await okHarness.app.fetch(
			createSignedSlackReq('/interactions', submitForm, 'application/x-www-form-urlencoded'),
		);
		expect(res.status).toBe(200);
		expect(okHarness.deals.rec_1.amount).toBe(175000);
		expect(okHarness.deals.rec_1.stage).toBe('won');
		expect(okHarness.slackCalls.some((c) => c.method === 'entity.presentDetails')).toBe(true);

		// Validation error path
		const errHarness = setupHarness({ patchValidationError: true });
		await errHarness.seedDefaultInstallAndUser();
		const errRes = await errHarness.app.fetch(
			createSignedSlackReq('/interactions', submitForm, 'application/x-www-form-urlencoded'),
		);
		expect(await errRes.json()).toEqual({ response_action: 'errors', errors: { amount: 'Must be positive' } });
	});
});

describe('Zero-browser inline dashboards, lists, forms, Standardized Auth, and Slackbot MCP', () => {
	it('unfurls a filtered dashboard inline with layout KPIs, native data_visualization charts, and data_table — with automatic invalid_blocks fallback', async () => {
		const { app, slackCalls, sharableCalls, flush, seedDefaultInstallAndUser } = setupHarness({ failBlocksOnce: true });
		await seedDefaultInstallAndUser();

		const dashUrl = `${WEB_URL}/w/acme/a/crm/pg/pipeline?f.region=EMEA&f.close_date=thisQuarter`;
		const body = JSON.stringify({
			type: 'event_callback',
			team_id: 'T_MULTI',
			event: {
				type: 'link_shared',
				channel: 'C_EXEC',
				user: 'U_ALICE',
				message_ts: '170000.010',
				links: [{ domain: 'app.sharable.test', url: dashUrl }],
			},
		});
		await app.fetch(createSignedSlackReq('/events', body));
		await flush();

		// Verified pageFilter was forwarded to Sharable's `_queries/:query` endpoint
		const qCall = sharableCalls.find((c) => c.path.includes('/_queries/pipeline_total'));
		expect(qCall?.path).toContain('pageFilter=');
		expect(decodeURIComponent(qCall!.path)).toContain('EMEA');

		// First attempt used native 2026 Block Kit (`layout`, 2x `data_visualization`, `data_table`)
		const unfurlCalls = slackCalls.filter((c) => c.method === 'chat.unfurl');
		expect(unfurlCalls).toHaveLength(2); // retried with legacy fallback after simulated `invalid_blocks`
		const richBlocks = (unfurlCalls[0].body.unfurls as Record<string, { blocks: { type: string }[] }>)[dashUrl].blocks;
		expect(richBlocks.some((b) => b.type === 'layout')).toBe(true);
		expect(richBlocks.filter((b) => b.type === 'data_visualization')).toHaveLength(2);
		expect(richBlocks.some((b) => b.type === 'data_table')).toBe(true);
		// Fallback used universally supported classic blocks
		const fallbackBlocks = (unfurlCalls[1].body.unfurls as Record<string, { blocks: { type: string }[] }>)[dashUrl]
			.blocks;
		expect(fallbackBlocks.some((b) => b.type === 'data_visualization')).toBe(false);
		expect(fallbackBlocks.some((b) => b.type === 'section')).toBe(true);
	});

	it('renders a crisp zero-browser SVG dashboard snapshot', () => {
		const svg = renderDashboardSvg({
			appName: 'Acme CRM',
			title: 'Sales Pipeline',
			subtitle: 'Filtered by region = EMEA',
			metrics: [{ title: 'Total Pipeline', formattedValue: '$250,000', delta: '▲ 25.0%', deltaTone: 'positive' }],
			charts: [
				{
					title: 'Pipeline by Stage',
					chartType: 'bar',
					categories: ['Qualified', 'Proposal'],
					series: [{ name: 'Amount', values: [60000, 125000] }],
				},
				{
					title: 'Share',
					chartType: 'pie',
					categories: ['Qualified', 'Proposal'],
					series: [{ name: 'Amount', values: [60000, 125000] }],
				},
			],
			tables: [{ title: 'Top Deals', headers: ['Deal', 'Amount'], rows: [['Borant Renewal', '$125,000']] }],
		});
		expect(svg.startsWith('<svg ')).toBe(true);
		expect(svg).toContain('Sales Pipeline');
		expect(svg).toContain('$250,000');
		expect(svg).toContain('Borant Renewal');
	});

	it('unfurls board list views as carousels and opens Form Modals to create records', async () => {
		const { app, slackCalls, deals, flush, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();

		const listUrl = `${WEB_URL}/w/acme/a/crm/v/all_deals?mode=board`;
		await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: {
						type: 'link_shared',
						channel: 'C_SALES',
						user: 'U_ALICE',
						message_ts: '170000.020',
						links: [{ domain: 'app.sharable.test', url: listUrl }],
					},
				}),
			),
		);
		await flush();
		const listBlocks = (
			slackCalls.find((c) => c.method === 'chat.unfurl')!.body.unfurls as Record<string, { blocks: { type: string }[] }>
		)[listUrl].blocks;
		expect(listBlocks.some((b) => b.type === 'carousel')).toBe(true);

		// Submit form modal → creates record via POST /api/w/acme/apps/crm/v1/deal & posts Work Object to channel
		const formSubmit = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				view: {
					callback_id: 'sharable_form_submit',
					private_metadata: JSON.stringify({
						workspace: 'acme',
						app: 'crm',
						recordType: 'deal',
						mode: 'create',
						channelId: 'C_SALES',
					}),
					state: {
						values: {
							name: { name: { type: 'plain_text_input', value: 'New Co Deal' } },
							stage: { stage: { type: 'static_select', selected_option: { value: 'qualified' } } },
							amount: { amount: { type: 'number_input', value: '50000' } },
						},
					},
				},
			}),
		}).toString();
		const res = await app.fetch(createSignedSlackReq('/interactions', formSubmit, 'application/x-www-form-urlencoded'));
		expect(res.status).toBe(200);
		await flush();
		expect(deals.rec_new?.name).toBe('New Co Deal');
		expect(slackCalls.some((c) => c.method === 'chat.postMessage' && Boolean(c.body.metadata))).toBe(true);
	});

	it('supports Nov 2026 Standardized App Auth, Slackbot MCP Client with Block Kit, and public-only OpenGraph', async () => {
		const { app, slackCalls, flush, seedDefaultInstallAndUser } = setupHarness({ publicApp: false });
		await seedDefaultInstallAndUser();

		// 1. Standardized Auth `user_connection` event for disconnected user U_NEW
		await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: { type: 'user_connection', subtype: 'connect', user: 'U_NEW', trigger_id: 'trig_conn' },
				}),
			),
		);
		const authCall = slackCalls.find((c) => c.method === 'apps.user.connection.requestAuth');
		expect((authCall!.body.primary_provider as { is_connected: boolean; auth_url: string }).is_connected).toBe(false);
		expect((authCall!.body.primary_provider as { auth_url: string }).auth_url).toContain('/connect?state=');

		// 2. Slackbot MCP Client `show_sharable_dashboard` returns text + `_meta.slack.blocks` with native charts
		const mcpRes = await app.fetch(
			createSignedSlackReq(
				'/mcp',
				JSON.stringify({
					jsonrpc: '2.0',
					id: 42,
					method: 'tools/call',
					params: {
						name: 'show_sharable_dashboard',
						arguments: { workspace: 'acme', app: 'crm' },
						_meta: { slack: { user_id: 'U_ALICE', team_id: 'T_MULTI', enterprise_id: null } },
					},
				}),
			),
		);
		const mcpJson = (await mcpRes.json()) as {
			result: { content: { text: string }[]; _meta: { slack: { blocks: { type: string }[] } } };
		};
		expect(mcpJson.result.content[0].text).toContain('$250,000');
		expect(mcpJson.result._meta.slack.blocks.some((b) => b.type === 'data_visualization')).toBe(true);
		expect(mcpJson.result._meta.slack.blocks.some((b) => b.type === 'data_table')).toBe(true);

		// 3. OpenGraph on non-public app never leaks app name or data
		const ogPrivate = await (
			await app.fetch(
				new Request(`http://localhost/og?url=${encodeURIComponent(`${WEB_URL}/w/acme/a/crm/pg/pipeline`)}`),
			)
		).text();
		expect(ogPrivate).not.toContain('Sales Pipeline');

		// 4. OpenGraph on public app exposes page SEO metadata
		const pub = setupHarness({ publicApp: true });
		const ogPublic = await (
			await pub.app.fetch(
				new Request(`http://localhost/og?url=${encodeURIComponent(`${WEB_URL}/w/acme/a/crm/pg/pipeline`)}`),
			)
		).text();
		expect(ogPublic).toContain('Sales Pipeline Overview');

		// 5. Manifest includes Work Objects, Standardized Auth, Slackbot MCP, trimmed scopes, and lifecycle events
		const manifest = (await (await app.fetch(new Request('http://localhost/manifest.json'))).json()) as {
			features: Record<string, unknown>;
			oauth_config: { scopes: { bot: string[] } };
			settings: { event_subscriptions: { bot_events: string[] } };
			mcp_servers?: unknown;
		};
		expect(manifest.features.user_connections).toBeDefined();
		expect(manifest.features.rich_previews).toEqual({
			is_active: true,
			entity_types: [
				'slack#/entities/item',
				'slack#/entities/task',
				'slack#/entities/incident',
				'slack#/entities/file',
				'slack#/entities/content_item',
				'slack#/entities/calendar_event',
			],
		});
		expect(manifest.features.shortcuts).toEqual([
			{
				name: 'Save to Sharable',
				type: 'message',
				callback_id: 'sharable_save_message',
				description: 'Create a record in a Sharable app from this Slack message.',
			},
			{
				name: 'Open Sharable App',
				type: 'global',
				callback_id: 'sharable_quick_create',
				description: 'Quickly create a record or view a dashboard from any Sharable app.',
			},
		]);
		expect(manifest.mcp_servers).toBeDefined();
		expect(manifest.oauth_config.scopes.bot).toEqual([
			'links:read',
			'links:write',
			'chat:write',
			'bookmarks:write',
			'commands',
			'mcp:connect',
		]);
		expect(manifest.settings.event_subscriptions.bot_events).toContain('app_uninstalled');
		expect(manifest.settings.event_subscriptions.bot_events).toContain('tokens_revoked');

		// 6. `/install` requests the exact same scopes as `/manifest.json`
		const installRes = await app.fetch(new Request('http://localhost/install'));
		expect(installRes.status).toBe(302);
		const installLoc = new URL(installRes.headers.get('location') ?? '');
		expect(installLoc.searchParams.get('scope')).toBe(manifest.oauth_config.scopes.bot.join(','));
		await flush();
	});

	it('cleans up installations and user links on app_uninstalled and tokens_revoked, and handles OAuth errors gracefully', async () => {
		const { app, store, flush, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();
		await store.saveUserLink({
			slackTeamId: 'T_MULTI',
			slackUserId: 'U_BOB',
			sharableUserId: 'u_bob',
			sharableEmail: 'bob@acme.com',
			sharableName: 'Bob',
			sharableToken: 'tok_bob',
			connectedAt: '2026-12-01T00:00:00Z',
		});

		// 1. tokens_revoked with oauth user IDs removes only those user links and keeps installation
		const revUserRes = await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: { type: 'tokens_revoked', tokens: { oauth: ['U_BOB'], bot: [] } },
				}),
			),
		);
		expect(revUserRes.status).toBe(200);
		await flush();
		expect(await store.getUserLink('T_MULTI', 'U_BOB')).toBeUndefined();
		expect(await store.getUserLink('T_MULTI', 'U_ALICE')).toBeDefined();
		expect(await store.getInstallation({ teamId: 'T_MULTI' })).toBeDefined();

		// 2. tokens_revoked with bot token removes installation
		await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: { type: 'tokens_revoked', tokens: { bot: ['U_BOT'] } },
				}),
			),
		);
		await flush();
		expect(await store.getInstallation({ teamId: 'T_MULTI' })).toBeUndefined();

		// 3. app_uninstalled removes installation and all remaining user links for that workspace
		await seedDefaultInstallAndUser();
		await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: { type: 'app_uninstalled' },
				}),
			),
		);
		await flush();
		expect(await store.getInstallation({ teamId: 'T_MULTI' })).toBeUndefined();
		expect(await store.listUserLinks('T_MULTI')).toEqual([]);

		// 4. OAuth callback renders a friendly 400 HTML error if Slack rejects oauth.v2.access
		const failingStore = new MemorySlackStore();
		const failingApp = createSlackExtension({
			clientId: 'client_123',
			clientSecret: 'secret_456',
			signingSecret: SIGNING_SECRET,
			sharableApiUrl: API_URL,
			sharableWebUrl: WEB_URL,
			extensionBaseUrl: EXT_URL,
			store: failingStore,
			slackFetch: async () =>
				new Response(JSON.stringify({ ok: false, error: 'invalid_code' }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
		});
		await failingStore.putNonce('nonce_bad', { kind: 'slack_install' }, 600);
		const cbRes = await failingApp.fetch(new Request('http://localhost/oauth/callback?code=bad&state=nonce_bad'));
		expect(cbRes.status).toBe(400);
		const cbHtml = await cbRes.text();
		expect(cbHtml).toContain('invalid_code');
		expect(cbHtml).toContain('/install');
	});

	it('redirects /connect to the web consent page and links accounts using an existing browser session cookie', async () => {
		const { app, store, slackCalls, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();

		const state = signToken(
			{ kind: 'connect', jti: 'jti_cookie_1', teamId: 'T_MULTI', userId: 'U_COOKIE' },
			SIGNING_SECRET,
			600,
		);

		// 1. GET /connect redirects to web app's /slack/connect consent route
		const getRes = await app.fetch(new Request(`http://localhost/connect?state=${encodeURIComponent(state)}`));
		expect(getRes.status).toBe(302);
		expect(getRes.headers.get('location')).toBe(`${WEB_URL}/slack/connect?state=${encodeURIComponent(state)}`);

		// 2. GET /connect/info validates state and returns Slack workspace name
		const infoRes = await app.fetch(new Request(`http://localhost/connect/info?state=${encodeURIComponent(state)}`));
		expect(infoRes.status).toBe(200);
		expect(await infoRes.json()).toEqual({
			ok: true,
			teamId: 'T_MULTI',
			teamName: 'Acme Slack',
			slackUserId: 'U_COOKIE',
		});

		// 3. POST /connect without session cookie or credentials returns 401
		const unauthRes = await app.fetch(
			new Request('http://localhost/connect', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ state }),
			}),
		);
		expect(unauthRes.status).toBe(401);

		// 4. POST /connect with valid browser session cookie links immediately without password
		const okRes = await app.fetch(
			new Request('http://localhost/connect', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					cookie: 'better-auth.session_token=valid_cookie',
				},
				body: JSON.stringify({ state }),
			}),
		);
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({ ok: true, user: { email: 'alice@acme.com', name: 'Alice' } });
		const saved = await store.getUserLink('T_MULTI', 'U_COOKIE');
		expect(saved?.sharableToken).toBe('tok_alice_cookie');
		expect(slackCalls.some((c) => c.method === 'views.publish')).toBe(true);

		// 5. Reusing the same state is rejected
		const replayInfo = await app.fetch(new Request(`http://localhost/connect/info?state=${encodeURIComponent(state)}`));
		expect(replayInfo.status).toBe(400);
	});

	it('falls back to a Block Kit summary card if Slack rejects Work Object metadata', async () => {
		const store = new MemorySlackStore();
		const slackCalls: { method: string; body: Record<string, unknown> }[] = [];
		const base = setupHarness();
		await store.saveInstallation({
			teamId: 'T_MULTI',
			teamName: 'Acme Slack',
			botToken: 'xoxb-test-token',
			scopes: ['links:read', 'links:write', 'chat:write'],
			installedAt: '2026-12-01T00:00:00Z',
		});
		await store.saveUserLink({
			slackTeamId: 'T_MULTI',
			slackUserId: 'U_ALICE',
			sharableUserId: 'u_alice',
			sharableEmail: 'alice@acme.com',
			sharableName: 'Alice',
			sharableToken: 'tok_alice',
			connectedAt: '2026-12-01T00:00:00Z',
		});
		const pending: Promise<void>[] = [];
		const app = createSlackExtension({
			clientId: 'client_123',
			clientSecret: 'secret_456',
			signingSecret: SIGNING_SECRET,
			sharableApiUrl: API_URL,
			sharableWebUrl: WEB_URL,
			extensionBaseUrl: EXT_URL,
			store,
			sharableFetch: async (input) => {
				const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
				if (url.endsWith('/_runtime')) {
					return new Response(
						JSON.stringify({
							app: { id: 'app_crm', slug: 'crm', name: 'Acme CRM', navigation: [] },
							canBuild: true,
							roles: ['member'],
							recordTypes: { deal: makeDealRecordType() },
							views: {},
							pages: {},
							members: [],
							timeZone: 'UTC',
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } },
					);
				}
				return new Response(
					JSON.stringify({
						id: 'rec_1',
						version: 1,
						created_at: '2026-12-01T00:00:00Z',
						updated_at: '2026-12-01T00:00:00Z',
						created_by: 'u_alice',
						updated_by: 'u_alice',
						archived_at: null,
						name: 'Globex Renewal',
						stage: 'proposal',
						amount: 120000,
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				);
			},
			slackFetch: async (input, init) => {
				const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
				const method = url.split('/').pop() ?? '';
				const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
				slackCalls.push({ method, body });
				if (method === 'chat.unfurl' && body.metadata) {
					return new Response(JSON.stringify({ ok: false, error: 'error_processing_metadata' }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					});
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});
			},
			runBackground: (fn) => {
				pending.push(fn());
			},
		});
		expect(base).toBeDefined();

		const url = `${WEB_URL}/w/acme/a/crm/r/deal/rec_1`;
		const res = await app.fetch(
			createSignedSlackReq(
				'/events',
				JSON.stringify({
					type: 'event_callback',
					team_id: 'T_MULTI',
					event: {
						type: 'link_shared',
						unfurl_id: 'U12345.678',
						source: 'conversations_history',
						channel: 'C_SALES',
						user: 'U_ALICE',
						message_ts: '170000.999',
						links: [{ domain: 'app.sharable.test', url }],
					},
				}),
			),
		);
		expect(res.status).toBe(200);
		await Promise.all(pending);

		expect(slackCalls).toHaveLength(2);
		expect(slackCalls[0].body.unfurl_id).toBe('U12345.678');
		expect(slackCalls[0].body.metadata).toBeDefined();
		expect(slackCalls[1].body.unfurl_id).toBe('U12345.678');
		expect((slackCalls[1].body.unfurls as Record<string, unknown>)[url]).toBeDefined();
	});

	it('handles Save to Sharable (message_action) and Open Sharable App (shortcut) flows end-to-end', async () => {
		const { app, slackCalls, seedDefaultInstallAndUser } = setupHarness();
		await seedDefaultInstallAndUser();

		// 1. Disconnected user receives Connect modal with auth_provider
		const unauthBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'shortcut',
				callback_id: 'sharable_quick_create',
				trigger_id: 'trig_unauth',
				team: { id: 'T_MULTI' },
				user: { id: 'U_NEW' },
			}),
		}).toString();
		const unauthRes = await app.fetch(
			createSignedSlackReq('/interactions', unauthBody, 'application/x-www-form-urlencoded'),
		);
		expect(unauthRes.status).toBe(200);
		const unauthOpen = slackCalls.find((c) => c.method === 'views.open' && c.body.trigger_id === 'trig_unauth');
		expect(unauthOpen).toBeDefined();
		const unauthBlocks = ((unauthOpen!.body.view as { blocks: { type: string }[] }).blocks ?? []).map((b) => b.type);
		expect(unauthBlocks).toContain('auth_provider');

		// 2. Message shortcut ("Save to Sharable") opens app picker with message snippet
		const msgShortcutBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'message_action',
				callback_id: 'sharable_save_message',
				trigger_id: 'trig_msg',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				channel: { id: 'C_SALES' },
				message: { text: 'Need urgent restock for 12oz Ceramic Mugs', ts: '170001.200' },
			}),
		}).toString();
		const msgRes = await app.fetch(
			createSignedSlackReq('/interactions', msgShortcutBody, 'application/x-www-form-urlencoded'),
		);
		expect(msgRes.status).toBe(200);
		const msgOpen = slackCalls.find((c) => c.method === 'views.open' && c.body.trigger_id === 'trig_msg');
		expect(msgOpen).toBeDefined();
		const msgPickerView = msgOpen!.body.view as { callback_id: string; private_metadata: string };
		expect(msgPickerView.callback_id).toBe('sharable_shortcut_pick');
		expect(JSON.parse(msgPickerView.private_metadata)).toMatchObject({
			kind: 'save_message',
			channelId: 'C_SALES',
			threadTs: '170001.200',
			messageText: 'Need urgent restock for 12oz Ceramic Mugs',
		});

		// 3. Submitting app picker on multi-record-type app transitions to record-type picker, then prefilled form modal
		const pickSubmitBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				view: {
					callback_id: 'sharable_shortcut_pick',
					private_metadata: msgPickerView.private_metadata,
					state: {
						values: {
							app_pick: { app: { selected_option: { value: JSON.stringify({ workspace: 'acme', app: 'crm' }) } } },
						},
					},
				},
			}),
		}).toString();
		const pickRes = await app.fetch(
			createSignedSlackReq('/interactions', pickSubmitBody, 'application/x-www-form-urlencoded'),
		);
		expect(pickRes.status).toBe(200);
		const pickJson = (await pickRes.json()) as {
			response_action: string;
			view: { callback_id: string; private_metadata: string };
		};
		expect(pickJson.response_action).toBe('update');
		expect(pickJson.view.callback_id).toBe('sharable_shortcut_pick_rt');

		const rtPickBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				view: {
					callback_id: 'sharable_shortcut_pick_rt',
					private_metadata: pickJson.view.private_metadata,
					state: {
						values: {
							rt_pick: { record_type: { selected_option: { value: 'deal' } } },
						},
					},
				},
			}),
		}).toString();
		const rtPickRes = await app.fetch(
			createSignedSlackReq('/interactions', rtPickBody, 'application/x-www-form-urlencoded'),
		);
		expect(rtPickRes.status).toBe(200);
		const formJson = (await rtPickRes.json()) as {
			response_action: string;
			view: {
				callback_id: string;
				private_metadata: string;
				blocks: { block_id?: string; element?: { initial_value?: string } }[];
			};
		};
		expect(formJson.response_action).toBe('update');
		expect(formJson.view.callback_id).toBe('sharable_form_submit');
		expect(JSON.parse(formJson.view.private_metadata)).toMatchObject({
			workspace: 'acme',
			app: 'crm',
			recordType: 'deal',
			channelId: 'C_SALES',
			threadTs: '170001.200',
		});
		const nameBlock = formJson.view.blocks.find((b) => b.block_id === 'name');
		expect(nameBlock?.element?.initial_value).toBe('Need urgent restock for 12oz Ceramic Mugs');

		// 4. Global shortcut ("Open Sharable App") with mode=view_dashboard renders live dashboard modal
		const globalBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'shortcut',
				callback_id: 'sharable_quick_create',
				trigger_id: 'trig_global',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
			}),
		}).toString();
		await app.fetch(createSignedSlackReq('/interactions', globalBody, 'application/x-www-form-urlencoded'));
		const globalOpen = slackCalls.find((c) => c.method === 'views.open' && c.body.trigger_id === 'trig_global');
		expect(globalOpen).toBeDefined();
		const globalView = globalOpen!.body.view as { callback_id: string; private_metadata: string };
		expect(globalView.callback_id).toBe('sharable_shortcut_pick');

		const dashPickBody = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_MULTI' },
				user: { id: 'U_ALICE' },
				view: {
					callback_id: 'sharable_shortcut_pick',
					private_metadata: globalView.private_metadata,
					state: {
						values: {
							app_pick: { app: { selected_option: { value: JSON.stringify({ workspace: 'acme', app: 'crm' }) } } },
							mode_pick: { mode: { selected_option: { value: 'view_dashboard' } } },
						},
					},
				},
			}),
		}).toString();
		const dashRes = await app.fetch(
			createSignedSlackReq('/interactions', dashPickBody, 'application/x-www-form-urlencoded'),
		);
		expect(dashRes.status).toBe(200);
		const dashJson = (await dashRes.json()) as {
			response_action: string;
			view: { blocks: { type: string; fields?: { text: string }[] }[] };
		};
		expect(dashJson.response_action).toBe('update');
		const metricFields = dashJson.view.blocks.flatMap((b) => b.fields ?? []).map((f) => f.text);
		expect(metricFields.some((t) => t.includes('$250,000'))).toBe(true);
	});
});

describe('extension decoupling boundary', () => {
	it('keeps packages/slack strictly decoupled from @sharablework/core and @sharablework/database', () => {
		const srcDir = join(import.meta.dirname, '..', 'src');
		const offenders: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir)) {
				const p = join(dir, entry);
				if (statSync(p).isDirectory()) walk(p);
				else if (entry.endsWith('.ts')) {
					const content = readFileSync(p, 'utf8');
					if (/(?:from|import)\s+['"]@sharablework\/(core|database)/.test(content)) offenders.push(p);
				}
			}
		};
		walk(srcDir);
		expect(offenders).toEqual([]);
	});
});
