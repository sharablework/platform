// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Integration tests for the External SPA Frontend / Headless Enterprise Layer:
 * 1. Strict per-app CORS preflight, exact allow, safe wildcard subdomain allow, and deny.
 * 2. OAuth 2.1 PKCE public SPA client registration & full S256 token flow calling Data API CRUD
 *    via `@sharablework/client` with ETag `If-Match` optimistic concurrency.
 * 3. Enforcing workspace roles / row filters (RLS) and Workspace Data Rules (PII masking) on PKCE JWT calls.
 * 4. Rejecting wrong-app tokens and wrong-audience (`/mcp/builder`) tokens with 401.
 * 5. Expanded OpenAPI 3.1 documenting queries, actions, approvals, files, comments, functions, and SSE events.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@sharablework/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
const API = 'http://localhost:4000';
const LOVABLE_ORIGIN = 'https://acme-crm.lovable.app';
const LOVABLE_CALLBACK = `${LOVABLE_ORIGIN}/auth/callback`;
const VERCEL_WILDCARD = 'https://*.vercel.app';

const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const b64url = (b: Buffer) => b.toString('base64url');

function req(path: string, init: RequestInit = {}) {
	return env.server.app.request(path.startsWith('http') ? path : `${API}${path}`, init);
}

async function ok<T = any>(p: Promise<{ status: number; body: any }>): Promise<T> {
	const r = await p;
	if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
	return r.body;
}

