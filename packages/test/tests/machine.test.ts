// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * The machine (§7.11): an app as layers of building blocks, surfaces on top and storage at the bottom, joined by
 * wires; every block a trail names is a block on the machine, so a replay always has somewhere to go.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let member: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'machine-owner@example.com', 'Max Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
	member = await signUp(env, 'machine-member@example.com', 'Mia Member');
	await ok(maker.request('POST', admin('/members'), { email: 'machine-member@example.com', role: 'member' }));
});

afterAll(async () => {
	await env?.stop();
});

function checkShape(m: any) {
	expect(m.layers.map((l: any) => l.id)).toEqual(['surfaces', 'views', 'logic', 'types', 'tables', 'storage']);
	const refs = new Set(m.layers.flatMap((l: any) => l.blocks.map((b: any) => b.ref)));
	expect(refs.size).toBe(m.blockCount);
	for (const w of m.wires) {
		expect(refs.has(w.from), `wire from ${w.from}`).toBe(true);
		expect(refs.has(w.to), `wire to ${w.to}`).toBe(true);
	}
	// Every block says what it is in words, and every layer but logic has something in it.
	for (const l of m.layers) {
		if (l.id !== 'logic') expect(l.blocks.length, l.id).toBeGreaterThan(0);
		for (const b of l.blocks) {
			expect(b.layer).toBe(l.id);
			expect(b.label.length).toBeGreaterThan(0);
		}
	}
	return refs;
}

