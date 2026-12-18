// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Single sign-on (§11.1) against a fake OIDC identity provider: an admin sets up the workspace's provider; sign-in
 * waits until the workspace proves it owns the email domain (DNS TXT); then people sign in through it and join the
 * workspace with the default role. Better Auth's own provider-management routes stay closed.
 */
import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let ana: Client;
let ws: string;
let idp: Server;
let issuer = '';
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
/** What the IdP says about whoever signs in next: the code's person and the nonce from the authorize request. */
const codes = new Map<string, { email: string; name: string; nonce?: string }>();

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
function idToken(claims: Record<string, unknown>): string {
	const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' });
	const body = b64(claims);
	const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url');
	return `${head}.${body}.${sig}`;
}

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

beforeAll(async () => {
	idp = createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', issuer);
		const json = (v: unknown) => {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify(v));
		};
		if (url.pathname === '/.well-known/openid-configuration')
			return json({
				issuer,
				authorization_endpoint: `${issuer}/authorize`,
				token_endpoint: `${issuer}/token`,
				userinfo_endpoint: `${issuer}/userinfo`,
				jwks_uri: `${issuer}/jwks`,
				response_types_supported: ['code'],
				subject_types_supported: ['public'],
				id_token_signing_alg_values_supported: ['RS256'],
				token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
			});
		if (url.pathname === '/jwks') return json({ keys: [jwk] });
		if (url.pathname === '/token') {
			let raw = '';
			for await (const chunk of req) raw += chunk;
			const code = new URLSearchParams(raw).get('code') ?? '';
			const who = codes.get(code);
			if (!who) {
				res.writeHead(400, { 'content-type': 'application/json' });
				return res.end(JSON.stringify({ error: 'invalid_grant' }));
			}
			const now = Math.floor(Date.now() / 1000);
			return json({
				access_token: `at-${code}`,
				token_type: 'Bearer',
				expires_in: 3600,
				id_token: idToken({
					iss: issuer,
					aud: 'sharable-client',
					sub: who.email,
					email: who.email,
					email_verified: true,
					name: who.name,
					iat: now,
					exp: now + 600,
					...(who.nonce ? { nonce: who.nonce } : {}),
				}),
			});
		}
		if (url.pathname === '/userinfo') {
			const code = (req.headers.authorization ?? '').replace(/^Bearer at-/, '');
			const who = codes.get(code);
			return json({ sub: who?.email, email: who?.email, email_verified: true, name: who?.name });
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((r) => idp.listen(0, '127.0.0.1', () => r()));
	issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
	// An identity provider on a private address is refused unless trusted (an SSRF guard).
	env = await startTestEnv({ trustedOrigins: [issuer] });
	ana = await signUp(env, 'ana@acme.example', 'Ana Admin');
	ws = (await ana.request('GET', '/api/me')).body.workspaces[0].slug;
}, 120_000);

afterAll(async () => {
	idp?.close();
	await env?.stop();
});

/** Start signing in with a work email: the provider's authorize address and the state cookie. */
async function start(email: string): Promise<{ status: number; url?: URL; cookies: string; body: any }> {
	const r = await env.server.app.request('/api/auth/sign-in/sso', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email, callbackURL: 'http://localhost:5173/' }),
	});
	const body = await r.json().catch(() => ({}));
	const cookies = r.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
	return { status: r.status, ...(body.url ? { url: new URL(body.url) } : {}), cookies, body };
}

describe('single sign-on', () => {
	it('keeps Better Auth’s provider routes closed', async () => {
		const r = await ana.request('POST', '/api/auth/sso/register', {
			providerId: 'mine',
			issuer,
			domain: 'gmail.com',
			oidcConfig: { clientId: 'x', clientSecret: 'y' },
		});
		expect(r.status).toBe(404);
	});

	it('is set up by an admin, and waits for the domain to be proved', async () => {
		const view = await ok(
			ana.request('PUT', admin('/sso'), {
				kind: 'oidc',
				domain: 'acme.example',
				issuer,
				clientId: 'sharable-client',
				clientSecret: 'shh',
				defaultRole: 'builder',
			}),
		);
		expect(view.sso).toMatchObject({ kind: 'oidc', domain: 'acme.example', defaultRole: 'builder', verified: false });
		expect(view.sso.verification.name).toBe('_sharable-verify.acme.example');
		expect(view.urls.oidcRedirect).toMatch(new RegExp(`/api/auth/sso/callback/ws-${ws}$`));
		// Not proved yet: nobody signs in through it.
		expect((await start('pat@acme.example')).url).toBeUndefined();
		const notYet = await ana.request('POST', admin('/sso/verify'));
		expect(notYet.status).toBe(422);
		expect(notYet.body.detail).toContain('_sharable-verify.acme.example');
		env.server.core.identity.resolveTxt = async (name) =>
			name === view.sso.verification.name ? [[view.sso.verification.value]] : [];
		expect((await ok(ana.request('POST', admin('/sso/verify')))).sso.verified).toBe(true);
	});

	it('signs people in through the provider, and makes them members', async () => {
		const s = await start('pat@acme.example');
		expect(s.url?.origin).toBe(issuer);
		expect(s.url?.pathname).toBe('/authorize');
		const code = randomUUID();
		codes.set(code, {
			email: 'pat@acme.example',
			name: 'Pat Lee',
			nonce: s.url?.searchParams.get('nonce') ?? undefined,
		});
		const redirect = s.url?.searchParams.get('redirect_uri') as string;
		const cb = await env.server.app.request(
			`${new URL(redirect).pathname}?code=${code}&state=${s.url?.searchParams.get('state')}`,
			{ headers: { cookie: s.cookies } },
		);
		expect(cb.status, await cb.clone().text()).toBe(302);
		expect(cb.headers.get('location')).toBe('http://localhost:5173/');
		const session = cb.headers.get('set-auth-token') ?? '';
		const cookie = cb.headers
			.getSetCookie()
			.map((c) => c.split(';')[0])
			.join('; ');
		const me = await env.server.app.request('/api/me', {
			headers: session ? { authorization: `Bearer ${session}` } : { cookie },
		});
		const body = await me.json();
		expect(body.user.email).toBe('pat@acme.example');
		expect(body.workspaces.map((w: any) => w.slug)).toContain(ws);
		const members = (await ok(ana.request('GET', admin('/members')))).items;
		expect(members.find((m: any) => m.email === 'pat@acme.example')?.role).toBe('builder');
	});

	it('is for admins only', async () => {
		const bo = await signUp(env, 'bo@elsewhere.example', 'Bo');
		await ok(ana.request('POST', admin('/members'), { email: 'bo@elsewhere.example', role: 'builder' }));
		expect((await bo.request('PUT', admin('/sso'), { kind: 'oidc', domain: 'elsewhere.example' })).status).toBe(403);
		expect((await bo.request('GET', admin('/sso'))).status).toBe(403);
	});
});
