// biome-ignore-all lint/suspicious/noExplicitAny: assertions read results freely
/** Start from a spreadsheet (§10.9): upload, inferred columns and sensitive data, table and rows, inline via MCP. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let ws: string;

const CSV = [
	'Customer name,Email,Signed up,Plan,Monthly spend,Notes',
	'Acme Corp,ops@acme.example,2026-01-15,Pro,$1200,Renewal due',
	'Bolt Ltd,hi@bolt.example,2026-02-03,Starter,$90,',
	'Cedar Inc,team@cedar.example,2026-03-21,Pro,"$2,400",Big account',
	'Delta Co,dd@delta.example,2026-04-11,Enterprise,"$9,000",',
	'Echo LLC,echo@echo.example,2026-05-30,Starter,$45,Trial ended',
	'Fox Ltd,fox@fox.example,2026-06-02,Pro,$800,',
	'Gale Co,gale@gale.example,2026-06-19,Starter,$60,',
	'Hart Inc,hart@hart.example,2026-07-07,Pro,$1500,Referral',
].join('\n');

async function upload(name: string, content: string) {
	const form = new FormData();
	form.append('file', new File([content], name));
	const r = await env.server.app.request(`/api/admin/v1/w/${ws}/imports`, {
		method: 'POST',
		headers: { authorization: `Bearer ${maker.token}` },
		body: form,
	});
	return { status: r.status, body: await r.json() };
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'sheets@example.com', 'Shee Ts');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('spreadsheet imports', () => {
	let id = '';

	it('stages an upload and shows what it inferred, including sensitive data', async () => {
		const r = await upload('customers.csv', CSV);
		expect(r.status).toBe(201);
		id = r.body.id;
		const sheet = r.body.sheets[0];
		expect(sheet).toMatchObject({ name: 'customers', rows: 8 });
		const byHeader = Object.fromEntries(sheet.columns.map((c: any) => [c.header, c]));
		expect(byHeader['Customer name']).toMatchObject({ name: 'customer_name', type: 'text' });
		expect(byHeader.Email).toMatchObject({ type: 'email', sensitive: 'Personal' });
		expect(byHeader['Signed up'].type).toBe('date');
		expect(byHeader.Plan).toMatchObject({ type: 'select', options: ['Pro', 'Starter', 'Enterprise'] });
		expect(byHeader['Monthly spend'].type).toBe('currency');
		expect(byHeader.Notes.empty).toBe(4);
		expect(sheet.sample[0]['Customer name']).toBe('Acme Corp');
	});

	it('makes a table and loads the rows, with columns renamed and skipped', async () => {
		const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
		const r = await env.server.core.imports.apply(p, id, {
			label: 'Customer',
			columns: { 'Monthly spend': { label: 'MRR' }, Notes: { skip: true } },
		});
		expect(r).toMatchObject({ table: 'customer', rows: 8, loaded: 8, failed: 0 });
		const t = await maker.request('GET', `/api/admin/v1/w/${ws}/tables/customer`);
		expect(t.body.definition.fields.map((f: any) => f.name)).toEqual([
			'customer_name',
			'email',
			'signed_up',
			'plan',
			'mrr',
		]);
		// Free text from a file is untrusted for AI (D24); numbers and dates aren't free text.
		const labels = Object.fromEntries(
			t.body.definition.fields.map((f: any) => [f.name, f.classification.labels.includes('untrusted')]),
		);
		expect(labels).toMatchObject({ customer_name: true, mrr: false, signed_up: false });
		const rows = await maker.request('GET', `/api/admin/v1/w/${ws}/records/customer?sort=-mrr`);
		expect(rows.body.items[0]).toMatchObject({
			customer_name: 'Delta Co',
			mrr: 9000,
			plan: 'Enterprise',
			signed_up: '2026-04-11',
		});
		expect(rows.body.items[0].sample).toBeUndefined();
		await expect(env.server.core.imports.apply(p, id)).rejects.toThrow('already imported');
	});

	it('refuses files it cannot read', async () => {
		expect((await upload('notes.pdf', 'x')).status).toBe(422);
		expect((await upload('empty.csv', '')).status).toBe(422);
	});

	it('imports an Excel file sent inline through the Builder MCP', async () => {
		const wb = new ExcelJS.Workbook();
		const sheet = wb.addWorksheet('Inventory');
		sheet.addRow(['Item', 'In stock', 'Price', 'Restocked']);
		sheet.addRow(['Mat', 12, 30, new Date('2026-06-01T00:00:00Z')]);
		sheet.addRow(['Block', 40, 8.5, new Date('2026-06-03T00:00:00Z')]);
		sheet.addRow(['Strap', 0, 6, new Date('2026-05-20T00:00:00Z')]);
		const base64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');

		const client = new Client({ name: 'imports-test', version: '1' });
		await client.connect(
			new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
				fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
				requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
			}),
		);
		const call = async (name: string, args: Record<string, unknown>) => {
			const r = (await client.callTool({ name, arguments: args })) as {
				isError?: boolean;
				content: { text: string }[];
			};
			if (r.isError) throw new Error(r.content[0].text);
			return JSON.parse(r.content[0].text);
		};
		const preview = await call('preview_import', { filename: 'stock.xlsx', contentBase64: base64 });
		expect(preview.sheets[0].columns.map((c: any) => [c.name, c.type])).toEqual([
			['item', 'text'],
			['in_stock', 'number'],
			['price', 'number'],
			['restocked', 'date'],
		]);
		const done = await call('import_file', {
			import: preview.id,
			label: 'Stock item',
			columns: { Price: { type: 'currency' } },
		});
		expect(done).toMatchObject({ table: 'stock_item', loaded: 3 });
		const rows = await maker.request('GET', `/api/admin/v1/w/${ws}/records/stock_item?sort=item`);
		expect(rows.body.items.map((r: any) => [r.item, r.in_stock, r.price, r.restocked])).toEqual([
			['Block', 40, 8.5, '2026-06-03'],
			['Mat', 12, 30, '2026-06-01'],
			['Strap', 0, 6, '2026-05-20'],
		]);
		const inline = await call('import_file', { content: 'Name,Size\nA,1\nB,2', filename: 'sizes.csv', label: 'Size' });
		expect(inline).toMatchObject({ table: 'size', loaded: 2 });
		await client.close();
	});
});
