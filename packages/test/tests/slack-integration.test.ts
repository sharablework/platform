/**
 * End-to-end integration test: `@sharablework/slack` mounted on top of the real Sharable HTTP API + Postgres 17 + Better Auth.
 * Proves that the pluggable Slack extension unfurls real records, real dashboards, edits records in Postgres,
 * and bridges Slackbot MCP calls purely via Sharable's HTTP APIs (`app.fetch`) with zero core coupling.
 */
import { seedCrm } from '@sharablework/api';
import { encodeRecordRef, MemorySlackStore, signSlackRequest, signToken } from '@sharablework/slack';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

const SIGNING_SECRET = 'integration_slack_signing_secret';
const WEB_URL = 'http://localhost:5173';

let env: TestEnv;
let alice: ApiClient;
let ws: string;
let dealId: string;
let dealName: string;
const store = new MemorySlackStore();
const slackCalls: { method: string; body: Record<string, unknown> }[] = [];
const pending: Promise<void>[] = [];

function signedPost(path: string, body: string, contentType = 'application/json') {
	const ts = String(Math.floor(Date.now() / 1000));
	const sig = signSlackRequest(SIGNING_SECRET, ts, body);
	return env.server.app.request(path, {
		method: 'POST',
		headers: {
			'content-type': contentType,
			'x-slack-request-timestamp': ts,
			'x-slack-signature': sig,
		},
		body,
	});
}

async function flush() {
	await Promise.all(pending.splice(0));
}

beforeAll(async () => {
	env = await startTestEnv({
		slack: {
			clientId: 'cli_int',
			clientSecret: 'sec_int',
			signingSecret: SIGNING_SECRET,
			store,
			slackFetch: async (input, init) => {
				const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
				const method = url.split('/').pop() ?? '';
				const raw = typeof init?.body === 'string' ? init.body : '';
				const body = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : { raw };
				slackCalls.push({ method, body });
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});
			},
			runBackground: (fn) => {
				pending.push(fn());
			},
		},
	});

	alice = await signUp(env, 'slack-alice@example.com', 'Alice Slack');
	ws = (await alice.request('GET', '/api/me')).body.workspaces[0].slug;
	const principal = await env.server.core.workspaces.principalFor(alice.userId, ws);
	await seedCrm(env.server.core, principal);

	// Add a real query & dashboard page to the CRM app and publish it via the Admin API
	const qRes = await alice.request('PUT', `/api/admin/v1/w/${ws}/queries/deals_by_stage`, {
		recordType: 'deal',
		groupBy: [{ field: 'stage' }],
		measures: [
			{ name: 'total_amount', fn: 'sum', field: 'amount' },
			{ name: 'deal_count', fn: 'count' },
		],
	});
	expect(qRes.status).toBeLessThan(300);
	const pRes = await alice.request('PUT', `/api/admin/v1/w/${ws}/pages/pipeline_dash`, {
		label: 'Sales Pipeline',
		path: '/pipeline',
		kind: 'dashboard',
		layout: {
			columns: 12,
			rows: [
				{
					cells: [
						{
							span: 6,
							block: {
								kind: 'metric',
								title: 'Total Pipeline',
								query: 'deals_by_stage',
								measure: 'total_amount',
								format: 'currency',
							},
						},
						{
							span: 6,
							block: {
								kind: 'metric',
								title: 'Deals',
								query: 'deals_by_stage',
								measure: 'deal_count',
								format: 'number',
							},
						},
					],
				},
				{
					cells: [
						{
							span: 12,
							block: {
								kind: 'chart',
								title: 'Pipeline by Stage',
								query: 'deals_by_stage',
								chart: 'bar',
								x: 'stage',
								series: ['total_amount'],
							},
						},
					],
				},
				{
					cells: [{ span: 12, block: { kind: 'view', title: 'All Deals', view: 'deal_list' } }],
				},
			],
		},
	});
	expect(pRes.status).toBeLessThan(300);
	const crmApp = await alice.request('GET', `/api/admin/v1/w/${ws}/apps/crm`);
	const appPut = await alice.request('PUT', `/api/admin/v1/w/${ws}/apps/crm`, {
		...crmApp.body.definition,
		navigation: [...crmApp.body.definition.navigation, { kind: 'page', page: 'pipeline_dash', label: 'Pipeline' }],
	});
	expect(appPut.status).toBeLessThan(300);
	const pubRes = await alice.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, {
		note: 'Add pipeline dashboard',
	});
	expect(pubRes.status).toBeLessThan(300);

	// Pick one real seeded deal from the published CRM app via the real Data API
	const list = await alice.request('GET', `/api/w/${ws}/apps/crm/v1/deal`);
	expect(list.status).toBe(200);
	dealId = list.body.items[0].id;
	dealName = list.body.items[0].title;

	// Seed Slack workspace install
	await store.saveInstallation({
		teamId: 'T_REAL',
		teamName: 'Real Integration Slack',
		botToken: 'xoxb-real-integration',
		scopes: ['links:read', 'links:write', 'chat:write', 'mcp:connect'],
		installedAt: new Date().toISOString(),
	});

	// Link Alice via the real `/api/slack/connect` endpoint using her real Better Auth bearer token!
	const state = signToken({ kind: 'connect', teamId: 'T_REAL', userId: 'U_ALICE' }, SIGNING_SECRET, 600);
	const connectRes = await env.server.app.request('/api/slack/connect', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ state, token: alice.token }),
	});
	expect(connectRes.status).toBe(200);
});

