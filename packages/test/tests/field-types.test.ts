// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Changing a field's type (§8.12): the values convert into the new field, in every environment; `forward` and
 * `backward` say how when the obvious conversion isn't right; and writes keep the old and new fields in step, also
 * for an app still on the table's older version.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const draft = (p = '') => `/api/w/${ws}/apps/stock/preview/v1${p}`;
const live = (p = '') => `/api/w/${ws}/apps/stock/v1${p}`;
const tableDef = async () => (await maker.request('GET', admin('/tables/item'))).body.definition;
const raw = async () =>
	env.server.core.db
		.systemRead('test')
		.run((tx) => tx.selectFrom('records').select(['id', 'environment', 'values']).execute());

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	await maker.request('PUT', admin('/tables/item'), {
		label: 'Item',
		pluralLabel: 'Items',
		storage: 'native',
		fields: [
			{ name: 'name', label: 'Name', type: 'text', required: true },
			{ name: 'qty', label: 'Quantity', type: 'text' },
			{ name: 'in_stock', label: 'In stock', type: 'text' },
			{ name: 'status', label: 'Status', type: 'text' },
		],
	});
	await maker.request('PUT', admin('/apps/stock'), { name: 'Stock', assets: ['item'] });
	for (const [name, qty, inStock, status] of [
		['Bolts', '12', 'y', 'Open'],
		['Nuts', 'a few', 'n', 'Open'],
		['Washers', '3', 'y', 'Done'],
	])
		await maker.request('POST', draft('/item'), { name, qty, in_stock: inStock, status });
	await maker.request('POST', admin('/apps/stock/publish'), { note: 'First' });
	// A sandbox with a copy, so the conversion shows there too.
	await maker.request('POST', admin('/environments'), {});
	await maker.request('POST', admin('/environments/sandbox/fill'), {});
});

afterAll(async () => {
	await env?.stop();
});

describe('changing a field type', () => {
	it('converts the values the obvious way, and says which ones it couldn’t', async () => {
		const t = await tableDef();
		const r = await maker.request('PUT', admin('/tables/item'), {
			fields: t.fields.map((f: any) => (f.name === 'qty' ? { ...f, type: 'number' } : f)),
		});
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		expect(r.body.conversions).toEqual([
			{ field: 'qty', label: 'Quantity', converted: 4, failed: 2, examples: ['a few', 'a few'] },
		]);
		const items = (await maker.request('GET', draft('/item?env=production'))).body.items;
		expect(Object.fromEntries(items.map((x: any) => [x.name, x.qty]))).toEqual({ Bolts: 12, Nuts: null, Washers: 3 });
		// The sandbox's copies converted too.
		const sandbox = (await maker.request('GET', draft('/item'))).body.items;
		expect(sandbox.find((x: any) => x.name === 'Bolts').qty).toBe(12);
	});

	it('uses `forward` when the obvious conversion isn’t right', async () => {
		const t = await tableDef();
		const r = await maker.request('PUT', admin('/tables/item'), {
			fields: t.fields.map((f: any) =>
				f.name === 'in_stock' ? { ...f, type: 'boolean', migration: { forward: "value == 'y'" } } : f,
			),
		});
		expect(r.body.conversions[0]).toMatchObject({ field: 'in_stock', converted: 6, failed: 0 });
		const items = (await maker.request('GET', draft('/item?env=production'))).body.items;
		expect(Object.fromEntries(items.map((x: any) => [x.name, x.in_stock]))).toEqual({
			Bolts: true,
			Nuts: false,
			Washers: true,
		});
	});

	it('keeps the old field in step with `backward`', async () => {
		const t = await tableDef();
		const before = t.fields.find((f: any) => f.name === 'status');
		await maker.request('PUT', admin('/tables/item'), {
			fields: t.fields.map((f: any) =>
				f.name === 'status' ? { ...f, type: 'select', options: ['Open', 'Done'], migration: { backward: 'value' } } : f,
			),
		});
		const bolts = (await maker.request('GET', draft('/item?env=production'))).body.items.find(
			(x: any) => x.name === 'Bolts',
		);
		expect(bolts.status).toBe('Open');
		await maker.request('PATCH', draft(`/item/${bolts.id}?env=production`), { status: 'Done' });
		const row = (await raw()).find((x) => x.id === bolts.id && x.environment === 'production');
		expect((row?.values as any)?.[before.id]).toBe('Done');
	});

	it('converts writes from an app still on the older version forward into the new field', async () => {
		// The published app still has Quantity as text (a type change is a new major version for it).
		const old = (await maker.request('GET', live('/item'))).body.items.find((x: any) => x.name === 'Washers');
		expect(old.qty).toBe('3');
		const r = await maker.request('PATCH', live(`/item/${old.id}`), { qty: '7' });
		expect(r.status).toBe(200);
		const now = (await maker.request('GET', draft(`/item/${old.id}?env=production`))).body;
		expect(now.qty).toBe(7);
	});
});
