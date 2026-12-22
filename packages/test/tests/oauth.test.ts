/**
 * MCP OAuth 2.1 (§10.7), as an MCP host performs it: discover from the 401 challenge, register dynamically,
 * authorize with PKCE (sign in, consent), exchange the code, call the Builder MCP with the access token, refresh.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
const API = 'http://localhost:4000';
const REDIRECT = 'http://127.0.0.1:33418/callback';

function req(path: string, init: RequestInit = {}) {
	return env.server.app.request(path.startsWith('http') ? path : `${API}${path}`, init);
}

const b64url = (b: Buffer) => b.toString('base64url');

beforeAll(async () => {
	env = await startTestEnv();
	await signUp(env, 'oauth@example.com', 'Oona Auth');
});

afterAll(async () => {
	await env?.stop();
});

const mcpList = (token?: string) =>
	req('/mcp/builder', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': '2025-06-18',
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
	});

describe('MCP OAuth', () => {
	let challenge: string;
	let asMeta: Record<string, string>;
	let clientId: string;
	const verifier = b64url(randomBytes(32));
	const codeChallenge = b64url(createHash('sha256').update(verifier).digest());
	let tokens: { access_token: string; refresh_token?: string };

	it('answers an anonymous MCP call with an RFC 9728 challenge', async () => {
		const r = await mcpList();
		expect(r.status).toBe(401);
		challenge = r.headers.get('www-authenticate') ?? '';
		expect(challenge).toContain('resource_metadata=');
	});

	it('publishes protected-resource and authorization-server metadata', async () => {
		const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? '';
		expect(prmUrl).toBe(`${API}/.well-known/oauth-protected-resource/mcp/builder`);
		const prm = await (await req(prmUrl)).json();
		expect(prm.resource).toBe(`${API}/mcp/builder`);
		expect(prm.scopes_supported).toContain('sharable');
		// Root protected-resource metadata and OIDC discovery remain reachable for fallback probes.
		const rootPrm = await (await req('/.well-known/oauth-protected-resource')).json();
		expect(rootPrm.resource).toBe(`${API}/mcp`);
		expect((await req('/.well-known/openid-configuration')).status).toBe(200);
		const issuer = new URL(prm.authorization_servers[0]);
		const asUrl = `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname}`;
		const r = await req(asUrl);
		expect(r.status).toBe(200);
		asMeta = await r.json();
		expect(asMeta.registration_endpoint).toBeTruthy();
		expect(asMeta.authorization_endpoint).toBeTruthy();
		expect(asMeta.token_endpoint).toBeTruthy();
		expect(asMeta.authorization_response_iss_parameter_supported).toBe(true);
		expect(asMeta.code_challenge_methods_supported).toContain('S256');

		// RFC 9728 subpath probes (exact match for `/mcp/builder`; `/mcp` fallback for per-app paths) and root OIDC discovery.
		const subPrm = await req('/.well-known/oauth-protected-resource/mcp/builder');
		expect(subPrm.status).toBe(200);
		expect((await subPrm.json()).resource).toBe(`${API}/mcp/builder`);
		const appSubPrm = await req('/.well-known/oauth-protected-resource/mcp/w/acme/apps/crm');
		expect(appSubPrm.status).toBe(200);
		expect((await appSubPrm.json()).resource).toBe(`${API}/mcp`);
		const oidc = await req('/.well-known/openid-configuration');
		expect(oidc.status).toBe(200);
		expect((await oidc.json()).userinfo_endpoint).toBeTruthy();
	});

	it('serves the OpenAI domain verification challenge only when configured', async () => {
		const prev = process.env.OPENAI_APPS_CHALLENGE;
		try {
			delete process.env.OPENAI_APPS_CHALLENGE;
			expect((await req('/.well-known/openai-apps-challenge')).status).toBe(404);
			process.env.OPENAI_APPS_CHALLENGE = 'test-openai-challenge-token-123';
			const ok = await req('/.well-known/openai-apps-challenge');
			expect(ok.status).toBe(200);
			expect(ok.headers.get('content-type')).toContain('text/plain');
			expect(await ok.text()).toBe('test-openai-challenge-token-123');
		} finally {
			if (prev === undefined) delete process.env.OPENAI_APPS_CHALLENGE;
			else process.env.OPENAI_APPS_CHALLENGE = prev;
		}
	});

	it('registers a client dynamically', async () => {
		const r = await req(asMeta.registration_endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				client_name: 'Test MCP Host',
				redirect_uris: [REDIRECT],
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none',
				scope: 'openid profile email offline_access sharable',
			}),
		});
		const reg = await r.json();
		expect(r.status).toBeLessThan(300);
		clientId = reg.client_id;
		expect(clientId).toBeTruthy();
	});

	it('signs in, asks for consent, and issues a resource-bound token', async () => {
		const authorize = new URL(asMeta.authorization_endpoint);
		for (const [k, v] of Object.entries({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: REDIRECT,
			scope: 'openid profile email offline_access sharable',
			state: 'xyz',
			code_challenge: codeChallenge,
			code_challenge_method: 'S256',
			resource: `${API}/mcp/builder`,
		}))
			authorize.searchParams.set(k, v);
		const toLogin = await req(authorize.toString());
		expect(toLogin.status).toBe(302);
		const login = new URL(toLogin.headers.get('location') ?? '');
		expect(login.pathname).toBe('/oauth/sign-in');

		// The sign-in page posts the signed query with the credentials, as the web app does.
		const signIn = await req('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
			body: JSON.stringify({
				email: 'oauth@example.com',
				password: 'password-1234',
				oauth_query: login.searchParams.toString(),
			}),
		});
		expect(signIn.status).toBe(200);
		const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
		const next = new URL((await signIn.json()).url, API);
		expect(next.pathname).toBe('/oauth/consent');
		expect(next.searchParams.get('client_id')).toBe(clientId);

		const consent = await req('/api/auth/oauth2/consent', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie },
			body: JSON.stringify({ accept: true, oauth_query: next.searchParams.toString() }),
		});
		expect(consent.status).toBe(200);
		const back = new URL((await consent.json()).url);
		expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
		expect(back.searchParams.get('state')).toBe('xyz');
		expect(back.searchParams.get('iss')).toBe(asMeta.issuer);

		const token = await req(asMeta.token_endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code: back.searchParams.get('code') ?? '',
				redirect_uri: REDIRECT,
				client_id: clientId,
				code_verifier: verifier,
				resource: `${API}/mcp/builder`,
			}),
		});
		expect(token.status).toBe(200);
		tokens = await token.json();
		expect(tokens.access_token.split('.')).toHaveLength(3); // a JWT
		expect(tokens.refresh_token).toBeTruthy();
	});

	it('calls the Builder MCP with the access token, as the person', async () => {
		const r = await mcpList(tokens.access_token);
		expect(r.status).toBe(200);
		const body = await r.json();
		expect(body.result.tools.map((t: { name: string }) => t.name)).toContain('get_workspace');
		const profileTool = body.result.tools.find((t: { name: string }) => t.name === 'get_profile');
		expect(profileTool?._meta?.['openai/profile']).toBe(true);
		expect(profileTool?._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['sharable'] }]);
		const profileCall = await req('/mcp/builder', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				authorization: `Bearer ${tokens.access_token}`,
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 10,
				method: 'tools/call',
				params: { name: 'get_profile', arguments: {} },
			}),
		});
		const profileBody = (await profileCall.json()).result;
		expect(profileBody.isError).toBeFalsy();
		expect(profileBody.structuredContent).toMatchObject({
			email: 'oauth@example.com',
			name: 'Oona Auth',
		});
		expect(typeof profileBody.structuredContent.id).toBe('string');
		expect(profileBody.structuredContent.id.trim().length).toBeGreaterThan(0);

		const call = await req('/mcp/builder', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				authorization: `Bearer ${tokens.access_token}`,
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 2,
				method: 'tools/call',
				params: { name: 'get_workspace', arguments: {} },
			}),
		});
		const ws = JSON.parse((await call.json()).result.content[0].text);
		expect(ws.workspace).toBe('oona-auth');
	});

	it('rejects a tampered token and refreshes a valid one', async () => {
		expect((await mcpList(`${tokens.access_token.slice(0, -4)}AAAA`)).status).toBe(401);
		const r = await req(asMeta.token_endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'refresh_token',
				refresh_token: tokens.refresh_token ?? '',
				client_id: clientId,
				resource: `${API}/mcp/builder`,
			}),
		});
		expect(r.status).toBe(200);
		const refreshed = await r.json();
		expect((await mcpList(refreshed.access_token)).status).toBe(200);
	});

	it('also accepts legacy tokens bound to the parent /mcp resource on /mcp/builder', async () => {
		const v2 = b64url(randomBytes(32));
		const cc2 = b64url(createHash('sha256').update(v2).digest());
		const authorize = new URL(asMeta.authorization_endpoint);
		for (const [k, v] of Object.entries({
			response_type: 'code',
			client_id: clientId,
			redirect_uri: REDIRECT,
			scope: 'openid profile email offline_access sharable',
			state: 'legacy',
			code_challenge: cc2,
			code_challenge_method: 'S256',
			resource: `${API}/mcp`,
		}))
			authorize.searchParams.set(k, v);
		const toLogin = await req(authorize.toString());
		const login = new URL(toLogin.headers.get('location') ?? '');
		const signIn = await req('/api/auth/sign-in/email', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
			body: JSON.stringify({
				email: 'oauth@example.com',
				password: 'password-1234',
				oauth_query: login.searchParams.toString(),
			}),
		});
		const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
		const next = new URL((await signIn.json()).url, API);
		const consent = await req('/api/auth/oauth2/consent', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie },
			body: JSON.stringify({ accept: true, oauth_query: next.searchParams.toString() }),
		});
		const back = new URL((await consent.json()).url);
		const token = await req(asMeta.token_endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code: back.searchParams.get('code') ?? '',
				redirect_uri: REDIRECT,
				client_id: clientId,
				code_verifier: v2,
				resource: `${API}/mcp`,
			}),
		});
		expect(token.status).toBe(200);
		const legacyTokens = await token.json();
		expect((await mcpList(legacyTokens.access_token)).status).toBe(200);
	});
});

describe('MCP OAuth with the MCP SDK client (as hosts implement it)', () => {
	it('discovers, registers, authorizes and connects', async () => {
		const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
		const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
		const { UnauthorizedError } = await import('@modelcontextprotocol/sdk/client/auth.js');
		await signUp(env, 'sdk@example.com', 'Sid Kay');
		let info: unknown;
		let saved: { access_token: string } | undefined;
		let verifier = '';
		let code = '';
		const fetchImpl = async (url: string | URL, init?: RequestInit) => req(String(url), init);
		const provider = {
			get redirectUrl() {
				return REDIRECT;
			},
			get clientMetadata() {
				return {
					client_name: 'SDK Host',
					redirect_uris: [REDIRECT],
					grant_types: ['authorization_code', 'refresh_token'],
					response_types: ['code'],
					token_endpoint_auth_method: 'none',
				};
			},
			clientInformation: () => info as never,
			saveClientInformation: (i: unknown) => {
				info = i;
			},
			tokens: () => saved as never,
			saveTokens: (t: { access_token: string }) => {
				saved = t;
			},
			saveCodeVerifier: (v: string) => {
				verifier = v;
			},
			codeVerifier: () => verifier,
			// The browser part: sign in on the web app's page, consent, and read the code off the callback.
			redirectToAuthorization: async (url: URL) => {
				const toLogin = await req(url.toString());
				const login = new URL(toLogin.headers.get('location') ?? '');
				const signIn = await req('/api/auth/sign-in/email', {
					method: 'POST',
					headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
					body: JSON.stringify({
						email: 'sdk@example.com',
						password: 'password-1234',
						oauth_query: login.searchParams.toString(),
					}),
				});
				const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
				const consentPage = new URL((await signIn.json()).url, API);
				const consent = await req('/api/auth/oauth2/consent', {
					method: 'POST',
					headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie },
					body: JSON.stringify({ accept: true, oauth_query: consentPage.searchParams.toString() }),
				});
				code = new URL((await consent.json()).url).searchParams.get('code') ?? '';
			},
		};
		const url = new URL(`${API}/mcp/builder`);
		const first = new StreamableHTTPClientTransport(url, { authProvider: provider as never, fetch: fetchImpl });
		await expect(new Client({ name: 'sdk-host', version: '1' }).connect(first)).rejects.toBeInstanceOf(
			UnauthorizedError,
		);
		expect(code).toBeTruthy();
		await first.finishAuth(code);
		expect(saved?.access_token).toBeTruthy();

		const client = new Client({ name: 'sdk-host', version: '1' });
		await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider as never, fetch: fetchImpl }));
		const r = (await client.callTool({ name: 'get_workspace', arguments: {} })) as { content: { text: string }[] };
		expect(JSON.parse(r.content[0].text).workspace).toBe('sid-kay');
		await client.close();
	});
});
