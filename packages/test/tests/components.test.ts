// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Render functions (§9.4): written by the AI with tests, checked like functions, put on fields, and delivered to the
 * browser as a script a worker runs. Here the script runs in a plain JavaScript context, as the worker would.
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
async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = await result(name, args);
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineRenderer } from '@sharablework/extension-sdk/ui';

export default defineRenderer({
	appliesTo: ['date', 'datetime'],
	render: ({ value, record, now }) => {
		if (record.stage === 'Won' || record.stage === 'Lost') return { segments: [{ text: 'Closed', presentation: 'text' }] };
		const days = Math.ceil((Date.parse(String(value)) - now.getTime()) / 864e5);
		return {
			segments: [
				{
					text: days < 0 ? 'Overdue' : \`\${days}d left\`,
					presentation: 'badge',
					tone: days < 0 ? 'negative' : days < 7 ? 'warning' : 'positive',
				},
			],
		};
	},
});
`;

const TEST = `import { expect, it } from 'vitest';
import { render } from '@sharablework/extension-sdk/ui';
import fn from './sla-badge';

it('counts the days left, and says when it is overdue', () => {
	const now = new Date('2026-12-30T00:00:00Z');
	expect(render(fn, { value: '2027-01-02', record: {}, now }).segments[0]).toMatchObject({ text: '3d left', tone: 'warning' });
	expect(render(fn, { value: '2026-12-01', record: {}, now }).segments[0].text).toBe('Overdue');
	expect(render(fn, { value: '2026-12-01', record: { stage: 'Won' }, now }).segments[0].text).toBe('Closed');
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true });
	maker = await signUp(env, 'ren@example.com', 'Ren Derer');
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

describe('render functions', () => {
	it('are written with tests, checked, and put on a field', async () => {
		const r = await call('upsert_component', {
			app: 'crm',
			name: 'sla_badge',
			label: 'Time left',
			appliesTo: ['date', 'datetime'],
			source: SOURCE,
			test: TEST,
			use: [{ recordType: 'deal', field: 'close_date' }],
		});
		expect(r.check.errors).toEqual([]);
		expect(r.check.tests).toEqual([expect.objectContaining({ ok: true })]);
		const rt = (await maker.request('GET', `/api/admin/v1/w/${ws}/record-types/deal`)).body.definition;
		expect(rt.fields.find((f: any) => f.field === 'close_date').component).toEqual({ display: 'sla_badge' });
	});

	it('reach the browser as a script that shows the value its way', async () => {
		const rt = (await maker.request('GET', `/api/w/${ws}/apps/crm/preview/v1/_runtime`)).body;
		expect(rt.recordTypes.deal.fields.find((f: any) => f.name === 'close_date').renderer).toBe('sla_badge');
		const script = rt.renderers.sla_badge;
		expect(script.appliesTo).toEqual(['date', 'datetime']);
		const sandbox: Record<string, unknown> = {};
		runInNewContext(script.code, sandbox);
		const r = sandbox.__sharableRenderer as { render: (c: unknown) => { segments: { text: string }[] } };
		const out = r.render({
			value: '2027-01-10',
			record: { stage: 'Proposal' },
			field: { name: 'close_date', label: 'Close date', type: 'date' },
			now: new Date('2027-01-01T00:00:00Z'),
			timeZone: 'UTC',
		});
		expect(out.segments[0]).toMatchObject({ text: '9d left', presentation: 'badge', tone: 'positive' });
	});

	it('show in the transparency report, with what they can and can’t reach', async () => {
		const r = await call('explain_app', { app: 'crm', draft: true });
		expect(r.report.code).toEqual(
			expect.arrayContaining([
				expect.stringMatching(
					/^Time left \(display\): shows Close date \(Deals\) its own way, in each person's browser.*no network/,
				),
			]),
		);
	});

	it('can use nothing but the display SDK, and only fit fields of their type', async () => {
		const bad = await call('upsert_component', {
			app: 'crm',
			name: 'leaky',
			label: 'Leaky',
			appliesTo: ['text'],
			source:
				"import { readFileSync } from 'node:fs';\nexport default { render: () => ({ segments: [{ text: String(readFileSync), presentation: 'text' }] }) };",
		});
		expect(JSON.stringify(bad.check.errors)).toMatch(/can only import @sharablework\/extension-sdk\/ui/);
		const wrong = await result('upsert_component', {
			app: 'crm',
			name: 'sla_badge',
			label: 'Time left',
			appliesTo: ['date', 'datetime'],
			source: SOURCE,
			use: [{ recordType: 'deal', field: 'title' }],
		});
		expect(wrong.isError).toBe(true);
		expect(wrong.content[0].text).toMatch(/shows date or datetime fields, and 'Title' is text/);
	});
});
