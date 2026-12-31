import { describe, expect, it } from 'vitest';
import { createAuthClient } from './auth.ts';
import { createClient } from './client.ts';
import { SharableError, type SharableRealtimeEvent, type TokenStorage } from './types.ts';

function memoryStorage(): TokenStorage {
	const m = new Map<string, string>();
	return {
		getItem: (k) => m.get(k) ?? null,
		setItem: (k, v) => {
			m.set(k, v);
		},
		removeItem: (k) => {
			m.delete(k);
		},
	};
}

describe('@sharablework/client OAuth 2.1 PKCE auth helper', () => {
	it('builds S256 PKCE login URL, handles callback, refreshes tokens, and calls /api/me', async () => {
		const calls: { url: string; method?: string; body?: string; auth?: string }[] = [];
		const storage = memoryStorage();
		const pkceStorage = memoryStorage();

		const auth = createAuthClient({
			baseUrl: 'https://api.sharable.work',
			clientId: 'spa_demo123',
			redirectUri: 'https://crm.lovable.app/auth/callback',
			resource: 'https://api.sharable.work/api/w/acme/apps/crm/v1',
			storage,
			pkceStorage,
			fetch: async (input, init) => {
				const url = String(input);
				const headers = new Headers(init?.headers);
				calls.push({
					url,
					method: init?.method,
					body: typeof init?.body === 'string' ? init.body : undefined,
					auth: headers.get('authorization') ?? undefined,
				});
				if (url.endsWith('/api/auth/oauth2/token')) {
					const params = new URLSearchParams(String(init?.body ?? ''));
					if (params.get('grant_type') === 'authorization_code') {
						expect(params.get('code')).toBe('auth-code-1');
						expect(params.get('client_id')).toBe('spa_demo123');
						expect(params.get('code_verifier')).toBeTruthy();
						expect(params.get('resource')).toBe('https://api.sharable.work/api/w/acme/apps/crm/v1');
						return Response.json({
							access_token: 'jwt-access-1',
							refresh_token: 'rt-1',
							expires_in: 3600,
						});
					}
					if (params.get('grant_type') === 'refresh_token') {
						expect(params.get('refresh_token')).toBe('rt-1');
						return Response.json({
							access_token: 'jwt-access-2',
							refresh_token: 'rt-2',
							expires_in: 3600,
						});
					}
				}
				if (url.endsWith('/api/me')) {
					return Response.json({
						user: { id: 'usr_1', name: 'Ada', email: 'ada@acme.com' },
						workspaces: [{ id: 'ws_1', slug: 'acme', name: 'Acme', role: 'member' }],
					});
				}
				return new Response('not found', { status: 404 });
			},
		});

		const loginUrl = await auth.login({ redirect: false });
		const parsed = new URL(loginUrl);
		expect(parsed.origin + parsed.pathname).toBe('https://api.sharable.work/api/auth/oauth2/authorize');
		expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
		expect(parsed.searchParams.get('code_challenge')).toBeTruthy();
		expect(parsed.searchParams.get('resource')).toBe('https://api.sharable.work/api/w/acme/apps/crm/v1');
		const state = parsed.searchParams.get('state')!;

		const tokens = await auth.handleCallback(
			`https://crm.lovable.app/auth/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
		);
		expect(tokens.accessToken).toBe('jwt-access-1');
		expect(auth.isAuthenticated()).toBe(true);
		expect(await auth.getAccessToken()).toBe('jwt-access-1');

		const me = await auth.me();
		expect(me.user.email).toBe('ada@acme.com');
		expect(calls.at(-1)?.auth).toBe('Bearer jwt-access-1');

		const refreshed = await auth.refresh();
		expect(refreshed.accessToken).toBe('jwt-access-2');
		expect(await auth.getAccessToken()).toBe('jwt-access-2');

		auth.logout();
		expect(auth.isAuthenticated()).toBe(false);
	});
});

describe('@sharablework/client Data API operations', () => {
	it('covers records CRUD with ETag If-Match, queries, actions, approvals, files, comments, fn, recordUrl, and SSE fetch streaming', async () => {
		const seen: { method: string; url: string; headers: Headers; body?: string }[] = [];

		const client = createClient({
			baseUrl: 'https://api.sharable.work',
			webUrl: 'https://app.sharable.work',
			workspace: 'acme',
			app: 'sales-crm',
			token: 'jwt-live',
			contract: 2,
			fetch: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? 'GET';
				const headers = new Headers(init?.headers);
				seen.push({
					method,
					url,
					headers,
					body: typeof init?.body === 'string' ? init.body : undefined,
				});

				if (url.endsWith('/v1/deal/rec_1') && method === 'GET') {
					return new Response(JSON.stringify({ id: 'rec_1', version: 3, title: 'Acme Renewal' }), {
						status: 200,
						headers: { 'content-type': 'application/json', etag: '"3"' },
					});
				}
				if (url.endsWith('/v1/deal/rec_1') && method === 'PATCH') {
					expect(headers.get('if-match')).toBe('"3"');
					expect(headers.get('sharable-contract')).toBe('2');
					return Response.json({ id: 'rec_1', version: 4, title: 'Acme Renewal', stage: 'won' });
				}
				if (url.includes('/v1/deal?') && method === 'GET') {
					return Response.json({ items: [{ id: 'rec_1', version: 4 }], nextCursor: null });
				}
				if (url.endsWith('/v1/deal') && method === 'POST') {
					return Response.json({ id: 'rec_2', version: 1, title: 'New Deal' }, { status: 201 });
				}
				if (url.endsWith('/v1/deal/rec_2') && method === 'DELETE') {
					return new Response(null, { status: 204 });
				}
				if (url.endsWith('/v1/deal/rec_2/restore') && method === 'POST') {
					return Response.json({ id: 'rec_2', version: 2, title: 'New Deal' });
				}
				if (url.includes('/v1/_queries/pipeline_by_stage')) {
					return Response.json({ rows: [{ stage: 'won', total: 50000 }] });
				}
				if (url.endsWith('/v1/_actions/send_quote')) {
					return Response.json({ status: 'succeeded', output: { sent: true }, run: 'run_1' });
				}
				if (url.includes('/v1/_approvals')) {
					if (method === 'GET')
						return Response.json({ items: [{ id: 'apr_1', status: 'pending', toState: 'approved' }] });
					return Response.json({ id: 'apr_1', status: 'approved', toState: 'approved' });
				}
				if (url.endsWith('/v1/deal/rec_1/_approvals')) {
					return Response.json({ id: 'apr_2', status: 'pending', toState: 'closed_won' }, { status: 201 });
				}
				if (url.endsWith('/v1/deal/rec_1/_comments') && method === 'POST') {
					return Response.json(
						{ id: 'cmt_1', body: 'Looks good!', createdAt: new Date().toISOString() },
						{ status: 201 },
					);
				}
				if (url.includes('/v1/_files') && method === 'POST') {
					return Response.json({ id: 'fil_1', name: 'quote.pdf', mime: 'application/pdf', size: 4 }, { status: 201 });
				}
				if (url.includes('/v1/fn/sync_erp')) {
					return Response.json({ synced: 12 });
				}
				if (url.endsWith('/v1/_events')) {
					expect(headers.get('authorization')).toBe('Bearer jwt-live');
					expect(headers.get('accept')).toBe('text/event-stream');
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							const enc = new TextEncoder();
							controller.enqueue(enc.encode('event: ready\ndata: {"app":"sales-crm"}\n\n'));
							controller.enqueue(enc.encode('event: record.changed\ndata: {"recordType":"deal","id":"rec_1"}\n\n'));
							controller.close();
						},
					});
					return new Response(stream, {
						status: 200,
						headers: { 'content-type': 'text/event-stream' },
					});
				}
				return Response.json(
					{ type: 'https://sharable.work/problems/not-found', title: 'Not found', status: 404, detail: 'Missing' },
					{ status: 404 },
				);
			},
		});

		expect(client.recordUrl('deal', 'rec_1')).toBe('https://app.sharable.work/w/acme/a/sales-crm/r/deal/rec_1');

		const { data, etag } = await client.records('deal').getWithEtag('rec_1');
		expect(etag).toBe('"3"');
		expect(data.version).toBe(3);

		const updated = await client.records('deal').update('rec_1', { stage: 'won' }, { ifMatch: data.version });
		expect(updated.version).toBe(4);

		const list = await client.records('deal').list({ sort: '-amount', limit: 10 });
		expect(list.items).toHaveLength(1);

		const created = await client.records('deal').create({ title: 'New Deal' });
		expect(created.id).toBe('rec_2');
		await client.records('deal').delete('rec_2');
		const restored = await client.records('deal').restore('rec_2');
		expect(restored.version).toBe(2);

		const qRes = await client.queries('pipeline_by_stage').run({ params: { region: 'NA' } });
		expect(qRes.rows[0]?.total).toBe(50000);

		const aRes = await client.actions('send_quote').run({ recordId: 'rec_1', input: { discount: 5 } });
		expect(aRes.status).toBe('succeeded');

		const reqApr = await client.approvals.request('deal', 'rec_1', { to: 'closed_won', note: 'LGTM' });
		expect(reqApr.id).toBe('apr_2');
		const aprList = await client.approvals.list({ status: 'pending' });
		expect(aprList.items).toHaveLength(1);
		const approved = await client.approvals.approve('apr_1', 'Approved');
		expect(approved.status).toBe('approved');

		const comment = await client.records('deal').comments('rec_1').create('Looks good!');
		expect(comment.id).toBe('cmt_1');

		const uploaded = await client.files.upload(new Uint8Array([1, 2, 3, 4]), {
			name: 'quote.pdf',
			mime: 'application/pdf',
		});
		expect(uploaded.id).toBe('fil_1');
		expect(client.files.url('fil_1', { download: true })).toBe(
			'https://api.sharable.work/api/w/acme/apps/sales-crm/v1/_files/fil_1?download=1',
		);

		const fnRes = await client.fn('sync_erp').call<{ synced: number }>({ full: true });
		expect(fnRes.synced).toBe(12);

		// Verify fetch-streaming SSE with Bearer token
		const received: SharableRealtimeEvent[] = [];
		await new Promise<void>((resolve) => {
			const sub = client.events.subscribe(
				(ev) => {
					received.push(ev);
					if (received.length === 2) {
						sub.close();
						resolve();
					}
				},
				{ reconnectDelayMs: 0 },
			);
		});
		expect(received.map((e) => e.type)).toEqual(['ready', 'record.changed']);
		expect(received[1]?.data).toEqual({ recordType: 'deal', id: 'rec_1' });

		// Verify RFC 9457 SharableError
		await expect(client.records('missing_type').get('nope')).rejects.toBeInstanceOf(SharableError);
	});
});
