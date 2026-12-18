// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * Connectors in code (§9.6): when a description can't capture an API, the AI writes the connector in TypeScript. It
 * is checked and tested like a function, runs in the same sandbox, reaches only its declared hosts through the
 * egress proxy, and its objects become tables like any other system's.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const invoices = [
	{ ref: 'INV-1', customer: 'Acme', total: '1200.50', paid: 'yes' },
	{ ref: 'INV-2', customer: 'Bluebird', total: '80', paid: 'no' },
	{ ref: 'INV-3', customer: 'Cedar', total: '4300', paid: 'no' },
];
const calls: string[] = [];

async function call(name: string, args: Record<string, unknown>): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

/** A ledger API that signs nothing a description could express: a key in a custom header, two invoices a page. */
const ledger = (async (input: string, init?: RequestInit) => {
	const url = new URL(input);
	calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}${url.search}`);
	const json = (b: unknown, status = 200) =>
		new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
	if (url.host !== 'api.ledger.example') return json({ error: 'wrong host' }, 404);
	if (new Headers(init?.headers).get('x-ledger-key') !== 'lk-123') return json({ error: 'bad key' }, 401);
	if (url.pathname === '/invoices' && (init?.method ?? 'GET') === 'GET') {
		const from = Number(url.searchParams.get('after') ?? 0);
		const page = invoices.slice(from, from + 2);
		return json({ data: page, next: from + 2 < invoices.length ? String(from + 2) : null });
	}
	if (url.pathname === '/invoices' && init?.method === 'POST') {
		const inv = { ref: `INV-${invoices.length + 1}`, ...JSON.parse(String(init.body)) };
		invoices.push(inv);
		return json(inv, 201);
	}
	return json({ error: 'not found' }, 404);
}) as unknown as typeof fetch;

const SOURCE = `import { ConnectorError, defineConnector } from '@sharablework/extension-sdk/connector';

const BASE = 'https://api.ledger.example';

export default defineConnector({
	objects: [
		{
			name: 'invoice',
			label: 'Invoice',
			fields: [
				{ name: 'ref', label: 'Reference', type: 'text', key: true },
				{ name: 'customer', label: 'Customer', type: 'text', title: true, required: true },
				{ name: 'total', label: 'Total', type: 'currency' },
				{ name: 'paid', label: 'Paid', type: 'boolean' },
			],
		},
	],
	async list(ctx, { cursor }) {
		const res = await ctx.fetch(BASE + '/invoices' + (cursor ? '?after=' + cursor : ''), {
			headers: { 'x-ledger-key': String(ctx.credential.apiKey) },
		});
		if (res.status === 401) throw new ConnectorError('credentials_expired', 'The ledger refused the key.');
		const body = (await res.json()) as { data: Record<string, string>[]; next: string | null };
		return {
			records: body.data.map((i) => ({ id: i.ref, values: { ...i, paid: i.paid === 'yes' } })),
			cursor: body.next ?? undefined,
		};
	},
	async create(ctx, { values }) {
		const res = await ctx.fetch(BASE + '/invoices', {
			method: 'POST',
			headers: { 'x-ledger-key': String(ctx.credential.apiKey), 'content-type': 'application/json' },
			body: JSON.stringify({ ...values, paid: values.paid ? 'yes' : 'no' }),
		});
		const made = (await res.json()) as Record<string, string>;
		return { id: made.ref, values: made };
	},
});
`;

const TEST = `import { expect, it } from 'vitest';
import { testContext } from '@sharablework/extension-sdk/connector';
import connector from './ledger';

it('reads a page of invoices', async () => {
	const ctx = testContext({
		credential: { apiKey: 'k' },
		fetch: (async () => new Response(JSON.stringify({ data: [{ ref: 'A', customer: 'X', total: '1', paid: 'yes' }], next: null }))) as never,
	});
	const page = await connector.list(ctx, { object: 'invoice', pageSize: 10 });
	expect(page.records[0]).toEqual({ id: 'A', values: { ref: 'A', customer: 'X', total: '1', paid: true } });
	expect(page.cursor).toBeUndefined();
});
`;

beforeAll(async () => {
	env = await startTestEnv({ listen: true, host: { egress: { fetch: ledger } } });
	maker = await signUp(env, 'ledger@example.com', 'Lee Ledger');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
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

describe('connectors in code', () => {
	it('are written by the AI, type checked and tested in the sandbox', async () => {
		const broken = await call('upsert_connector', {
			name: 'ledger',
			label: 'Ledger',
			kind: 'code',
			network: ['api.ledger.example'],
			auth: { kind: 'apiKey', help: 'Settings → Keys in the ledger' },
			source: SOURCE.replace('body.data.map', 'body.rows.map'),
		});
		expect(broken.check.ok).toBe(false);
		expect(broken.check.errors[0]).toMatchObject({ path: expect.stringMatching(/^source:\d+:\d+$/) });
		const r = await call('upsert_connector', {
			name: 'ledger',
			label: 'Ledger',
			kind: 'code',
			network: ['api.ledger.example'],
			auth: { kind: 'apiKey', help: 'Settings → Keys in the ledger' },
			source: SOURCE,
			test: TEST,
		});
		expect(r.check).toMatchObject({ ok: true, errors: [], objects: ['invoice'] });
		expect(r.check.tests).toEqual([expect.objectContaining({ name: 'reads a page of invoices', ok: true })]);
	});

	it('connect with a key typed in Studio, tried through the code', async () => {
		const offered = (await maker.request('GET', admin('/connections'))).body.available;
		expect(offered).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: 'ledger', auth: 'apiKey', custom: true })]),
		);
		const wrong = await maker.request('POST', admin('/connections/start'), { connector: 'ledger', apiKey: 'nope' });
		expect(wrong.status, JSON.stringify(wrong.body)).toBe(422);
		expect(wrong.body.detail).toMatch(/didn't accept that key/);
		const ok = await maker.request('POST', admin('/connections/start'), { connector: 'ledger', apiKey: 'lk-123' });
		expect(ok.status, JSON.stringify(ok.body)).toBe(200);
	});

	it('read every page and install as a table, reaching only their own host', async () => {
		const t = await call('test_connector', { connector: 'ledger' });
		expect(t.objects).toEqual([expect.objectContaining({ object: 'invoice', ok: true, records: 3 })]);
		const conn = (await maker.request('GET', admin('/connections'))).body.items[0].id;
		const r = await maker.request('POST', admin(`/connections/${conn}/install`), { object: 'invoice' });
		expect(r.status, JSON.stringify(r.body)).toBe(201);
		await maker.request('PUT', admin('/apps/books'), { name: 'Books', assets: [r.body.table] });
		const app = (p = '') => `/api/w/${ws}/apps/books/preview/v1${p}`;
		const f = encodeURIComponent(JSON.stringify({ field: 'paid', op: 'eq', value: false }));
		const unpaid = (await maker.request('GET', app(`/invoice?filter=${f}&sort=-total`))).body.items;
		expect(unpaid.map((x: any) => [x.customer, x.total])).toEqual([
			['Cedar', 4300],
			['Bluebird', 80],
		]);
		const made = await maker.request('POST', app('/invoice'), { customer: 'Delta', total: 50, paid: false });
		expect(made.status, JSON.stringify(made.body)).toBe(201);
		expect(invoices.at(-1)).toMatchObject({ customer: 'Delta', paid: 'no' });
		expect(calls.every((c) => c.includes('api.ledger.example'))).toBe(true);
	});

	it('can’t reach a host they didn’t declare', async () => {
		await call('upsert_connector', {
			name: 'ledger',
			label: 'Ledger',
			kind: 'code',
			network: ['api.ledger.example'],
			auth: { kind: 'apiKey' },
			source: SOURCE.replace("const BASE = 'https://api.ledger.example'", "const BASE = 'https://evil.example'"),
		});
		const t = await call('test_connector', { connector: 'ledger' });
		expect(t.objects[0]).toMatchObject({ ok: false, error: expect.stringMatching(/evil\.example/) });
		expect(calls.some((c) => c.includes('evil.example'))).toBe(false);
	});
});
