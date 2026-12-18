// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Outbound events (§13.4): an app's webhooks get record changes, publishes and finished runs, signed the Standard
 * Webhooks way, shaped by the data rules for the data API, retried, logged, and turned off after three days of
 * failures.
 */
import { signWebhook } from '@sharablework/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
let answer = 200;
const sent: { url: string; headers: Headers; body: string }[] = [];
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			egress: {
				fetch: (async (url: string, init?: RequestInit) => {
					sent.push({ url, headers: new Headers(init?.headers), body: String(init?.body ?? '') });
					return new Response('ok', { status: answer });
				}) as typeof fetch,
			},
		},
	});
	ana = await signUp(env, 'hooks@example.com', 'Hal Hooks');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(ana.userId, ws));
	await ok(ana.request('POST', admin('/apps/crm/publish'), {}));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('webhooks', () => {
	let hook: { id: string; secret: string };

	it('takes https addresses by name only', async () => {
		for (const url of ['http://hooks.example.test/in', 'https://10.0.0.1/in', 'not a url']) {
			const r = await ana.request('POST', admin('/apps/crm/webhooks'), { url, events: ['record.created'] });
			expect(r.status).toBe(422);
		}
		expect(
			(await ana.request('POST', admin('/apps/crm/webhooks'), { url: 'https://hooks.example.test/in', events: [] }))
				.status,
		).toBe(422);
	});

	it('sends a signed event when a record is added, as its maker sees it on the API', async () => {
		hook = await ok(
			ana.request('POST', admin('/apps/crm/webhooks'), {
				url: 'https://hooks.example.test/in',
				events: ['record.created', 'record.updated', 'version.published'],
			}),
		);
		expect(hook.secret).toMatch(/^whsec_/);
		const companies = await ok(ana.request('GET', data('/company?limit=1')));
		const made = await ok(
			ana.request('POST', data('/deal'), { title: 'Webhook deal', company: companies.items[0].id, amount: 5 }),
		);
		await env.runJobs();
		const msg = sent.find((m) => JSON.parse(m.body).data?.id === made.id);
		expect(msg).toBeDefined();
		const body = JSON.parse(msg?.body ?? '{}');
		expect(body).toMatchObject({ type: 'record.created', data: { app: 'crm', recordType: 'deal' } });
		expect(body.data.record.title).toBe('Webhook deal');
		const id = msg?.headers.get('webhook-id') ?? '';
		const ts = Number(msg?.headers.get('webhook-timestamp'));
		expect(msg?.headers.get('webhook-signature')).toBe(signWebhook(hook.secret, id, ts, msg?.body ?? ''));
		// The webhook's secret is kept encrypted.
		const stored = await env.server.core.db
			.systemRead('test')
			.run((tx) => tx.selectFrom('webhooks').select('secret').executeTakeFirstOrThrow());
		expect(stored.secret).not.toContain(hook.secret.slice(6));
	});

	it('applies the data rules for the data API', async () => {
		const rules = await ok(ana.request('GET', admin('/data-rules')));
		await ok(
			ana.request('PUT', admin('/data-rules'), {
				policies: [
					...rules.policies,
					{ rule: { data: { labels: ['pii'] }, where: 'api', who: 'everyone', effect: 'hide' } },
				],
				audience: rules.audience,
			}),
		);
		const hook2 = await ok(
			ana.request('POST', admin('/apps/crm/webhooks'), {
				url: 'https://people.example.test/in',
				events: ['record.created'],
				recordTypes: ['contact'],
			}),
		);
		sent.length = 0;
		// Added in the app, where email is shown; the webhook is on the data API, where it isn't.
		await ok(
			ana.request(
				'POST',
				data('/contact'),
				{ full_name: 'Pat Private', email: 'pat@example.com' },
				{ 'sharable-channel': 'ui' },
			),
		);
		await env.runJobs();
		const toPeople = sent.filter((m) => m.url.startsWith('https://people.example.test'));
		expect(toPeople).toHaveLength(1);
		const record = JSON.parse(toPeople[0]?.body ?? '{}').data.record;
		expect(record.full_name).toBe('Pat Private');
		expect(record).not.toHaveProperty('email');
		await ok(ana.request('DELETE', admin(`/apps/crm/webhooks/${hook2.id}`)));
	});

	it('sends version.published on publish', async () => {
		sent.length = 0;
		await ok(ana.request('POST', admin('/apps/crm/publish'), { note: 'Second' }));
		await env.runJobs();
		const pub = sent.map((m) => JSON.parse(m.body)).find((b) => b.type === 'version.published');
		expect(pub?.data).toMatchObject({ app: 'crm', version: 2, note: 'Second' });
	});

	it('retries failures, logs every attempt, and turns off a webhook failing for three days', async () => {
		answer = 500;
		sent.length = 0;
		const r = await ok(ana.request('POST', admin(`/apps/crm/webhooks/${hook.id}/test`), {}));
		expect(r).toMatchObject({ status: 'pending', attempts: 1, httpStatus: 500 });
		await env.runJobs();
		const log = await ok(ana.request('GET', admin(`/apps/crm/webhooks/${hook.id}/deliveries`)));
		expect(log.items[0]).toMatchObject({ type: 'webhook.test', status: 'failed', attempts: 10 });
		expect(sent).toHaveLength(10);
		// It has been failing for over three days: the next failure turns it off.
		await env.server.core.db.systemWrite('test').run((tx) =>
			tx
				.updateTable('webhooks')
				.set({ failing_since: new Date(Date.now() - 4 * 24 * 3600_000) })
				.where('id', '=', hook.id)
				.execute(),
		);
		await ok(ana.request('POST', admin(`/apps/crm/webhooks/${hook.id}/test`), {}));
		const list = (await ok(ana.request('GET', admin('/apps/crm/webhooks')))).items;
		expect(list[0]).toMatchObject({ status: 'disabled' });
		expect(list[0].disabledReason).toContain('three days');
		// Turned back on, it delivers again.
		answer = 200;
		await ok(ana.request('POST', admin(`/apps/crm/webhooks/${hook.id}/enable`), {}));
		expect(await ok(ana.request('POST', admin(`/apps/crm/webhooks/${hook.id}/test`), {}))).toMatchObject({
			status: 'delivered',
		});
	});
});
