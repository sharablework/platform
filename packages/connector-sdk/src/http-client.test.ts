/**
 * Round-trip test for `httpConnector()` and `connectRemoteConnector()` against `connectorRoutes()`.
 */
import { describe, expect, it } from 'vitest';
import { connectRemoteConnector } from './http-client.ts';
import { connectorRoutes, defineConnector } from './index.ts';
import { ConnectorError } from './types.ts';

describe('remote HTTP connector client (§4.2)', () => {
	const sample = defineConnector({
		manifest: {
			name: 'acme',
			label: 'Acme',
			contractVersion: '1',
			auth: { kind: 'apiKey' },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				create: true,
				update: false,
				delete: false,
				changes: 'none',
				webhooks: false,
				actions: false,
			},
		},
		async catalog() {
			return {
				objects: [
					{
						name: 'ticket',
						label: 'Ticket',
						capabilities: { create: true, update: false, delete: false, query: true, aggregate: false },
						fields: [
							{
								name: 'id',
								label: 'ID',
								type: 'text',
								required: true,
								createable: false,
								updateable: false,
								capabilities: { filter: ['eq'], sort: true, search: false, aggregate: false },
								source: { connector: 'acme', nativeName: 'id', nativeType: 'text' },
							},
						],
					},
				],
			};
		},
		records: {
			async query(ctx, req) {
				if (ctx.credential.apiKey !== 'secret-key') throw new ConnectorError('credentials_expired', 'Bad key.');
				return {
					items: [{ id: 't1', values: { id: 't1', obj: req.object } }],
					pagination: { hasMore: false, pageSize: req.pageSize },
				};
			},
			async get(_ctx, req) {
				return req.ids.map((id) => ({ id, values: { id } }));
			},
			async create(_ctx, req) {
				return req.records.map((r) => ({ ref: r.clientId, ok: true, id: `new_${r.clientId}` }));
			},
		},
	});

	const routes = connectorRoutes(sample, {
		authorize: async (req) => req.headers.get('authorization') === 'Bearer platform-jwt',
	});

	const inMemoryFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
		Promise.resolve(routes.request(String(input), init))) as typeof fetch;

	it('discovers the manifest via /v1/hello and proxies catalog, query, get, create, and errors', async () => {
		const remote = await connectRemoteConnector({
			url: 'http://acme.internal',
			token: 'platform-jwt',
			fetch: inMemoryFetch,
		});
		expect(remote.manifest.name).toBe('acme');

		const ctx = { credential: { apiKey: 'secret-key' }, fetch: inMemoryFetch };
		const cat = await remote.catalog(ctx, {});
		expect(cat.objects[0]?.name).toBe('ticket');

		const page = await remote.records.query?.(ctx, { object: 'ticket', fields: ['id'], pageSize: 10 });
		expect(page?.items).toEqual([{ id: 't1', values: { id: 't1', obj: 'ticket' } }]);

		const got = await remote.records.get?.(ctx, { object: 'ticket', ids: ['t1'], fields: ['id'] });
		expect(got).toEqual([{ id: 't1', values: { id: 't1' } }]);

		const created = await remote.records.create?.(ctx, {
			object: 'ticket',
			records: [{ clientId: 'c1', values: { id: '1' } }],
		});
		expect(created).toEqual([{ ref: 'c1', ok: true, id: 'new_c1' }]);

		await expect(
			remote.records.query?.(
				{ credential: { apiKey: 'wrong' }, fetch: inMemoryFetch },
				{
					object: 'ticket',
					fields: ['id'],
					pageSize: 10,
				},
			),
		).rejects.toMatchObject({ name: 'ConnectorError', problem: 'credentials_expired' });
	});
});
