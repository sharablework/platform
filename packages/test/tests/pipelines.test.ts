// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Pipelines (§13.3): tables made from other tables in declared steps, kept up to date, read-only to people, with the
 * sources' classification carried to the output and the workspace's data rules applied on the pipeline channel.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const crm = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;
const rows = async (table: string) =>
	(await maker.request('GET', admin(`/records/${table}?limit=100`))).body.items as any[];

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	// A second Ada, in shouting caps with spaces: the pipeline tidies and folds her into one.
	const companies = (await maker.request('GET', crm('/company'))).body.items;
	await maker.request('POST', crm('/contact'), {
		full_name: 'Ada Park',
		email: '  ADA@Acme.Example ',
		phone: '555 010 0199',
		company: companies.find((c: any) => c.name === 'Acme Robotics').id,
	});
});

afterAll(async () => {
	await env?.stop();
});

describe('pipelines', () => {
	it('makes a clean, de-duplicated table from another one, and keeps its classification', async () => {
		const r = await maker.request('PUT', admin('/pipelines/contact_directory'), {
			label: 'Contact directory',
			output: 'contact_directory',
			sources: [
				{
					table: 'contact',
					columns: [
						{ from: 'full_name', to: 'name' },
						{ from: 'email', to: 'email' },
						{ from: 'phone', to: 'phone' },
						{ from: 'company', to: 'company' },
					],
				},
			],
			steps: [
				{ step: 'normalise', columns: ['email'], options: { trim: true, case: 'lower' } },
				{ step: 'normalise', columns: ['phone'], options: { phoneE164: true } },
				{ step: 'dedupe', keys: ['email'], keep: 'mostComplete' },
			],
		});
		expect(r.status).toBe(200);
		expect(r.body).toMatchObject({ output: 'contact_directory', columns: ['name', 'email', 'phone', 'company'] });
		await env.runJobs();
		const runs = (await maker.request('GET', admin('/pipelines/contact_directory/runs'))).body;
		expect(runs.runs[0]).toMatchObject({ status: 'completed', counts: { read: 4, made: 3, created: 3 } });
		expect(runs.refresh).toBe('Runs shortly after its sources change and when someone runs it');
		const out = await rows('contact_directory');
		expect(out.map((x) => x.email).sort()).toEqual(['ada@acme.example', 'ben@bluebird.example', 'chen@cedar.example']);
		expect(out.find((x) => x.email === 'ada@acme.example').phone).toBe('+15550100199');
		// Links still point at the companies.
		expect(out.find((x) => x.email === 'ada@acme.example').company.display).toBe('Acme Robotics');
		// Sensitive in the source, sensitive in the output.
		const table = (await maker.request('GET', admin('/tables/contact_directory'))).body.definition;
		const contact = (await maker.request('GET', admin('/tables/contact'))).body.definition;
		const level = (t: any, n: string) => t.fields.find((f: any) => f.name === n).classification;
		expect(level(table, 'email')).toMatchObject({
			level: level(contact, 'email').level,
			labels: level(contact, 'email').labels,
		});
		expect(table.pipeline).toBe('contact_directory');
	});

	it('can be changed: saving it again updates it and its output table', async () => {
		const r = await maker.request('PUT', admin('/pipelines/contact_directory'), {
			label: 'Contact directory',
			description: 'One row per email address.',
			output: 'contact_directory',
			sources: [
				{
					table: 'contact',
					columns: [
						{ from: 'full_name', to: 'name' },
						{ from: 'email', to: 'email' },
						{ from: 'phone', to: 'phone' },
						{ from: 'company', to: 'company' },
					],
				},
			],
			steps: [
				{ step: 'normalise', columns: ['email'], options: { trim: true, case: 'lower' } },
				{ step: 'normalise', columns: ['phone'], options: { phoneE164: true } },
				{ step: 'dedupe', keys: ['email'], keep: 'mostComplete' },
			],
		});
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		await env.runJobs();
		const list = (await maker.request('GET', admin('/pipelines'))).body.items;
		expect(list.find((p: any) => p.name === 'contact_directory').description).toBe('One row per email address.');
	});

	it('keeps its output read-only to people', async () => {
		const r = await maker.request('POST', admin('/records/contact_directory'), { name: 'Sneaky' });
		expect(r.status).toBe(403);
	});

	it('runs again shortly after a source changes, changing only what differs', async () => {
		const companies = (await maker.request('GET', crm('/company'))).body.items;
		await maker.request('POST', crm('/contact'), {
			full_name: 'Dee Ng',
			email: 'dee@cedar.example',
			company: companies.find((c: any) => c.name === 'Cedar Software').id,
		});
		await env.runJobs();
		const runs = (await maker.request('GET', admin('/pipelines/contact_directory/runs'))).body.runs;
		expect(runs[0]).toMatchObject({ trigger: 'upstream', status: 'completed', counts: { created: 1, unchanged: 3 } });
		expect(await rows('contact_directory')).toHaveLength(4);
	});

	it('summarises: deals by stage', async () => {
		const r = await maker.request('PUT', admin('/pipelines/deals_by_stage'), {
			label: 'Deals by stage',
			output: 'deals_by_stage',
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
					measures: [
						{ to: 'deals', fn: 'count' },
						{ to: 'total', fn: 'sum', column: 'amount' },
					],
				},
			],
			refresh: { afterSources: true, schedule: { cron: '0 6 * * *' } },
		});
		expect(r.status).toBe(200);
		await env.runJobs();
		const out = await rows('deals_by_stage');
		const deals = (await maker.request('GET', crm('/deal?limit=100'))).body.items;
		expect(out.reduce((a, x) => a + x.deals, 0)).toBe(deals.length);
		const won = deals.filter((d: any) => d.stage === 'Won').reduce((a: number, d: any) => a + (d.amount ?? 0), 0);
		expect(out.find((x) => x.stage === 'Won')?.total ?? 0).toBe(won);
		const table = (await maker.request('GET', admin('/tables/deals_by_stage'))).body.definition;
		expect(table.fields.find((f: any) => f.name === 'total').type).toBe('currency');
		const list = (await maker.request('GET', admin('/pipelines'))).body.items;
		expect(list.find((p: any) => p.name === 'deals_by_stage')).toMatchObject({
			sources: ['Deals'],
			steps: ['Group and summarise'],
			refresh: expect.stringContaining('every day'),
		});
	});

	it("applies the workspace's data rules on the pipeline channel", async () => {
		const before = (await maker.request('GET', admin('/data-rules'))).body;
		const put = await maker.request('PUT', admin('/data-rules'), {
			policies: [
				...before.policies,
				{
					id: 'mask-personal-in-pipelines',
					when: "'pii' in field.classification.labels && channel == 'pipeline'",
					effect: { mask: 'partial' },
				},
			],
			audience: before.audience,
		});
		expect(put.status).toBe(200);
		await maker.request('POST', admin('/pipelines/contact_directory/run'));
		await env.runJobs();
		const out = await rows('contact_directory');
		expect(out.every((x) => !x.email || x.email.startsWith('•'))).toBe(true);
	});

	it("refuses what it can't run, in words", async () => {
		const bad = await maker.request('PUT', admin('/pipelines/broken'), {
			label: 'Broken',
			output: 'company',
			sources: [{ table: 'contact', columns: [{ from: 'nope', to: 'x' }] }],
			steps: [{ step: 'dedupe', keys: ['missing'], keep: 'first' }],
			refresh: { afterSources: false, schedule: { cron: 'often' } },
		});
		expect(bad.status).toBe(422);
		const messages = JSON.stringify(bad.body);
		expect(messages).toMatch(/Contact has no field 'nope'/);
		expect(messages).toMatch(/no column 'missing'/);
		expect(messages).toMatch(/already a table called 'company'/);
		const loop = await maker.request('PUT', admin('/pipelines/loop'), {
			label: 'Loop',
			output: 'loop_out',
			sources: [{ table: 'contact_directory', columns: [{ from: 'name', to: 'name' }] }],
		});
		expect(loop.status).toBe(200);
		const back = await maker.request('PUT', admin('/pipelines/contact_directory'), {
			label: 'Contact directory',
			output: 'contact_directory',
			sources: [{ table: 'loop_out', columns: [{ from: 'name', to: 'name' }] }],
		});
		expect(back.status).toBe(422);
		expect(JSON.stringify(back.body)).toMatch(/run each other forever/);
	});

	it('owns data flows inside an app, exports them, explains them, and supports all 3 sharing modes (output, flow, full)', async () => {
		// Create two dedicated apps so each sharing preset starts from fresh private tables.
		const createTable = async (name: string, label: string) => {
			const r = await maker.request('PUT', admin(`/tables/${name}`), {
				label,
				pluralLabel: `${label}s`,
				storage: 'native',
				fields: [
					{ name: 'name', label: 'Name', type: 'text', required: true },
					{ name: 'secret', label: 'Secret', type: 'text' },
				],
			});
			expect(r.status).toBe(201);
		};
		await createTable('src_out_only', 'Source A');
		await createTable('src_flow_only', 'Source B');
		await createTable('src_full_mode', 'Source C');
		await createTable('consumer_note', 'Consumer Note');

		const ownerApp = await maker.request('PUT', admin('/apps/flow-owner'), {
			name: 'Flow Owner',
			assets: ['recordType:src_out_only', 'recordType:src_flow_only', 'recordType:src_full_mode'],
			navigation: [{ kind: 'view', view: 'src_out_only_list', label: 'Source As' }],
		});
		expect(ownerApp.status).toBe(201);
		const consumerApp = await maker.request('PUT', admin('/apps/flow-consumer'), {
			name: 'Flow Consumer',
			assets: ['recordType:consumer_note'],
			navigation: [{ kind: 'view', view: 'consumer_note_list', label: 'Notes' }],
		});
		expect(consumerApp.status).toBe(201);

		// Create 3 app-owned data flows via app-scoped endpoint.
		for (const [flowName, src, out] of [
			['flow_output_only', 'src_out_only', 'out_only_tbl'],
			['flow_and_output', 'src_flow_only', 'flow_out_tbl'],
			['flow_full_bundle', 'src_full_mode', 'full_out_tbl'],
		] as const) {
			const res = await maker.request('PUT', admin(`/apps/flow-owner/pipelines/${flowName}`), {
				label: flowName,
				output: out,
				sources: [
					{
						table: src,
						columns: [
							{ from: 'name', to: 'name' },
							{ from: 'secret', to: 'secret' },
						],
					},
				],
				steps: [{ step: 'mask', columns: [{ column: 'secret', strategy: 'partial' }] }],
			});
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ pipeline: flowName, output: out, app: 'flow-owner' });
		}
		await env.runJobs();

		// App-scoped list shows all 3 flows, all private initially, and app.assets includes them.
		const appFlows = (await maker.request('GET', admin('/apps/flow-owner/pipelines'))).body.items;
		expect(appFlows.map((f: any) => f.name).sort()).toEqual([
			'flow_and_output',
			'flow_full_bundle',
			'flow_output_only',
		]);
		for (const f of appFlows) {
			expect(f.shareStatus).toBe('private');
			expect(f.shared).toBe(false);
		}
		// Publish owner app — stamps scope = app.id on local flows & tables, exports pipelines/*.yaml, names flow in explain.
		const pubOwner = await maker.request('POST', admin('/apps/flow-owner/publish'));
		expect(pubOwner.status).toBe(201);
		const pkg = await maker.request('GET', admin('/apps/flow-owner/package'));
		expect(pkg.status).toBe(200);
		expect(pkg.body.files['pipelines/flow-and-output.yaml']).toContain('output: flow_out_tbl');
		const explain = await maker.request('GET', admin('/apps/flow-owner/explain'));
		expect(explain.status).toBe(200);
		const outExplain = explain.body.data.find((d: any) => d.recordType === 'flow_out_tbl');
		expect(outExplain?.source).toContain('Built by data flow');

		// Reject invalid sharing mode.
		const badMode = await maker.request('POST', admin('/assets/pipeline:flow_output_only/share'), { mode: 'custom' });
		expect(badMode.status).toBe(422);

		// Mode 1: 'output' — shares only the output data type & table; flow and source stay private.
		const shareOut = await maker.request('POST', admin('/assets/pipeline:flow_output_only/share'), { mode: 'output' });
		expect(shareOut.status).toBe(201);
		expect(shareOut.body.mode).toBe('output');
		expect(shareOut.body.shared.map((s: any) => s.asset)).toEqual(
			expect.arrayContaining(['table:out_only_tbl', 'recordType:out_only_tbl']),
		);
		expect(shareOut.body.shared.some((s: any) => s.asset === 'pipeline:flow_output_only')).toBe(false);
		expect(shareOut.body.shared.some((s: any) => s.asset === 'table:src_out_only')).toBe(false);
		const afterOut = (await maker.request('GET', admin('/apps/flow-owner/pipelines'))).body.items.find(
			(f: any) => f.name === 'flow_output_only',
		);
		expect(afterOut.shareStatus).toBe('output');

		// Mode 2: 'flow' — shares the data flow and output, keeping raw source table private to flow-owner.
		const shareFlow = await maker.request('POST', admin('/assets/pipeline:flow_and_output/share'), { mode: 'flow' });
		expect(shareFlow.status).toBe(201);
		expect(shareFlow.body.mode).toBe('flow');
		expect(shareFlow.body.shared.map((s: any) => s.asset)).toEqual(
			expect.arrayContaining(['pipeline:flow_and_output', 'table:flow_out_tbl', 'recordType:flow_out_tbl']),
		);
		expect(shareFlow.body.shared.some((s: any) => s.asset === 'table:src_flow_only')).toBe(false);
		const afterFlow = (await maker.request('GET', admin('/apps/flow-owner/pipelines'))).body.items.find(
			(f: any) => f.name === 'flow_and_output',
		);
		expect(afterFlow.shareStatus).toBe('flow');

		// Consumer app uses the shared 'flow'-mode pipeline and publishes WITHOUT hitting not_shared on private source table.
		const useFlow = await maker.request('POST', admin('/apps/flow-consumer/uses'), {
			asset: 'pipeline:flow_and_output',
		});
		expect(useFlow.status).toBe(200);
		expect(useFlow.body.createdViews.length).toBeGreaterThan(0);
		const pubConsumer = await maker.request('POST', admin('/apps/flow-consumer/publish'));
		expect(pubConsumer.status).toBe(201);
		const consumerFlows = (await maker.request('GET', admin('/apps/flow-consumer/pipelines'))).body.items;
		expect(consumerFlows.some((f: any) => f.name === 'flow_and_output')).toBe(true);

		// Promote 'flow' → 'full': now shares the remaining private source table & its record type.
		const promote = await maker.request('POST', admin('/assets/pipeline:flow_and_output/share'), { mode: 'full' });
		expect(promote.status).toBe(201);
		expect(promote.body.shared.map((s: any) => s.asset)).toEqual(
			expect.arrayContaining(['table:src_flow_only', 'recordType:src_flow_only']),
		);
		const afterPromote = (await maker.request('GET', admin('/apps/flow-owner/pipelines'))).body.items.find(
			(f: any) => f.name === 'flow_and_output',
		);
		expect(afterPromote.shareStatus).toBe('full');

		// Mode 3: 'full' from scratch — shares sources, flow, and output in one call.
		const shareFull = await maker.request('POST', admin('/assets/pipeline:flow_full_bundle/share'), { mode: 'full' });
		expect(shareFull.status).toBe(201);
		expect(shareFull.body.shared.map((s: any) => s.asset)).toEqual(
			expect.arrayContaining([
				'table:src_full_mode',
				'recordType:src_full_mode',
				'table:full_out_tbl',
				'recordType:full_out_tbl',
				'pipeline:flow_full_bundle',
			]),
		);

		// Forking a shared data flow gives it a fresh output table name.
		const forked = await maker.request('POST', admin('/assets/pipeline:flow_full_bundle/fork'), {
			name: 'flow_full_copy',
		});
		expect(forked.status).toBe(201);
		expect(forked.body.asset).toBe('pipeline:flow_full_copy');
		const forkedDef = (await maker.request('GET', admin('/pipelines/flow_full_copy'))).body.definition;
		expect(forkedDef.output).toBe('flow_full_copy');

		// Deleting an unshared data flow detaches it from its app; deleting a shared one is refused.
		const delShared = await maker.request('DELETE', admin('/apps/flow-owner/pipelines/flow_full_bundle'));
		expect(delShared.status).toBe(422);
		const tempFlow = await maker.request('PUT', admin('/apps/flow-owner/pipelines/temp_flow'), {
			label: 'Temp Flow',
			output: 'temp_flow_out',
			sources: [{ table: 'src_full_mode', columns: [{ from: 'name', to: 'name' }] }],
		});
		expect(tempFlow.status).toBe(200);
		const delTemp = await maker.request('DELETE', admin('/apps/flow-owner/pipelines/temp_flow'));
		expect(delTemp.status).toBe(200);
		const ownerAfterDel = (await maker.request('GET', admin('/apps/flow-owner'))).body.definition;
		expect(ownerAfterDel.assets).not.toContain('pipeline:temp_flow');
	});
});
