// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * The plugin's first run (§10.8), through the Builder MCP as Claude drives it: an empty workspace, connect Salesforce
 * (the person signs in on the vendor's page; Claude polls), add live tables, build a dashboard, show it in the
 * conversation, publish as "Only me", and explain it. Runs against the fake Salesforce org.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { connectorsPort, fakeSalesforceHandle } from '@sharablework/api/connectors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let person: ApiClient;
let claude: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = (await claude.callTool({ name, arguments: args })) as {
		isError?: boolean;
		content: { type: string; text: string }[];
	};
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

beforeAll(async () => {
	env = await startTestEnv({
		host: { connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])) },
	});
	person = await signUp(env, 'first@example.com', 'Fern First');
	claude = new Client({ name: 'claude-test', version: '1.0.0' });
	await claude.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${person.token}` } },
		}),
	);
});

afterAll(async () => {
	await claude?.close();
	await env?.stop();
});

describe('first run from Claude', () => {
	it('starts from an empty personal workspace', async () => {
		const w = await call('get_workspace');
		expect(w.apps ?? []).toEqual([]);
		const c = await call('list_connections');
		expect(c.connections).toEqual([]);
		expect(c.canConnect).toEqual(['Salesforce']);
	});

	it('connects Salesforce: the person signs in on its page while Claude waits', async () => {
		const started = await call('connect', { connector: 'Salesforce' });
		const url = new URL(started.connectUrl);
		expect(url.origin).toBe('https://login.fake');
		expect(started.say).toMatch(/sign in to Salesforce/);
		expect(await call('get_connection', { connector: 'salesforce' })).toEqual({ status: 'not connected yet' });
		// The person signs in; Salesforce sends them back to Sharable, which says to go back to Claude.
		const state = url.searchParams.get('state') as string;
		const back = await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
		expect(back.headers.get('location')).toMatch(/\/workspace\/connections\?from=claude&connected=con_/);
		expect(await call('get_connection', { connector: 'salesforce' })).toMatchObject({
			status: 'connected',
			name: 'salesforce',
			account: 'Ada Admin',
			yours: true,
		});
		const unknown = (await claude.callTool({ name: 'connect', arguments: { connector: 'Hubspot' } })) as any;
		expect(unknown.isError).toBe(true);
		expect(unknown.content[0].text).toMatch(/can connect to: Salesforce/);
	});

	it('builds a dashboard on live tables and shows it in the conversation', async () => {
		await call('install_table', { connection: 'salesforce', object: 'Opportunity' });
		await call('install_table', { connection: 'salesforce', object: 'Account' });
		const app = await call('create_app', { slug: 'pipeline', name: 'Pipeline', dataTypes: ['opportunity', 'account'] });
		expect(app.definition.audience).toEqual({
			kind: 'authenticated',
			external: true,
			guests: { domains: ['example.com'] },
		});
		expect(Object.keys(app.links)).toEqual(expect.arrayContaining(['preview', 'build', 'files', 'explain']));
		await call('upsert_query', {
			name: 'by_stage',
			changes: {
				recordType: 'opportunity',
				groupBy: [{ field: 'stage_name' }],
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
		});
		await call('upsert_page', {
			app: 'pipeline',
			name: 'overview',
			label: 'Overview',
			home: true,
			blocks: [
				{ span: 4, block: { kind: 'metric', query: 'by_stage', measure: 'value', title: 'Open value' } },
				{ span: 8, block: { kind: 'chart', query: 'by_stage', chart: 'bar', x: 'stage_name', series: ['value'] } },
			],
		});
		const r = (await claude.callTool({ name: 'show_preview', arguments: { app: 'pipeline' } })) as any;
		expect(r.isError).toBeFalsy();
		const shown = r.structuredContent;
		expect(shown.page).toBe('Overview');
		expect(shown.blocks[0]).toEqual({ kind: 'number', title: 'Open value', value: 170_000 });
		expect(shown.blocks[1]).toMatchObject({ kind: 'bar chart', chart: 'bar' });
		expect(shown.blocks[1].rows.length).toBeGreaterThan(1);
		expect(shown.links.preview).toMatch(/\/api\/link\?t=/);
		// The host draws it with the page widget.
		const tools = await claude.listTools();
		const meta = tools.tools.find((t) => t.name === 'show_preview')?._meta as any;
		expect(meta.ui.resourceUri).toMatch(/^ui:\/\/sharable\/page\.[0-9a-f]{12}\.html$/);
		const widget = await claude.readResource({ uri: meta.ui.resourceUri });
		expect(widget.contents[0].mimeType).toBe('text/html;profile=mcp-app');
	});

	it('publishes with the sensible domain default and explains itself', async () => {
		const pub = await call('publish', { app: 'pipeline', note: 'First version' });
		expect(pub.audiences.ui.requested).toBe('authenticated');
		const explained = await call('explain_app', { app: 'pipeline' });
		expect(explained.report.thirdParties[0]).toMatch(/^Salesforce/);
		expect(explained.report.data.find((d: any) => d.recordType === 'opportunity').source).toBe(
			'Read live from Salesforce (Ada Admin)',
		);
		expect(explained.markdown).toContain('# How Pipeline works');
		expect(explained.links.explain).toMatch(/\/api\/link\?t=/);
	});
});
