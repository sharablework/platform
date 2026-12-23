// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Custom connectors (§4.8, §9.6): the AI describes a plain REST API as a `rest` connector, the person connects it
 * with an API key typed in Studio, the AI tries it, and its objects become tables like any other system's.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { builderTools, type ToolContext } from '@sharablework/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
let studioCtx: ToolContext;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const tickets = [
	{ id: 't1', subject: 'Printer jams', status: 'open', priority: 2 },
	{ id: 't2', subject: 'Login fails', status: 'closed', priority: 1 },
	{ id: 't3', subject: 'Slow pages', status: 'open', priority: 3 },
];
const calls: string[] = [];

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

async function studioCall(name: string, args: Record<string, unknown>, targetEnv = env, ctx = studioCtx): Promise<any> {
	const tool = builderTools(targetEnv.server.core).find((t) => t.name === name);
	if (!tool) throw new Error(`Unknown studio tool '${name}'`);
	return tool.run(ctx, args as never);
}

/** A helpdesk's REST API, over the egress the platform gives connectors. */
const helpdesk = (async (input: string, init?: RequestInit) => {
	const url = new URL(input);
	calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
	const json = (b: unknown, status = 200) =>
		new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
	if (url.host !== 'api.helpdesk.example') return json({ message: 'wrong host' }, 404);
	if (new Headers(init?.headers).get('authorization') !== 'Bearer hd-key')
		return json({ message: 'Unauthorized' }, 401);
	if (url.pathname === '/v2/tickets' && (init?.method ?? 'GET') === 'GET') {
		const page = Number(url.searchParams.get('page') ?? 1);
		return json({ tickets: page === 1 ? tickets : [] });
	}
	if (url.pathname === '/v2/tickets' && init?.method === 'POST') {
		const t = { id: `t${tickets.length + 1}`, ...JSON.parse(String(init.body)).ticket };
		tickets.push(t);
		return json({ ticket: t }, 201);
	}
	const m = /^\/v2\/tickets\/(\w+)$/.exec(url.pathname);
	if (m) {
		const t = tickets.find((x) => x.id === m[1]);
		return t ? json({ ticket: t }) : json({ message: 'Not found' }, 404);
	}
	return json({ message: 'Not found' }, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
	env = await startTestEnv({ host: { egress: { fetch: helpdesk } } });
	maker = await signUp(env, 'conn@example.com', 'Cora Connect');
	const me = (await maker.request('GET', '/api/me')).body;
	ws = me.workspaces[0].slug;
	studioCtx = {
		principal: await env.server.core.workspaces.principalFor(me.user.id, ws),
		userId: me.user.id,
		host: 'sharable-studio',
		webUrl: 'http://localhost:5173',
		apiUrl: 'http://localhost:4000',
	};
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('custom connectors', () => {
	it('are described by the Studio AI, no code (and not exposed on external Builder MCP)', async () => {
		const mcpToolNames = (await builder.listTools()).tools.map((t) => t.name);
		expect(mcpToolNames).not.toContain('upsert_connector');
		expect(mcpToolNames).not.toContain('test_connector');

		const r = await studioCall('upsert_connector', {
			name: 'helpdesk',
			label: 'Helpdesk',
			baseUrl: 'https://api.helpdesk.example',
			auth: { kind: 'apiKey', in: 'header', name: 'Authorization', prefix: 'Bearer ', help: 'Admin → API in Helpdesk' },
			objects: [
				{
					name: 'ticket',
					label: 'Ticket',
					idField: 'id',
					titleField: 'subject',
					fields: [
						{ name: 'id', label: 'Id', type: 'text', readOnly: true },
						{ name: 'subject', label: 'Subject', type: 'text', required: true },
						{ name: 'status', label: 'Status', type: 'select', options: ['open', 'closed'] },
						{ name: 'priority', label: 'Priority', type: 'number' },
					],
					list: { path: '/v2/tickets', itemsPath: 'tickets' },
					get: { path: '/v2/tickets/{id}', itemsPath: 'ticket' },
					create: { path: '/v2/tickets', itemsPath: 'ticket', bodyPath: 'ticket' },
					pagination: { style: 'page', param: 'page' },
				},
			],
		});
		expect(r.connector).toBe('helpdesk');
		await expect(
			studioCall('upsert_connector', {
				name: 'broken',
				label: 'Broken',
				baseUrl: 'http://x.example',
				auth: { kind: 'none' },
				objects: [],
			}),
		).rejects.toThrow();
	});

	it('connect with an API key typed in Studio, never in the chat', async () => {
		const offered = (await maker.request('GET', admin('/connections'))).body.available;
		expect(offered).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: 'helpdesk',
					definitionName: 'helpdesk',
					baseUrl: 'https://api.helpdesk.example',
					auth: 'apiKey',
					custom: true,
				}),
			]),
		);
		const link = await call('connect', { connector: 'helpdesk' });
		expect(link.connectUrl).toMatch(/\/workspace\/connections\?from=mcp&key=helpdesk$/);
		expect(link.say).toMatch(/Don't paste it here/);
		const wrong = await maker.request('POST', admin('/connections/start'), { connector: 'helpdesk', apiKey: 'nope' });
		expect(wrong.status).toBe(422);
		expect(wrong.body.detail).toMatch(/didn't accept that key/);
		const ok = await maker.request('POST', admin('/connections/start'), { connector: 'helpdesk', apiKey: 'hd-key' });
		expect(ok.status).toBe(200);
		expect(ok.body.connection).toMatch(/^con_/);
		// Only its own host is ever called.
		expect(calls.every((c) => c.includes('api.helpdesk.example'))).toBe(true);
	});

	it('are tried by the AI, then install as tables like any system', async () => {
		const t = await studioCall('test_connector', { connector: 'helpdesk' });
		expect(t.objects).toEqual([expect.objectContaining({ object: 'ticket', ok: true, records: 3 })]);
		const conn = (await maker.request('GET', admin('/connections'))).body.items[0].id;
		const r = await maker.request('POST', admin(`/connections/${conn}/install`), { object: 'ticket' });
		expect(r.status).toBe(201);
		await maker.request('PUT', admin('/apps/desk'), { name: 'Desk', assets: [r.body.table] });
		const app = (p = '') => `/api/w/${ws}/apps/desk/preview/v1${p}`;
		const f = encodeURIComponent(JSON.stringify({ field: 'status', op: 'eq', value: 'open' }));
		const open = (await maker.request('GET', app(`/ticket?filter=${f}`))).body.items;
		expect(open.map((x: any) => x.subject).sort()).toEqual(['Printer jams', 'Slow pages']);
		const made = await maker.request('POST', app('/ticket'), { subject: 'New laptop', status: 'open', priority: 2 });
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		expect(tickets.at(-1)).toMatchObject({ subject: 'New laptop' });
	});

	it('requires the OAuth2 workspace secret before connecting and unblocks as soon as it is set', async () => {
		const created = await studioCall('upsert_connector', {
			name: 'partner_crm',
			label: 'Partner CRM',
			baseUrl: 'https://api.partner.example',
			auth: {
				kind: 'oauth2',
				authorizeUrl: 'https://auth.partner.example/oauth/authorize',
				tokenUrl: 'https://auth.partner.example/oauth/token',
				clientId: 'partner-client',
				clientSecret: 'PARTNER_OAUTH_SECRET',
				scopes: ['read'],
			},
			objects: [
				{
					name: 'deal',
					label: 'Deal',
					idField: 'id',
					titleField: 'name',
					fields: [
						{ name: 'id', label: 'Id', type: 'text', readOnly: true },
						{ name: 'name', label: 'Name', type: 'text' },
					],
					list: { path: '/v1/deals', itemsPath: 'data' },
				},
			],
		});
		expect(created.missingSecret).toBe('PARTNER_OAUTH_SECRET');
		expect(created.secretsLink).toMatch(/\/workspace\/secrets$/);
		expect(created.next).toMatch(/PARTNER_OAUTH_SECRET/);

		// Calling connect before the secret exists fails cleanly with a validation error instead of opening a broken popup.
		const offeredBefore = (await maker.request('GET', admin('/connections'))).body.available;
		expect(offeredBefore).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: 'partner-crm',
					definitionName: 'partner_crm',
					missingSecret: 'PARTNER_OAUTH_SECRET',
					custom: true,
				}),
			]),
		);
		const blocked = await builder.callTool({ name: 'connect', arguments: { connector: 'partner-crm' } });
		expect(blocked.isError).toBe(true);
		expect((blocked.content as { text: string }[])[0].text).toMatch(/PARTNER_OAUTH_SECRET/);

		// Setting the secret invalidates the custom-connector cache immediately so connect succeeds.
		const setSecret = await maker.request('PUT', admin('/secrets/PARTNER_OAUTH_SECRET'), { value: 'super-secret' });
		expect(setSecret.status).toBe(204);
		const started = await call('connect', { connector: 'partner-crm' });
		expect(started.connectUrl).toMatch(/^https:\/\/auth\.partner\.example\/oauth\/authorize\?/);

		// Archiving a custom connector that is still used by an installed table is refused.
		const usedErr = await maker.request('DELETE', admin('/connectors/helpdesk'));
		expect(usedErr.status).toBe(422);
		expect(usedErr.body.detail).toMatch(/still used/);

		// Archiving an unused custom connector succeeds and immediately invalidates the connections cache.
		const removed = await maker.request('DELETE', admin('/connectors/partner_crm'));
		expect(removed.status).toBe(204);
		const offeredAfter = (await maker.request('GET', admin('/connections'))).body.available;
		expect(offeredAfter.some((a: any) => a.name === 'partner-crm')).toBe(false);
	});

	it('refuses to build a custom connector for a system that already has a built-in connector', async () => {
		const { connectorsPort, fakeSalesforceHandle } = await import('@sharablework/api/connectors');
		const sfEnv = await startTestEnv({
			host: { connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])) },
		});
		const sfMaker = await signUp(sfEnv, 'sfguard@example.com', 'SF Guard');
		const sfMe = (await sfMaker.request('GET', '/api/me')).body;
		const sfWs = sfMe.workspaces[0].slug;
		const sfCtx: ToolContext = {
			principal: await sfEnv.server.core.workspaces.principalFor(sfMe.user.id, sfWs),
			userId: sfMe.user.id,
			host: 'sharable-studio',
			webUrl: 'http://localhost:5173',
			apiUrl: 'http://localhost:4000',
		};
		try {
			await expect(
				studioCall(
					'upsert_connector',
					{
						name: 'salesforce_pipeline',
						label: 'Salesforce Pipeline',
						baseUrl: 'https://login.salesforce.com',
						auth: { kind: 'none' },
						objects: [
							{
								name: 'opportunity',
								label: 'Opportunity',
								idField: 'id',
								fields: [{ name: 'id', label: 'Id', type: 'text' }],
								list: { path: '/v1/opportunities' },
							},
						],
					},
					sfEnv,
					sfCtx,
				),
			).rejects.toThrow(/already has a built-in Salesforce connector/);
		} finally {
			await sfEnv.stop();
		}
	});
});