/** Run a full OAuth 2.1 Authorization Code + PKCE (S256) flow for a user against the live test app. */
async function mintPkceToken(opts: {
	clientId: string;
	redirectUri: string;
	resource: string;
	email: string;
	origin?: string;
}): Promise<{ access_token: string; refresh_token?: string }> {
	const verifier = b64url(randomBytes(32));
	const challenge = b64url(createHash('sha256').update(verifier).digest());
	const authorize = new URL(`${API}/api/auth/oauth2/authorize`);
	for (const [k, v] of Object.entries({
		response_type: 'code',
		client_id: opts.clientId,
		redirect_uri: opts.redirectUri,
		scope: 'openid profile email offline_access sharable',
		state: 'st_spa',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		resource: opts.resource,
	})) {
		authorize.searchParams.set(k, v);
	}
	const toLogin = await req(authorize.toString());
	expect(toLogin.status).toBe(302);
	const login = new URL(toLogin.headers.get('location') ?? '');
	expect(login.pathname).toBe('/oauth/sign-in');

	const signIn = await req('/api/auth/sign-in/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
		body: JSON.stringify({
			email: opts.email,
			password: 'password-1234',
			oauth_query: login.searchParams.toString(),
		}),
	});
	expect(signIn.status).toBe(200);
	const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
	const next = new URL((await signIn.json()).url, API);

	let code: string | null = null;
	if (next.pathname === '/oauth/consent') {
		const consent = await req('/api/auth/oauth2/consent', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie },
			body: JSON.stringify({ accept: true, oauth_query: next.searchParams.toString() }),
		});
		expect(consent.status).toBe(200);
		code = new URL((await consent.json()).url).searchParams.get('code');
	} else {
		code = next.searchParams.get('code');
	}
	expect(code).toBeTruthy();

	const tokenRes = await req('/api/auth/oauth2/token', {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			...(opts.origin ? { origin: opts.origin } : {}),
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code: code ?? '',
			redirect_uri: opts.redirectUri,
			client_id: opts.clientId,
			code_verifier: verifier,
			resource: opts.resource,
		}),
	});
	expect(tokenRes.status).toBe(200);
	if (opts.origin) {
		expect(tokenRes.headers.get('access-control-allow-origin')).toBe(opts.origin);
	}
	return tokenRes.json();
}

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'spa-owner@example.com', 'Sora Owner');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;

	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(owner.userId, ws));

	// Add a workspace member with a restricted default role on `crm` (row filter: only stage == 'won' deals)
	await signUp(env, 'spa-rep@example.com', 'Rory Rep');
	await ok(owner.request('POST', admin('/members'), { email: 'spa-rep@example.com', role: 'member' }));

	// Configure a role on `crm` with a strict row filter for members (`deal` stage == 'won'), and keep owner unrestricted
	const crmDef = (await ok(owner.request('GET', admin('/apps/crm')))).definition;
	await ok(
		owner.request('PUT', admin('/apps/crm'), {
			roles: [
				{
					name: 'rep',
					label: 'Sales Rep',
					default: true,
					permissions: [
						{
							recordType: 'deal',
							operations: { create: true, read: true, update: true, delete: false },
							rowFilter: { field: 'stage', op: 'eq', value: 'Won' },
						},
						{
							recordType: 'contact',
							operations: { create: false, read: true, update: false, delete: false },
						},
						{
							recordType: 'company',
							operations: { create: false, read: true, update: false, delete: false },
						},
					],
				},
			],
			audience: { kind: 'workspace' },
			api: { ...crmDef.api, enabled: true },
		}),
	);

	// Register a second app (`other-app`) with its own table to verify cross-app token isolation
	await ok(
		owner.request('PUT', admin('/tables/note'), {
			name: 'note',
			label: 'Note',
			pluralLabel: 'Notes',
			storage: 'native',
			fields: [{ name: 'title', label: 'Title', type: 'text', required: true }],
			capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
		}),
	);
	await ok(
		owner.request('PUT', admin('/record-types/note'), {
			name: 'note',
			label: 'Note',
			pluralLabel: 'Notes',
			table: 'note',
			operations: { create: true, read: true, update: true, delete: true },
			fields: [{ field: 'title', visible: true }],
			display: { title: { field: 'title' }, cardFields: ['title'] },
			ai: { expose: false, guidance: {}, confirmWrites: { create: false, update: false, delete: false } },
		}),
	);
	await ok(
		owner.request('PUT', admin('/apps/other-app'), {
			name: 'Other App',
			assets: ['note'],
			navigation: [],
			audience: { kind: 'workspace' },
			api: { enabled: true },
		}),
	);
	await ok(owner.request('POST', admin('/apps/other-app/publish')));
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('External SPA Auth, CORS & Headless Data API', () => {
	let spaClientId: string;
	let spaResource: string;
	let ownerJwt: string;
	let repJwt: string;

	it('provisions a public PKCE SPA OAuth client and persists allowedOrigins + redirectUris on the app', async () => {
		const reg = await ok(
			owner.request('POST', admin('/apps/crm/oauth-client'), {
				allowedOrigins: [LOVABLE_ORIGIN, VERCEL_WILDCARD, 'http://localhost:5173'],
				redirectUris: [LOVABLE_CALLBACK, 'http://localhost:5173/auth/callback'],
			}),
		);
		expect(reg.clientId).toMatch(/^spa_/);
		expect(reg.resource).toBe(`${API}/api/w/${ws}/apps/crm/v1`);
		expect(reg.allowedOrigins).toEqual([LOVABLE_ORIGIN, VERCEL_WILDCARD, 'http://localhost:5173']);
		spaClientId = reg.clientId;
		spaResource = reg.resource;

		// Publish `crm` so the live Data API serves the configured CORS origins
		await ok(owner.request('POST', admin('/apps/crm/publish')));
	});

	it('enforces strict per-app CORS preflight, exact allow, safe wildcard subdomain allow, and deny', async () => {
		// Exact allowed origin preflight
		const allowExact = await req(`/api/w/${ws}/apps/crm/v1/deal`, {
			method: 'OPTIONS',
			headers: { origin: LOVABLE_ORIGIN, 'access-control-request-method': 'PATCH' },
		});
		expect(allowExact.status).toBe(204);
		expect(allowExact.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);
		expect(allowExact.headers.get('access-control-allow-headers')).toContain('Authorization');
		expect(allowExact.headers.get('access-control-allow-headers')).toContain('If-Match');
		expect(allowExact.headers.get('access-control-allow-headers')).toContain('Sharable-Contract');
		expect(allowExact.headers.get('access-control-expose-headers')).toContain('ETag');
		expect(allowExact.headers.get('access-control-expose-headers')).toContain('Deprecation');
		expect(allowExact.headers.get('access-control-expose-headers')).toContain('Sunset');

		// Wildcard subdomain allowed
		const allowWildcard = await req(`/api/w/${ws}/apps/crm/v1/deal`, {
			method: 'OPTIONS',
			headers: { origin: 'https://preview-42.vercel.app' },
		});
		expect(allowWildcard.status).toBe(204);
		expect(allowWildcard.headers.get('access-control-allow-origin')).toBe('https://preview-42.vercel.app');

		// Suffix-confusion & apex domain rejected
		for (const badOrigin of [
			'https://evil-vercel.app',
			'https://vercel.app',
			'https://evil.example.com',
			'http://acme-crm.lovable.app',
		]) {
			const denied = await req(`/api/w/${ws}/apps/crm/v1/deal`, {
				method: 'OPTIONS',
				headers: { origin: badOrigin },
			});
			expect(denied.status, badOrigin).toBe(403);
			expect(denied.headers.get('access-control-allow-origin'), badOrigin).toBeNull();
		}

		// Other app does NOT inherit `crm`'s allowedOrigins
		const crossAppCors = await req(`/api/w/${ws}/apps/other-app/v1/note`, {
			method: 'OPTIONS',
			headers: { origin: LOVABLE_ORIGIN },
		});
		expect(crossAppCors.status).toBe(403);
		expect(crossAppCors.headers.get('access-control-allow-origin')).toBeNull();

		// `/api/me` and `/api/auth/oauth2/token` allow configured app origins and deny unknown origins
		const meOk = await req('/api/me', { method: 'OPTIONS', headers: { origin: LOVABLE_ORIGIN } });
		expect(meOk.status).toBe(204);
		expect(meOk.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);

		const oauthOk = await req('/api/auth/oauth2/token', { method: 'OPTIONS', headers: { origin: LOVABLE_ORIGIN } });
		expect(oauthOk.status).toBe(204);
		expect(oauthOk.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);

		const oauthDenied = await req('/api/auth/oauth2/token', {
			method: 'OPTIONS',
			headers: { origin: 'https://evil.example.com' },
		});
		expect(oauthDenied.status).toBe(403);
		expect(oauthDenied.headers.get('access-control-allow-origin')).toBeNull();
	});

	it('mints OAuth 2.1 PKCE JWTs and runs Data API CRUD via @sharablework/client with ETag If-Match', async () => {
		const ownerTokens = await mintPkceToken({
			clientId: spaClientId,
			redirectUri: LOVABLE_CALLBACK,
			resource: spaResource,
			email: 'spa-owner@example.com',
			origin: LOVABLE_ORIGIN,
		});
		ownerJwt = ownerTokens.access_token;
		expect(ownerJwt.split('.')).toHaveLength(3);

		// `/api/me` accepts the Data API PKCE JWT and returns CORS headers
		const meRes = await req('/api/me', {
			method: 'GET',
			headers: { authorization: `Bearer ${ownerJwt}`, origin: LOVABLE_ORIGIN },
		});
		expect(meRes.status).toBe(200);
		expect(meRes.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);
		expect((await meRes.json()).user.email).toBe('spa-owner@example.com');

		// Use `@sharablework/client` directly over the in-process Hono app with `Origin: LOVABLE_ORIGIN`
		const sdk = createClient({
			baseUrl: API,
			webUrl: 'https://app.sharable.work',
			workspace: ws,
			app: 'crm',
			token: ownerJwt,
			fetch: async (input, init) => {
				const headers = new Headers(init?.headers);
				headers.set('origin', LOVABLE_ORIGIN);
				return req(String(input), { ...init, headers });
			},
		});

		const companies = await sdk.records('company').list({ limit: 1 });
		const companyId = companies.items[0]?.id as string;
		expect(companyId).toBeTruthy();

		const created = await sdk.records('deal').create({
			title: 'Lovable Enterprise Expansion',
			company: companyId,
			stage: 'Qualified',
			amount: 48000,
		});
		expect(created.id).toBeTruthy();

		const { data: fetched, etag } = await sdk.records('deal').getWithEtag(created.id);
		expect(etag).toBe(`"${fetched.version}"`);

		// Optimistic concurrency update succeeds with matching version and fails (409) with stale version
		const updated = await sdk.records('deal').update(created.id, { stage: 'Won' }, { ifMatch: fetched.version });
		expect(updated.stage).toBe('Won');
		await expect(
			sdk.records('deal').update(created.id, { stage: 'Lost' }, { ifMatch: fetched.version }),
		).rejects.toMatchObject({ status: 409 });

		// Canonical Slack Work Object unfurl URL
		expect(sdk.recordUrl('deal', created.id)).toBe(`https://app.sharable.work/w/${ws}/a/crm/r/deal/${created.id}`);

		// Delete + restore
		await sdk.records('deal').delete(created.id);
		const restored = await sdk.records('deal').restore(created.id);
		expect(restored.id).toBe(created.id);
	});

	it('enforces row filters (RLS) and Workspace Data Rules PII masking on OAuth 2.1 PKCE JWT requests', async () => {
		const companyId = (await ok(owner.request('GET', `/api/w/${ws}/apps/crm/v1/company`))).items[0].id;
		// Create one non-won deal so we can confirm `rep` cannot see it via their role rowFilter (`stage == 'Won'`)
		await ok(
			owner.request('POST', `/api/w/${ws}/apps/crm/v1/deal`, {
				title: 'Secret Pipeline Deal',
				company: companyId,
				stage: 'Lead',
				amount: 12000,
			}),
		);

		// Add a Workspace Data Rule that masks `pii` fields on the `api` channel
		const currentRules = await ok(owner.request('GET', admin('/data-rules')));
		await ok(
			owner.request('PUT', admin('/data-rules'), {
				policies: [
					...currentRules.policies,
					{ rule: { data: { labels: ['pii'] }, where: 'api', who: 'everyone', effect: 'maskPartial' } },
				],
				audience: currentRules.audience,
			}),
		);

		const repTokens = await mintPkceToken({
			clientId: spaClientId,
			redirectUri: LOVABLE_CALLBACK,
			resource: spaResource,
			email: 'spa-rep@example.com',
			origin: LOVABLE_ORIGIN,
		});
		repJwt = repTokens.access_token;

		// Row filter enforced: rep ONLY sees deals where `stage === 'Won'`
		const dealsRes = await req(`/api/w/${ws}/apps/crm/v1/deal`, {
			method: 'GET',
			headers: { authorization: `Bearer ${repJwt}`, origin: LOVABLE_ORIGIN },
		});
		expect(dealsRes.status).toBe(200);
		expect(dealsRes.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);
		const deals = (await dealsRes.json()).items as { title: string; stage: string }[];
		expect(deals.length).toBeGreaterThan(0);
		expect(deals.every((d) => d.stage === 'Won')).toBe(true);
		expect(deals.some((d) => d.title === 'Secret Pipeline Deal')).toBe(false);

		// Workspace Data Rules PII masking enforced on Data API contact emails!
		const contactsRes = await req(`/api/w/${ws}/apps/crm/v1/contact`, {
			method: 'GET',
			headers: { authorization: `Bearer ${repJwt}`, origin: LOVABLE_ORIGIN },
		});
		expect(contactsRes.status).toBe(200);
		const contacts = (await contactsRes.json()).items as { email?: string }[];
		expect(contacts.length).toBeGreaterThan(0);
		// Partial masking hides the raw email address (contains bullet/asterisk masking characters)
		for (const c of contacts) {
			if (c.email) expect(c.email).not.toMatch(/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i);
		}
	});

	it('rejects wrong-app tokens and wrong-audience (/mcp/builder) tokens with 401', async () => {
		// 1. Token issued for `crm` cannot call `other-app`
		const wrongApp = await req(`/api/w/${ws}/apps/other-app/v1/note`, {
			method: 'GET',
			headers: { authorization: `Bearer ${ownerJwt}` },
		});
		expect(wrongApp.status).toBe(401);

		// 2. Token issued for `/mcp/builder` cannot call `crm`'s Data API OR `/api/me`
		const regRes = await req('/api/auth/oauth2/register', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				client_name: 'MCP Client',
				redirect_uris: ['http://127.0.0.1:41999/cb'],
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none',
				scope: 'openid profile email offline_access sharable',
			}),
		});
		const mcpClientId = (await regRes.json()).client_id as string;
		const mcpTokens = await mintPkceToken({
			clientId: mcpClientId,
			redirectUri: 'http://127.0.0.1:41999/cb',
			resource: `${API}/mcp/builder`,
			email: 'spa-owner@example.com',
		});

		const mcpOnDataApi = await req(`/api/w/${ws}/apps/crm/v1/deal`, {
			method: 'GET',
			headers: { authorization: `Bearer ${mcpTokens.access_token}` },
		});
		expect(mcpOnDataApi.status).toBe(401);

		const mcpOnMe = await req('/api/me', {
			method: 'GET',
			headers: { authorization: `Bearer ${mcpTokens.access_token}` },
		});
		expect(mcpOnMe.status).toBe(401);
	});

	it('serves expanded OpenAPI 3.1 documenting queries, actions, approvals, files, comments, functions, and events', async () => {
		const res = await req(`/api/w/${ws}/apps/crm/v1/openapi.json`, {
			method: 'GET',
			headers: { authorization: `Bearer ${ownerJwt}`, origin: LOVABLE_ORIGIN },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe(LOVABLE_ORIGIN);
		const spec = await res.json();
		expect(spec.openapi).toBe('3.1.0');
		const pathKeys = Object.keys(spec.paths);
		expect(pathKeys).toContain('/deal');
		expect(pathKeys).toContain('/deal/{id}/_comments');
		expect(pathKeys).toContain('/deal/{id}/_approvals');
		expect(pathKeys).toContain('/_approvals');
		expect(pathKeys).toContain('/_approvals/{id}/approve');
		expect(pathKeys).toContain('/_approvals/{id}/reject');
		expect(pathKeys).toContain('/_files');
		expect(pathKeys).toContain('/_files/{id}');
		expect(pathKeys).toContain('/_events');
		expect(pathKeys.some((p) => p.startsWith('/_queries/'))).toBe(true);
		expect(pathKeys.some((p) => p.startsWith('/_actions/'))).toBe(true);
		expect(pathKeys.some((p) => p.startsWith('/fn/'))).toBe(true);
		expect(spec.components.securitySchemes.oauth2).toBeTruthy();
	});
});
