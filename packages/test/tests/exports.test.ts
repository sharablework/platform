// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Exports (§13.4): a list or a summary as CSV or Parquet, made as a run, as the person, with the data rules for
 * exports, audited, and downloadable only by whoever made it.
 */
import { parquetReadObjects } from 'hyparquet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let bo: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

/** Start an export, run it, and return the finished run. */
async function exported(who: Client, body: Record<string, unknown>) {
	const started = await who.request('POST', data('/_exports'), body);
	expect(started.status).toBe(202);
	await env.runJobs();
	return ok(who.request('GET', data(`/_exports/${started.body.id}`)));
}

async function download(who: Client, id: string): Promise<Response> {
	return env.server.app.request(data(`/_exports/${id}/file`), { headers: { authorization: `Bearer ${who.token}` } });
}

beforeAll(async () => {
	env = await startTestEnv();
	ana = await signUp(env, 'exports@example.com', 'Eve Export');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
	await ok(
		ana.request('PUT', admin('/queries/deals_by_stage'), {
			recordType: 'deal',
			groupBy: [{ field: 'stage' }],
			measures: [{ name: 'deals', fn: 'count' }],
		}),
	);
	const app = (await ok(ana.request('GET', admin('/apps/crm')))).definition;
	await ok(ana.request('PUT', admin('/apps/crm'), { ...app, assets: [...app.assets, 'query:deals_by_stage'] }));
	const rules = await ok(ana.request('GET', admin('/data-rules')));
	await ok(
		ana.request('PUT', admin('/data-rules'), {
			policies: [
				...rules.policies,
				{ rule: { data: { labels: ['pii'] }, where: 'export', who: 'everyone', effect: 'maskFull' } },
			],
			audience: rules.audience,
		}),
	);
	await ok(ana.request('POST', admin('/apps/crm/publish'), {}));
	bo = await signUp(env, 'bo@example.com', 'Bo Member');
	await ok(ana.request('POST', admin('/members'), { email: 'bo@example.com', role: 'member' }));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('exports', () => {
	it('exports a filtered list as CSV, with the labels people see', async () => {
		const filter = { field: 'stage', op: 'eq', value: 'Lead' };
		const expected = (
			await ok(ana.request('GET', data(`/deal?count=true&filter=${encodeURIComponent(JSON.stringify(filter))}`)))
		).total;
		const run = await exported(ana, { recordType: 'deal', format: 'csv', filter });
		expect(run).toMatchObject({ status: 'completed', format: 'csv', rows: expected });
		expect(run.filename).toMatch(/^Deals \d{4}-\d{2}-\d{2}\.csv$/);
		const res = await download(ana, run.id);
		expect(res.headers.get('content-type')).toContain('text/csv');
		const csv = (await res.text()).replace(/^﻿/, '');
		const [header, ...lines] = csv.trim().split(/\r?\n/);
		expect(header).toContain('Title');
		expect(header).toContain('Stage');
		expect(lines).toHaveLength(expected);
	});

	it('exports Parquet, with the data rules for exports applied', async () => {
		const run = await exported(ana, { recordType: 'contact', format: 'parquet' });
		expect(run.status).toBe('completed');
		const res = await download(ana, run.id);
		const buf = await res.arrayBuffer();
		const rows = (await parquetReadObjects({ file: buf })) as Record<string, unknown>[];
		expect(rows.length).toBe(run.rows);
		const withEmail = rows.find((r) => r.email);
		expect(String(withEmail?.email)).not.toContain('@');
		// Links arrive as the linked record's title.
		expect(typeof rows.find((r) => r.company)?.company).toBe('string');
	});

	it('exports a summary', async () => {
		const run = await exported(ana, { query: 'deals_by_stage', format: 'csv' });
		expect(run.status).toBe('completed');
		const csv = (await (await download(ana, run.id)).text()).replace(/^﻿/, '');
		expect(csv.split(/\r?\n/)[0]).toBe('Stage,Count');
	});

	it('records each export in the audit log', async () => {
		const log = await env.server.core.db
			.systemRead('test')
			.run((tx) =>
				tx.selectFrom('audit_log').select(['target_id', 'detail']).where('action', '=', 'export.create').execute(),
			);
		expect(log.map((l) => l.target_id).sort()).toEqual(['contact', 'deal', 'deals_by_stage']);
	});

	it('lets only whoever made an export download it', async () => {
		const run = await exported(ana, { recordType: 'deal', format: 'csv' });
		expect((await download(bo, run.id)).status).toBe(404);
		expect((await bo.request('GET', data(`/_exports/${run.id}`))).status).toBe(404);
		const own = await exported(bo, { recordType: 'deal', format: 'csv' });
		expect((await download(bo, own.id)).status).toBe(200);
	});

	it('refuses what the person cannot see', async () => {
		expect((await ana.request('POST', data('/_exports'), { recordType: 'nope', format: 'csv' })).status).toBe(404);
		expect((await ana.request('POST', data('/_exports'), { format: 'csv' })).status).toBe(422);
	});
});