describe('the machine', () => {
	it('draws the CRM from its surfaces down to storage', async () => {
		const m = await ok(maker.request('GET', admin('/apps/crm/machine')));
		const refs = checkShape(m);
		for (const ref of ['surface:web', 'recordType:deal', 'table:deal', 'storage:native', 'view:deal_form'])
			expect(refs.has(ref), ref).toBe(true);
		// Data types sit on their tables, and tables on storage.
		expect(m.wires).toContainEqual({ from: 'recordType:deal', to: 'table:deal' });
		expect(m.wires).toContainEqual({ from: 'table:deal', to: 'storage:native' });
		const deal = m.layers.find((l: any) => l.id === 'types').blocks.find((b: any) => b.ref === 'recordType:deal');
		expect(deal.summary.length).toBeGreaterThan(0);
	});

	it('names every block a trail passes through', async () => {
		const data = `/api/w/${ws}/apps/crm/v1`;
		const company = (await ok(maker.request('GET', `${data}/company`))).items[0].id;
		await ok(
			maker.request(
				'POST',
				`${data}/deal`,
				{ title: 'Machine deal', company, amount: 500 },
				{ 'sharable-channel': 'ui', 'sharable-view': 'deal_form' },
			),
		);
		const m = await ok(maker.request('GET', admin('/apps/crm/machine')));
		const refs = new Set(m.layers.flatMap((l: any) => l.blocks.map((b: any) => b.ref)));
		const list = await ok(maker.request('GET', admin('/apps/crm/trails')));
		const t = list.items.find((x: any) => x.recordTitle === 'Machine deal');
		const full = await ok(maker.request('GET', admin(`/trails/${t.id}`)));
		for (const s of full.steps) expect(refs.has(s.block), s.block).toBe(true);
	});

	it('is for builders only', async () => {
		const r = await member.request('GET', admin('/apps/crm/machine'));
		expect(r.status).toBe(403);
	});

	it('builds an app with a dashboard and public form into a machine', async () => {
		await ok(
			maker.request('PUT', admin('/tables/feedback'), {
				label: 'Feedback',
				pluralLabel: 'Feedback',
				storage: 'native',
				fields: [
					{ name: 'title', label: 'Summary', type: 'text', required: true },
					{ name: 'rating', label: 'Rating', type: 'number' },
				],
			}),
		);
		await ok(
			maker.request('PUT', admin('/queries/feedback_count'), {
				label: 'Responses',
				recordType: 'feedback',
				measures: [{ name: 'count', fn: 'count' }],
			}),
		);
		await ok(
			maker.request('PUT', admin('/pages/feedback_results'), {
				label: 'Results',
				path: '/results',
				kind: 'dashboard',
				layout: {
					columns: 12,
					rows: [{ cells: [{ span: 12, block: { kind: 'metric', query: 'feedback_count', measure: 'count' } }] }],
				},
			}),
		);
		await ok(
			maker.request('PUT', admin('/pages/feedback_form'), {
				label: 'Share feedback',
				path: '/submit',
				kind: 'site',
				public: true,
				layout: {
					columns: 12,
					rows: [{ cells: [{ span: 12, block: { kind: 'form', formView: 'feedback_form' } }] }],
				},
			}),
		);
		await ok(
			maker.request('PUT', admin('/apps/feedback-portal'), {
				name: 'Feedback Portal',
				assets: ['feedback', 'query:feedback_count', 'page:feedback_results', 'page:feedback_form'],
				home: 'feedback_results',
				navigation: [
					{ kind: 'page', page: 'feedback_results', label: 'Results' },
					{ kind: 'view', view: 'feedback_list', label: 'Responses' },
				],
			}),
		);
		const refs = checkShape(await ok(maker.request('GET', admin('/apps/feedback-portal/machine'))));
		expect(refs.has('page:feedback_results')).toBe(true);
		expect(refs.has('page:feedback_form')).toBe(true);
		expect(refs.has('query:feedback_count')).toBe(true);
	});

	it('puts every app on the shelf', async () => {
		const shelf = await ok(maker.request('GET', admin('/machines')));
		const slugs = shelf.items.map((a: any) => a.slug);
		for (const s of ['crm', 'feedback-portal']) expect(slugs).toContain(s);
		const crm = shelf.items.find((a: any) => a.slug === 'crm');
		expect(crm.layers).toHaveLength(6);
		expect(crm.today).toBeGreaterThan(0);
	});

	it('includes app-owned and shared data flows on the tables layer with wires and usedBy', async () => {
		// Create an app-owned data flow in CRM reading `deal` and producing `deal_summary`.
		await ok(
			maker.request('PUT', admin('/apps/crm/pipelines/deal_summary_flow'), {
				label: 'Deal summary',
				output: 'deal_summary',
				sources: [
					{
						table: 'deal',
						columns: [
							{ from: 'stage', to: 'stage' },
							{ from: 'amount', to: 'amount' },
						],
					},
				],
				steps: [
					{
						step: 'aggregate',
						groupBy: ['stage'],
						measures: [{ to: 'total', fn: 'sum', column: 'amount' }],
					},
				],
			}),
		);
		await env.runJobs();

		const m1 = await ok(maker.request('GET', admin('/apps/crm/machine')));
		const refs1 = checkShape(m1);
		expect(refs1.has('pipeline:deal_summary_flow')).toBe(true);
		expect(refs1.has('table:deal_summary')).toBe(true);
		const tablesLayer = m1.layers.find((l: any) => l.id === 'tables');
		const flowBlock1 = tablesLayer.blocks.find((b: any) => b.ref === 'pipeline:deal_summary_flow');
		expect(flowBlock1).toMatchObject({
			kind: 'dataFlow',
			label: 'Deal summary',
			shared: false,
		});
		// Wires: output table depends on data flow; data flow depends on source table.
		expect(m1.wires).toContainEqual({ from: 'table:deal_summary', to: 'pipeline:deal_summary_flow' });
		expect(m1.wires).toContainEqual({ from: 'pipeline:deal_summary_flow', to: 'table:deal' });

		// Share flow + output (`mode: 'flow'`) and reuse it in Feedback Portal.
		await ok(maker.request('POST', admin('/assets/pipeline:deal_summary_flow/share'), { mode: 'flow' }));
		await ok(maker.request('POST', admin('/apps/feedback-portal/uses'), { asset: 'pipeline:deal_summary_flow' }));

		const m2 = await ok(maker.request('GET', admin('/apps/crm/machine')));
		const flowBlock2 = m2.layers
			.find((l: any) => l.id === 'tables')
			.blocks.find((b: any) => b.ref === 'pipeline:deal_summary_flow');
		expect(flowBlock2.shared).toBe(true);
		expect(flowBlock2.usedBy).toContain('Feedback Portal');

		const mConsumer = await ok(maker.request('GET', admin('/apps/feedback-portal/machine')));
		const consumerRefs = checkShape(mConsumer);
		expect(consumerRefs.has('pipeline:deal_summary_flow')).toBe(true);
		expect(consumerRefs.has('table:deal_summary')).toBe(true);
	});
});