afterAll(async () => {
	await env?.stop();
});

describe('Slack extension over real Sharable APIs & Postgres', () => {
	it('unfurls a real CRM record as a Work Object and updates it in Postgres via Flexpane inline edit', async () => {
		slackCalls.length = 0;
		const url = `${WEB_URL}/w/${ws}/a/crm/r/deal/${dealId}`;
		const res = await signedPost(
			'/api/slack/events',
			JSON.stringify({
				type: 'event_callback',
				team_id: 'T_REAL',
				event: {
					type: 'link_shared',
					channel: 'C_DEALS',
					user: 'U_ALICE',
					message_ts: '170000.100',
					links: [{ domain: 'localhost', url }],
				},
			}),
		);
		expect(res.status).toBe(200);
		await flush();

		const unfurl = slackCalls.find((c) => c.method === 'chat.unfurl');
		expect(unfurl).toBeDefined();
		const entities = (
			unfurl!.body.metadata as { entities: { entity_payload: { attributes: { title: { text: string } } } }[] }
		).entities;
		expect(entities[0].entity_payload.attributes.title.text).toBe(dealName);

		// Open Flexpane → verifies per-user `entity.presentDetails`
		slackCalls.length = 0;
		await signedPost(
			'/api/slack/events',
			JSON.stringify({
				type: 'event_callback',
				team_id: 'T_REAL',
				event: {
					type: 'entity_details_requested',
					user: 'U_ALICE',
					trigger_id: 'trig_real_1',
					external_ref: encodeRecordRef(ws, 'crm', 'deal', dealId),
					entity_url: url,
				},
			}),
		);
		expect(slackCalls.some((c) => c.method === 'entity.presentDetails')).toBe(true);

		// Submit inline edit → updates the real Postgres row via PATCH /api/w/:ws/apps/crm/v1/deal/:id!
		const editPayload = new URLSearchParams({
			payload: JSON.stringify({
				type: 'view_submission',
				team: { id: 'T_REAL' },
				user: { id: 'U_ALICE' },
				trigger_id: 'trig_real_edit',
				view: {
					type: 'entity_detail',
					external_ref: encodeRecordRef(ws, 'crm', 'deal', dealId),
					state: {
						values: {
							title: { 'title.input': { type: 'plain_text_input', value: `${dealName} (Edited in Slack)` } },
						},
					},
				},
			}),
		}).toString();
		const editRes = await signedPost('/api/slack/interactions', editPayload, 'application/x-www-form-urlencoded');
		expect(editRes.status).toBe(200);

		const fetched = await alice.request('GET', `/api/w/${ws}/apps/crm/v1/deal/${dealId}`);
		expect(fetched.body.title).toBe(`${dealName} (Edited in Slack)`);
	});

	it('unfurls the real seeded CRM dashboard inline with live Postgres query aggregates & native charts', async () => {
		slackCalls.length = 0;
		const dashUrl = `${WEB_URL}/w/${ws}/a/crm/pg/pipeline_dash`;
		const res = await signedPost(
			'/api/slack/events',
			JSON.stringify({
				type: 'event_callback',
				team_id: 'T_REAL',
				event: {
					type: 'link_shared',
					channel: 'C_EXEC',
					user: 'U_ALICE',
					message_ts: '170000.200',
					links: [{ domain: 'localhost', url: dashUrl }],
				},
			}),
		);
		expect(res.status).toBe(200);
		await flush();

		const unfurl = slackCalls.find((c) => c.method === 'chat.unfurl');
		expect(unfurl).toBeDefined();
		const blocks = (unfurl!.body.unfurls as Record<string, { blocks: { type: string }[] }>)[dashUrl].blocks;
		expect(blocks.some((b) => b.type === 'header')).toBe(true);
		expect(blocks.some((b) => b.type === 'layout')).toBe(true);
		expect(blocks.some((b) => b.type === 'data_visualization')).toBe(true);
		expect(blocks.some((b) => b.type === 'data_table')).toBe(true);
	});

	it('answers Slackbot MCP Client tool calls using real Sharable workspaces & dashboards', async () => {
		const res = await signedPost(
			'/api/slack/mcp',
			JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					name: 'list_sharable_apps',
					arguments: {},
					_meta: { slack: { user_id: 'U_ALICE', team_id: 'T_REAL', enterprise_id: null } },
				},
			}),
		);
		expect(res.status).toBe(200);
		const rpc = (await res.json()) as {
			result: { content: { text: string }[]; _meta: { slack: { blocks: unknown[] } } };
		};
		expect(rpc.result.content[0].text).toContain('crm');
		expect(rpc.result._meta.slack.blocks.length).toBeGreaterThan(0);
	});

	it('links a Slack user directly from an existing Better Auth browser session cookie', async () => {
		const email = 'slack-alice@example.com';
		// Sign in via Better Auth to obtain a real session cookie
		const signIn = await env.server.app.request('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: WEB_URL },
			body: JSON.stringify({ email, password: 'password-1234' }),
		});
		expect(signIn.status).toBe(200);
		const setCookie = signIn.headers.get('set-cookie') ?? '';
		const sessionCookie = setCookie.split(';')[0];
		expect(sessionCookie).toContain('session_token=');

		const state = signToken(
			{ kind: 'connect', jti: 'jti_real_cookie', teamId: 'T_REAL', userId: 'U_ALICE_COOKIE' },
			SIGNING_SECRET,
			600,
		);
		const connectRes = await env.server.app.request('/api/slack/connect', {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: sessionCookie },
			body: JSON.stringify({ state }),
		});
		expect(connectRes.status).toBe(200);

		const link = await store.getUserLink('T_REAL', 'U_ALICE_COOKIE');
		expect(link?.sharableEmail).toBe(email);

		// Verify the stored token from the cookie session actually works as a Bearer token against `/api/me`
		const meRes = await env.server.app.request('/api/me', {
			headers: { authorization: `Bearer ${link!.sharableToken}` },
		});
		expect(meRes.status).toBe(200);
		const meBody = (await meRes.json()) as { user: { email: string } };
		expect(meBody.user.email).toBe(email);
	});
});
