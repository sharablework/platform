// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * What design mode saves (§7.8): calculated fields from templates and from a description, checked before they are
 * offered; field settings cleared with null.
 */
import { templateToFormula } from '@sharablework/metadata';
import type { ModelRequest, ModelsPort } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const replies: string[] = [];
const asked: ModelRequest[] = [];

/** A model that answers with the next scripted reply. */
const model: ModelsPort = {
	defaultModel: 'scripted',
	async generate(r) {
		asked.push(r);
		return { text: replies.shift() ?? '{}', model: 'scripted', usage: { inputTokens: 0, outputTokens: 0 } };
	},
};

beforeAll(async () => {
	env = await startTestEnv({ host: { models: model } });
	maker = await signUp(env, 'maker@example.com', 'Mia Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
});

afterAll(async () => {
	await env?.stop();
});

describe('calculated fields', () => {
	it('adds one from a template, which computes, and keeps the template to edit later', async () => {
		const table = (await maker.request('GET', admin('/tables/deal'))).body;
		const template = { kind: 'math', a: { field: 'amount' }, op: '*', b: { number: 2 } } as const;
		const made = templateToFormula(template, table.definition.fields);
		const r = await maker.request('PUT', admin('/tables/deal'), {
			fields: [...table.definition.fields, { label: 'Double amount', ...made, formulaTemplate: template }],
		});
		expect(r.status).toBe(200);
		const field = r.body.definition.fields.find((f: any) => f.label === 'Double amount');
		expect(field).toMatchObject({ type: 'currency', formulaTemplate: template });
		// Design mode adds it to the data type too, as here.
		const rt = (await maker.request('GET', admin('/record-types/deal'))).body.definition;
		await maker.request('PUT', admin('/record-types/deal'), {
			fields: [...rt.fields, { field: 'double_amount', visible: true }],
		});
		const rows = (await maker.request('GET', admin('/records/deal?sort=-amount&limit=1'))).body.items;
		expect(rows[0].double_amount).toBe(rows[0].amount * 2);

		// Switching it to a custom calculation clears the template.
		const t2 = (await maker.request('GET', admin('/tables/deal'))).body.definition;
		const cleared = await maker.request('PUT', admin('/tables/deal'), {
			fields: t2.fields.map((f: any) =>
				f.name === 'double_amount' ? { ...f, formula: 'amount * 3.0', formulaTemplate: null } : f,
			),
		});
		expect(cleared.status).toBe(200);
		expect(cleared.body.definition.fields.find((f: any) => f.name === 'double_amount').formulaTemplate).toBeUndefined();
		// The changed calculation is a new field; the data type follows it, so the app keeps working.
		const after = (await maker.request('GET', admin('/record-types/deal'))).body.definition;
		expect(after.fields.map((f: any) => f.field)).toContain('double_amount');
		expect((await maker.request('GET', `/api/w/${ws}/apps/crm/preview/v1/_runtime`)).status).toBe(200);
	});

	it('writes one from a description, checked first and retried once when it does not check', async () => {
		replies.push(
			'{"formula": "amount * 0.1", "type": "text", "label": "Commission", "description": "A tenth of the amount."}',
			'Here you go: {"formula": "amount * 0.1", "type": "currency", "label": "Commission", "description": "A tenth of the amount."}',
		);
		const r = await maker.request('POST', admin('/ai/formula'), { table: 'deal', request: 'ten percent commission' });
		expect(r.status).toBe(200);
		expect(r.body).toEqual({
			formula: 'amount * 0.1',
			type: 'currency',
			label: 'Commission',
			description: 'A tenth of the amount.',
		});
		// The model saw the fields by name, and the first reply's error.
		expect(asked[0].system).toContain('- amount (Amount): currency');
		expect(asked[1].messages.at(-1)?.content).toContain("That doesn't work");
	});

	it('gives up plainly when the model cannot write a working one', async () => {
		replies.push('{"formula": "nope(", "type": "number"}', '{"formula": "nope(", "type": "number"}');
		const r = await maker.request('POST', admin('/ai/formula'), { table: 'deal', request: 'something odd' });
		expect(r.status).toBe(422);
		expect(r.body.detail).toMatch(/couldn't write a working calculation/);
	});
});

describe('preview as', () => {
	const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;
	let sam: Client;
	let samId: string;

	beforeAll(async () => {
		sam = await signUp(env, 'sam.preview@example.com', 'Sam Seller');
		samId = (await maker.request('POST', admin('/members'), { email: 'sam.preview@example.com', role: 'member' })).body
			.id;
		const app = await maker.request('GET', admin('/apps/crm'));
		const roles = [
			{
				name: 'seller',
				label: 'Seller',
				default: true,
				permissions: [
					{
						recordType: 'deal',
						operations: { create: true, read: true, update: true, delete: false },
						rowFilter: { field: 'owner', op: 'eq', value: { context: 'currentUser' } },
						hiddenFields: ['discount'],
					},
					{ recordType: 'company', operations: { create: false, read: true, update: false, delete: false } },
				],
			},
		];
		const put = await maker.request('PUT', admin('/apps/crm'), { roles }, { 'if-match': `"${app.body.revision}"` });
		expect(put.status).toBe(200);
	});

	it('shows a builder the app as one person sees it, on the server', async () => {
		const as = { 'sharable-preview-as': `member:${samId}` };
		const runtime = await maker.request('GET', preview('/_runtime'), undefined, as);
		expect(runtime.status).toBe(200);
		expect(runtime.body).toMatchObject({
			previewAs: 'Sam Seller',
			roles: ['seller'],
			currentMember: samId,
			canBuild: true,
		});
		expect(runtime.body.appRoles).toEqual([{ name: 'seller', label: 'Seller' }]);
		expect(runtime.body.recordTypes.deal.fields.map((f: any) => f.name)).not.toContain('discount');
		expect(runtime.body.recordTypes.company.operations.create).toBe(false);
		// Sam owns no deals, so previewing as Sam shows none; the builder still sees them all.
		expect((await maker.request('GET', preview('/deal'), undefined, as)).body.items).toEqual([]);
		expect((await maker.request('GET', preview('/deal'))).body.items.length).toBeGreaterThan(0);
		expect((await maker.request('POST', preview('/company'), { name: 'Nope' }, as)).status).toBe(403);
	});

	it('previews a role, with the builder as the current user', async () => {
		const as = { 'sharable-preview-as': 'role:seller' };
		const runtime = await maker.request('GET', preview('/_runtime'), undefined, as);
		expect(runtime.body).toMatchObject({ previewAs: 'Seller', roles: ['seller'] });
		expect(runtime.body.currentMember).not.toBe(samId);
		expect(
			(await maker.request('GET', preview('/deal/x'), undefined, { 'sharable-preview-as': 'role:nope' })).status,
		).toBe(404);
	});

	it("is for the app's builders only", async () => {
		// Someone who doesn't build the app can't reach its draft at all, with or without "Preview as".
		const r = await sam.request('GET', preview('/_runtime'), undefined, { 'sharable-preview-as': `member:${samId}` });
		expect(r.status).toBe(404);
	});
});

describe('list totals', () => {
	const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;

	it('totals every matching record, not just the page', async () => {
		const all = (await maker.request('GET', preview('/deal?limit=500'))).body.items;
		const sum = all.reduce((s: number, d: any) => s + (d.amount ?? 0), 0);
		const r = await maker.request('GET', preview('/deal?limit=1&totals=sum:amount,max:amount,avg:discount'));
		expect(r.status).toBe(200);
		expect(r.body.items).toHaveLength(1);
		expect(r.body.totals['sum:amount']).toBe(sum);
		expect(r.body.totals['max:amount']).toBe(Math.max(...all.map((d: any) => d.amount ?? 0)));
		expect(typeof r.body.totals['avg:discount']).toBe('number');
	});

	it("won't total text, or a field the person can't see", async () => {
		expect((await maker.request('GET', preview('/deal?totals=sum:title'))).status).toBe(422);
		const hidden = await maker.request('GET', preview('/deal?totals=sum:discount'), undefined, {
			'sharable-preview-as': 'role:seller',
		});
		expect(hidden.status).toBe(422);
	});
});

describe('queries', () => {
	const preview = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;

	beforeAll(async () => {
		const put = (name: string, body: Record<string, unknown>) =>
			maker.request('PUT', admin(`/queries/${name}`), { recordType: 'deal', ...body });
		expect(
			(
				await put('deals_by_stage', {
					groupBy: [{ field: 'stage' }],
					measures: [
						{ name: 'deals', fn: 'count' },
						{ name: 'value', fn: 'sum', field: 'amount' },
					],
					sort: [{ field: 'value', direction: 'desc' }],
				})
			).status,
		).toBe(201);
		expect(
			(await put('deals_by_company', { groupBy: [{ field: 'company' }], measures: [{ name: 'deals', fn: 'count' }] }))
				.status,
		).toBe(201);
		expect(
			(await put('discount_total', { measures: [{ name: 'discount', fn: 'sum', field: 'discount' }] })).status,
		).toBe(201);
	});

	it('groups and totals every record the person can see', async () => {
		const all = (await maker.request('GET', preview('/deal?limit=500'))).body.items;
		const r = await maker.request('GET', preview('/_queries/deals_by_stage'));
		expect(r.status).toBe(200);
		expect(r.body.columns.map((c: any) => [c.name, c.kind])).toEqual([
			['stage', 'group'],
			['deals', 'measure'],
			['value', 'measure'],
		]);
		const count = r.body.rows.reduce((s: number, x: any) => s + x.deals, 0);
		expect(count).toBe(all.length);
		const values = r.body.rows.map((x: any) => x.value ?? 0);
		expect([...values].sort((a, b) => b - a)).toEqual(values);
	});

	it('labels grouped links with their titles', async () => {
		const r = await maker.request('GET', preview('/_queries/deals_by_company'));
		const ids = r.body.rows.map((x: any) => x.company);
		expect(Object.keys(r.body.labels.company).sort()).toEqual([...ids].filter(Boolean).sort());
		expect(Object.values(r.body.labels.company).every((t) => typeof t === 'string' && t !== 'Untitled')).toBe(true);
	});

	it("follows the person's access: their rows only, and no hidden fields", async () => {
		const members = (await maker.request('GET', admin('/members'))).body.items;
		const sam = members.find((m: any) => m.displayName === 'Sam Seller');
		const as = { 'sharable-preview-as': `member:${sam.id}` };
		const r = await maker.request('GET', preview('/_queries/deals_by_stage'), undefined, as);
		expect(r.status).toBe(200);
		expect(r.body.rows).toEqual([]);
		expect((await maker.request('GET', preview('/_queries/discount_total'), undefined, as)).status).toBe(403);
		expect((await maker.request('GET', preview('/_queries/nope'))).status).toBe(404);
	});
});

describe('pages', () => {
	const page = (rows: unknown[]) => ({
		name: 'sales',
		label: 'Sales',
		path: '/sales',
		kind: 'dashboard',
		layout: { columns: 12, rows },
	});

	it('saves a dashboard whose blocks use their queries', async () => {
		const r = await maker.request(
			'PUT',
			admin('/pages/sales'),
			page([
				{
					cells: [
						{ span: 3, block: { kind: 'metric', query: 'deals_by_stage', measure: 'nope', title: 'Pipeline' } },
						{ span: 9, block: { kind: 'chart', query: 'deals_by_stage', chart: 'bar', x: 'stage', series: ['deals'] } },
					],
				},
			]),
		);
		expect(r.status).toBe(422);
		expect(r.body.errors.map((e: any) => e.code)).toEqual(['unknown_measure']);
		const ok = await maker.request(
			'PUT',
			admin('/pages/sales'),
			page([
				{
					cells: [
						{ span: 3, block: { kind: 'metric', query: 'deals_by_stage', measure: 'value', title: 'Pipeline' } },
						{ span: 9, block: { kind: 'chart', query: 'deals_by_stage', chart: 'bar', x: 'stage', series: ['deals'] } },
						{ span: 12, block: { kind: 'view', view: 'nope' } },
					],
				},
			]),
		);
		expect(ok.status).toBe(422);
		expect(ok.body.errors.map((e: any) => e.code)).toEqual(['unknown_view']);
		const good = await maker.request(
			'PUT',
			admin('/pages/sales'),
			page([
				{
					cells: [
						{ span: 6, block: { kind: 'chart', query: 'deals_by_stage', chart: 'pie', x: 'stage', series: ['value'] } },
					],
				},
			]),
		);
		expect(good.status).toBe(201);
	});
});
