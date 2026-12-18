// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * UI components (§9.4): React and Mantine written by the AI, checked and built for a sandboxed frame, placed on a
 * record's detail view, and described in the transparency report. The built script is run here against a stand-in
 * runtime, as the frame's runtime would run it.
 */
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;

async function result(name: string, args: Record<string, unknown>) {
	return (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
}
async function call(name: string, args: Record<string, unknown>, client: Client = builder): Promise<any> {
	const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineComponent } from '@sharablework/extension-sdk/ui';
import { Card, Text } from '@mantine/core';
import { useState } from 'react';

export default defineComponent({
	render: ({ record, props }) => {
		const [open] = useState(true);
		return (
			<Card withBorder>
				<Text fw={600}>{String(props.heading ?? 'Summary')}</Text>
				{open && <Text size="sm">{String(record?.title ?? '')} is at {String(record?.stage ?? '')}</Text>}
			</Card>
		);
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'ui@example.com', 'Uma Interface');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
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

describe('UI components', () => {
	it('are written in TSX, checked, and placed on a detail view', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'deal_summary',
			label: 'Deal summary',
			kind: 'ui',
			slots: ['section'],
			capabilities: { data: { deal: ['read'] } },
			source: SOURCE,
			placeOn: [{ detailView: 'deal_detail' }],
		});
		expect(r.check.errors).toEqual([]);
		const view = (await maker.request('GET', `/api/admin/v1/w/${ws}/views/deal_detail`)).body.definition;
		expect(view.sections.at(-1)).toEqual({ kind: 'component', component: 'deal_summary' });
	});

	it('reach the app as a script for their frame, with what they may use', async () => {
		const rt = (await maker.request('GET', `/api/w/${ws}/apps/crm/preview/v1/_runtime`)).body;
		const script = rt.components.deal_summary;
		expect(script).toMatchObject({ slots: ['section'], capabilities: { data: { deal: ['read'] } } });
		// Run it as the frame's runtime would: it hands its component over, and renders with React and Mantine.
		let started: any;
		const h = (type: unknown, props: any) => ({ type, props });
		const sandbox = {
			__sw: {
				React: { useState: (v: unknown) => [v, () => {}] },
				jsxRuntime: { jsx: h, jsxs: h, Fragment: 'Fragment' },
				Mantine: { Card: 'Card', Text: 'Text' },
				start: (s: unknown) => {
					started = s;
				},
			},
		};
		runInNewContext(script.code, { globalThis: sandbox, ...sandbox });
		const tree = started.render({
			record: { title: 'Big order', stage: 'Proposal' },
			props: { heading: 'At a glance' },
		});
		const text = JSON.stringify(tree);
		expect(tree.type).toBe('Card');
		expect(text).toContain('At a glance');
		expect(text).toContain('Big order');
	});

	it('can import only React, the UI kit and the UI SDK', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'phones_home',
			label: 'Phones home',
			kind: 'ui',
			slots: ['block'],
			source: "import axios from 'axios';\nexport default { render: () => String(axios) };",
		});
		expect(JSON.stringify(r.check.errors)).toMatch(
			/can only import react, @sharablework\/ui and @sharablework\/extension-sdk\/ui/,
		);
		// Broken code stops a publish: put it right again.
		await call('upsert_component', {
			app: 'crm',
			name: 'phones_home',
			label: 'Phones home',
			kind: 'ui',
			slots: ['block'],
			source: SOURCE,
		});
	});

	it('show in the transparency report', async () => {
		const r = await call('explain_app', { app: 'crm', draft: true });
		expect(r.report.code).toEqual(
			expect.arrayContaining([
				expect.stringMatching(
					/^Deal summary \(screen part\): in a sealed frame with no network, as the person viewing it; reads deal\./,
				),
			]),
		);
	});

	it('edit a field in forms, given its value and setting it through the bridge', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'stage_picker',
			label: 'Stage picker',
			kind: 'ui',
			source: `import { defineComponent } from '@sharablework/extension-sdk/ui';
import { Button, Group } from '@mantine/core';

export default defineComponent({
	render: ({ bridge, value }) => (
		<Group>
			{['Lead', 'Proposal', 'Won'].map((s) => (
				<Button key={s} variant={value === s ? 'filled' : 'light'} onClick={() => bridge.setValue(s)}>{s}</Button>
			))}
		</Group>
	),
});
`,
			use: [{ recordType: 'deal', field: 'stage' }],
		});
		expect(r.check.errors).toEqual([]);
		expect(r.definition.slots).toEqual(['field']);
		const rt = (await maker.request('GET', `/api/w/${ws}/apps/crm/preview/v1/_runtime`)).body;
		expect(rt.recordTypes.deal.fields.find((f: any) => f.name === 'stage').editor).toBe('stage_picker');
		expect(rt.components.stage_picker).toMatchObject({ slots: ['field'] });
	});

	it('go only where they are made to go', async () => {
		await call('upsert_page', { app: 'crm', name: 'board', label: 'Board', blocks: [] });
		const r = await result('upsert_component', {
			app: 'crm',
			name: 'deal_summary',
			label: 'Deal summary',
			kind: 'ui',
			slots: ['section'],
			capabilities: { data: { deal: ['read'] } },
			source: SOURCE,
			placeOn: [{ page: 'board' }],
		});
		expect(r.isError).toBe(true);
		expect(r.content[0].text).toMatch(/can't be a block on a page: it is made for a section on a record/);
	});

	it('can be a whole page', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'deal_board',
			label: 'Deal board',
			kind: 'ui',
			capabilities: { data: { deal: ['read', 'update'] } },
			source: SOURCE,
			placeOn: [{ page: 'board', whole: true }],
		});
		expect(r.definition.slots).toEqual(['page']);
		const page = (await maker.request('GET', `/api/admin/v1/w/${ws}/pages/board`)).body.definition;
		expect(page.layout.rows).toEqual([
			{ cells: [{ span: page.layout.columns, block: { kind: 'component', component: 'deal_board' } }] },
		]);
	});

	it('show in Claude as a card, through the app’s own tools', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'deal_card',
			label: 'Deal card',
			description: 'A deal at a glance',
			kind: 'ui',
			slots: ['mcpWidget'],
			capabilities: { data: { deal: ['read'] } },
			source: SOURCE,
		});
		expect(r.check.errors).toEqual([]);
		const pub = await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, { note: 'Cards' });
		expect(pub.status, JSON.stringify(pub.body)).toBeLessThan(300);
		const crm = new Client({ name: 'claude-test', version: '1.0.0' });
		await crm.connect(
			new StreamableHTTPClientTransport(new URL(`http://sharable.test/mcp/w/${ws}/apps/crm`), {
				fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
				requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
			}),
		);
		const tool = (await crm.listTools()).tools.find((t) => t.name === 'show_deal_card');
		expect(tool?.description).toMatch(/^A deal at a glance/);
		const uri = (tool?._meta as any)?.ui?.resourceUri as string;
		expect(uri).toMatch(/^ui:\/\/sharable\/component-deal_card\.[0-9a-f]+\.html$/);
		const deals = await call('list_records', { recordType: 'deal', limit: 1 }, crm);
		const shown = await call('show_deal_card', { recordType: 'deal', recordId: deals.items[0].id }, crm);
		expect(shown).toMatchObject({ component: 'deal_card', record: { id: deals.items[0].id } });
		const res = await crm.readResource({ uri });
		const html = (res.contents[0] as { text: string }).text;
		expect(res.contents[0].mimeType).toBe('text/html;profile=mcp-app');
		expect(html).toContain('/component-runtime/runtime.js');
		expect(html).toContain('__ulTransport');
		expect(html).toContain('"deal":["read"]');
		const origin = new URL(html.match(/href="([^"]+)\/component-runtime/)?.[1] ?? 'x:').origin;
		expect((res.contents[0] as any)._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [origin] });
		// Older addresses still read it, for chat apps that kept an earlier tool list.
		const old = await crm.readResource({ uri: 'ui://sharable/component-deal_card.0000.html' });
		expect((old.contents[0] as { text: string }).text).toBe(html);
		await crm.close();
	});

	it('say in the transparency report where else they show', async () => {
		const r = await call('explain_app', { app: 'crm', draft: true });
		expect(r.report.code).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^Deal card \(screen part\).*Also shown in chat apps such as Claude/),
				expect.stringMatching(/^Stage picker \(screen part\).*edits a field in forms/),
			]),
		);
	});
});
