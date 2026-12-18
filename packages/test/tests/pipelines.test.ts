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
});
