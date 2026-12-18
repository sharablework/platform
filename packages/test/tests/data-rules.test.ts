// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Data rules (§12.3): admins edit them as sentences (or as custom conditions), they apply live to every app and
 * channel, and they never block a publish.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let member: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	member = await signUp(env, 'mo@example.com', 'Mo Member');
	await ok(maker.request('POST', admin('/members'), { email: 'mo@example.com', role: 'builder' }));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
});

afterAll(async () => {
	await env?.stop();
});

describe('data rules', () => {
	it('shows the default rules as sentences', async () => {
		const r = await ok(maker.request('GET', admin('/data-rules')));
		expect(r.isDefault).toBe(true);
		expect(r.policies.map((p: any) => p.words)).toEqual([
			'Restricted data is left out for Claude and other AI.',
			'Personal data is partly hidden anywhere for guests and people outside the workspace.',
			'Restricted data is replaced by a code for code that calls other services.',
			'Financial data is recorded each time it is read anywhere.',
		]);
		expect(r.audience.map((a: any) => a.words)).toEqual([
			'Apps that show restricted data reach specific people at most.',
			'Apps that show personal, health or card data reach signed-in people at most.',
			'Apps that show confidential or restricted data reach the workspace at most.',
		]);
		// Members may read them; only admins change them.
		expect((await member.request('GET', admin('/data-rules'))).status).toBe(200);
		expect((await member.request('PUT', admin('/data-rules'), { policies: [], audience: [] })).status).toBe(403);
	});

	it('applies a new rule at once, on the channel it names', async () => {
		const before = await ok(maker.request('GET', admin('/data-rules')));
		expect((await ok(maker.request('GET', data('/contact')))).items[0]).toHaveProperty('email');
		const saved = await ok(
			maker.request('PUT', admin('/data-rules'), {
				policies: [
					...before.policies,
					{ rule: { data: { labels: ['pii'] }, where: 'api', who: 'everyone', effect: 'hide' } },
				],
				audience: before.audience,
			}),
		);
		expect(saved.isDefault).toBe(false);
		expect(saved.policies.at(-1)).toMatchObject({
			words: 'Personal data is left out in the data API.',
			when: "'pii' in field.classification.labels && channel == 'api'",
			effect: 'exclude',
		});
		// The data API leaves it out; the app itself still shows it.
		expect((await ok(maker.request('GET', data('/contact')))).items[0]).not.toHaveProperty('email');
		const inApp = await ok(maker.request('GET', data('/contact'), undefined, { 'sharable-channel': 'ui' }));
		expect(inApp.items[0]).toHaveProperty('email');
		const log = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('audit_log').select('action').where('action', '=', 'data-rules.update').execute());
		expect(log).toHaveLength(1);
	});

	it('refuses custom conditions that are not valid, and keeps valid ones as custom', async () => {
		const bad = await maker.request('PUT', admin('/data-rules'), {
			policies: [{ id: 'x', when: "field.classification.levle == 'restricted'", effect: 'exclude' }],
			audience: [],
		});
		expect(bad.status).toBe(422);
		expect(bad.body.errors[0].path).toBe('policies.0.when');
		const good = await ok(
			maker.request('PUT', admin('/data-rules'), {
				policies: [
					{
						id: 'no-secrets-in-exports',
						when: "'credential' in field.classification.labels && channel == 'export'",
						effect: 'exclude',
					},
				],
				audience: [],
			}),
		);
		expect(good.policies[0]).toMatchObject({ id: 'no-secrets-in-exports', custom: true });
	});

	it('narrows apps at once when a sharing limit changes, without unpublishing', async () => {
		await ok(
			maker.request('PUT', admin('/data-rules'), {
				policies: [],
				audience: [{ rule: { data: { labels: ['pii'] }, max: 'members' } }],
			}),
		);
		const report = await ok(maker.request('GET', admin('/apps/crm/explain')));
		expect(report.audiences.find((a: any) => a.surface === 'ui')).toMatchObject({
			effective: 'specific people',
			reasons: [expect.stringContaining('Email on Contacts is Personal')],
		});
		// The member, not named, can no longer open it; the owner still can.
		expect((await member.request('GET', data('/deal'))).status).toBe(404);
		expect((await maker.request('GET', data('/deal'))).status).toBe(200);
	});

	it('reads rules stored before sentences existed as the defaults they are, and resets', async () => {
		await env.server.core.db.systemWrite('test').run((tx) =>
			tx
				.updateTable('workspaces')
				.set({
					settings: JSON.stringify({
						policies: {
							policies: [
								{
									id: 'restricted-not-to-ai',
									when: "field.classification.level == 'restricted' && channel in ['mcp', 'ai']",
									effect: 'exclude',
								},
							],
							audience: [{ when: "reads.exists(f, f.classification.level == 'restricted')", max: 'members' }],
						},
					}) as never,
				})
				.execute(),
		);
		const r = await ok(maker.request('GET', admin('/data-rules')));
		expect(r.policies[0]).toMatchObject({
			custom: false,
			words: 'Restricted data is left out for Claude and other AI.',
		});
		expect(r.audience[0]).toMatchObject({ custom: false });
		const reset = await ok(maker.request('POST', admin('/data-rules/reset')));
		expect(reset.isDefault).toBe(true);
		expect((await member.request('GET', data('/deal'))).status).toBe(200);
	});
});

describe('data map and activity', () => {
	it('shows where each sensitive column is shown, and to whom', async () => {
		const map = await ok(maker.request('GET', admin('/data-map')));
		const email = map.columns.find((c: any) => c.table === 'contact' && c.column === 'email');
		expect(email).toMatchObject({ sensitivity: 'Personal', suggested: true, tableLabel: 'Contacts' });
		expect(email.shownIn).toContainEqual({
			app: 'crm',
			appName: 'CRM',
			where: 'The app',
			reaches: 'everyone in the workspace',
		});
		// Columns that aren't sensitive appear only when asked for.
		expect(map.columns.some((c: any) => c.column === 'stage')).toBe(false);
		const all = await ok(maker.request('GET', admin('/data-map?all=true')));
		expect(all.columns.some((c: any) => c.column === 'stage')).toBe(true);
		expect((await member.request('GET', admin('/data-map'))).status).toBe(403);
	});

	it('lists what happened, newest first, by name', async () => {
		const r = await ok(maker.request('GET', admin('/activity')));
		expect(r.items[0].action).toBe('data-rules.update');
		expect(r.items.find((a: any) => a.action === 'app.publish')).toMatchObject({ who: 'Olu Owner' });
		const older = await ok(
			maker.request('GET', admin(`/activity?limit=1&before=${encodeURIComponent(r.items[0].at)}`)),
		);
		expect(older.items).toHaveLength(1);
		expect((await member.request('GET', admin('/activity'))).status).toBe(403);
	});
});
