/**
 * Direct unit tests for `@sharablework/extension-sdk` (ADR 0004 — Phase 3):
 * covers core helpers, the in-memory `TestHost`, `proxiedFetch`, and the sandboxed `vitest` mini-runner.
 */
import { describe, expect, it } from 'vitest';
import {
	dataClientFrom,
	dataClientKey,
	dataTypeName,
	defineFunction,
	type RecordClient,
	respond,
	ValidationError,
} from './index.ts';
import { proxiedFetch } from './runtime.ts';
import { createTestHost } from './testing.ts';
import {
	beforeEach as miniBeforeEach,
	describe as miniDescribe,
	expect as miniExpect,
	it as miniIt,
	runRegisteredTests,
} from './vitest.ts';

describe('extension-sdk core helpers', () => {
	it('converts between camelCase client keys and snake_case data type names', () => {
		expect(dataTypeName('supportCase')).toBe('support_case');
		expect(dataTypeName('deal')).toBe('deal');
		expect(dataClientKey('support_case')).toBe('supportCase');
		expect(dataClientKey('at_risk_deal')).toBe('atRiskDeal');
	});

	it('caches RecordClients lazily through dataClientFrom and ignores Promise `then`', () => {
		const seen: string[] = [];
		const client = dataClientFrom<{ supportCase: { title: string } }>((name) => {
			seen.push(name);
			return {
				list: async () => [],
				get: async (id) => ({ id, version: 1, created_at: '', updated_at: '' }),
				create: async (v) => ({ id: 'r1', version: 1, created_at: '', updated_at: '', ...v }),
				update: async (id, v) => ({ id, version: 2, created_at: '', updated_at: '', ...v }),
				delete: async () => undefined,
			} as RecordClient;
		});

		expect((client as unknown as { then?: unknown }).then).toBeUndefined();
		const first = client.supportCase;
		const second = client.supportCase;
		expect(first).toBe(second);
		expect(seen).toEqual(['support_case']);
	});

	it('validates defineFunction, builds respond() envelopes, and sets ValidationError metadata', () => {
		expect(() => defineFunction({} as never)).toThrow(/run function/);
		const fn = defineFunction({ run: () => 'ok' });
		expect(fn.run({} as never)).toBe('ok');

		expect(respond({ ok: true }, { status: 201, headers: { 'cache-control': 'no-store' } })).toEqual({
			__sharableResponse: true,
			body: { ok: true },
			status: 201,
			headers: { 'cache-control': 'no-store' },
		});

		const err = new ValidationError('Amount must be positive.', 'amount');
		expect(err.name).toBe('ValidationError');
		expect(err.field).toBe('amount');
		expect(err.message).toBe('Amount must be positive.');
	});
});

describe('extension-sdk createTestHost', () => {
	it('runs functions against in-memory records with CRUD, filtering, sorting, and logs', async () => {
		const host = createTestHost({
			data: {
				deal: [
					{ id: 'd1', title: 'Alpha', stage: 'Open', amount: 500 },
					{ id: 'd2', title: 'Beta', stage: 'Won', amount: 1500 },
					{ id: 'd3', title: 'Gamma', stage: 'Open', amount: 1200 },
				],
			},
			secrets: { SLACK_KEY: 'sk_test' },
		});

		const fn = defineFunction<{ deal: { title: string; stage: string; amount: number } }>({
			async run({ data, log, secrets }) {
				const open = await data.deal.list({
					filter: {
						and: [
							{ field: 'stage', op: 'eq', value: 'Open' },
							{ field: 'amount', op: 'gte', value: 1000 },
						],
					},
					sort: [{ field: 'amount', direction: 'desc' }],
				});
				const created = await data.deal.create({ title: 'Delta', stage: 'Open', amount: 800 });
				await data.deal.update('d1', { stage: 'Won' });
				await data.deal.delete('d2');
				log.info('processed', { count: open.length, hasSecret: Boolean(secrets.SLACK_KEY) });
				return { matched: open.map((d) => d.id), createdId: created.id };
			},
		});

		const out = (await host.run(fn)) as { matched: string[]; createdId: string };
		expect(out.matched).toEqual(['d3']);
		expect(out.createdId).toBeTruthy();
		expect(host.records('deal').map((r) => r.id)).toContain('d1');
		expect(host.records('deal').map((r) => r.id)).not.toContain('d2');
		expect(host.records('deal').find((r) => r.id === 'd1')?.stage).toBe('Won');
		expect(host.logs).toHaveLength(1);
		expect(host.logs[0]).toMatchObject({ level: 'info', message: 'processed' });
	});
});

describe('extension-sdk proxiedFetch', () => {
	it('sends requests through /api/fn/v1/fetch with bearer auth and maps responses & refusals', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fakeSend: typeof fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(url), init });
			const parsed = JSON.parse(String(init?.body ?? '{}')) as { url: string };
			if (parsed.url.includes('blocked.example')) {
				return new Response(JSON.stringify({ detail: 'Host not declared in capabilities.network.' }), { status: 403 });
			}
			return new Response(JSON.stringify({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'pong' }), {
				status: 200,
			});
		}) as typeof fetch;

		const pf = proxiedFetch({ url: 'https://api.sharable.work/', token: 'tok_secret' }, fakeSend);
		const okRes = await pf('https://hooks.example.com/ping', {
			method: 'POST',
			headers: { 'x-test': '1' },
			body: 'hello',
		});
		expect(okRes.status).toBe(200);
		expect(await okRes.text()).toBe('pong');
		expect(calls[0]?.url).toBe('https://api.sharable.work/api/fn/v1/fetch');
		expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer tok_secret');

		await expect(pf('https://blocked.example/secret')).rejects.toThrow(/capabilities\.network/);
	});
});

describe('extension-sdk sandboxed vitest mini-runner', () => {
	it('executes nested suites, beforeEach hooks, passing/failing assertions, and resets registry', async () => {
		let counter = 0;
		miniDescribe('mini suite', () => {
			miniBeforeEach(() => {
				counter += 1;
			});
			miniIt('passes basic assertions', () => {
				miniExpect(counter).toBe(1);
				miniExpect({ a: [1, 2] }).toEqual({ a: [1, 2] });
				miniExpect('sharable').toContain('able');
			});
			miniIt('captures failing assertion errors cleanly', () => {
				miniExpect(counter).toBe(999);
			});
		});

		const results = await runRegisteredTests();
		expect(results).toHaveLength(2);
		expect(results[0]).toMatchObject({ name: 'mini suite › passes basic assertions', ok: true });
		expect(results[1]).toMatchObject({ name: 'mini suite › captures failing assertion errors cleanly', ok: false });
		expect(results[1]?.error).toBeTruthy();

		// Registry must be cleared after runRegisteredTests().
		expect(await runRegisteredTests()).toEqual([]);
	});
});
