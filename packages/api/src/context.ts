/** Request context: the signed-in user and, under /w/:ws, the principal (built only here, §11.3). */
import { type Core, type DataTokenClaims, looksLikeApiKey, type RecordPrincipal } from '@sharablework/core';
import { ProblemError } from '@sharablework/metadata';
import type { Context, MiddlewareHandler } from 'hono';
import { type Auth, appDataApiResource, authUrls, verifyOAuthAccessToken } from './auth.ts';
import { type LinkSession, linkAllows, readLinkSession } from './link-session.ts';

export interface SessionUser {
	id: string;
	name: string;
	email: string;
}

export type Env = {
	Variables: {
		user: SessionUser;
		principal: RecordPrincipal & { workspaceSlug: string };
		/** Set when the request runs on a link session (§10.8) rather than a full sign-in. */
		link?: LinkSession;
		/** Set on the function data API (§9.5): what the calling function's data token allows. */
		fnToken?: DataTokenClaims;
		/** The app contract major the client asked for (§14.3, `Sharable-Contract`). */
		contract?: number;
	};
};

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const APP_DATA_ROUTE = /^\/api\/w\/([^/]+)\/apps\/([^/]+)\/v1(\/|$)/;

function bearerTokenOf(c: Context): string | undefined {
	return /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
}

/**
 * Extract candidate Data API resource audiences from an unverified JWT `aud` claim strictly for `/api/me`
 * (where `:ws` / `:app` are not in the URL). Only `${api}/api/w` and `${api}/api/w/:ws/apps/:app/v1` are
 * ever eligible — MCP (`/mcp`, `/mcp/builder`) and unrelated audiences are strictly excluded before
 * cryptographic verification runs.
 */
function meCandidateDataApiResources(token: string, apiBase: string): string[] {
	const base = apiBase.replace(/\/$/, '');
	const general = `${base}/api/w`;
	const candidates = new Set<string>([general]);
	try {
		const parts = token.split('.');
		if (parts.length !== 3) return [general];
		const payload = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as {
			aud?: string | string[];
		};
		const auds = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === 'string' ? [payload.aud] : [];
		for (const a of auds) {
			if (a === general) {
				candidates.add(a);
			} else if (a.startsWith(`${base}/api/w/`)) {
				const suffix = a.slice(base.length);
				if (/^\/api\/w\/[^/]+\/apps\/[^/]+\/v1$/.test(suffix)) candidates.add(a);
			}
		}
	} catch {
		// Malformed JWT will fail verification cleanly below.
	}
	return [...candidates];
}

export interface RequireUserOptions {
	/** Base URLs for OAuth resource audience verification. */
	urls?: ReturnType<typeof authUrls>;
	/** Accept OAuth 2.1 PKCE JWTs bound to the Data API resource audience. */
	allowDataApiJwt?: boolean;
	/** Explicit expected resource audiences (overrides path-derived audiences). */
	expectedResources?: (c: Context<Env>) => string[];
}

export function requireUser(auth: Auth, opts: RequireUserOptions = {}): MiddlewareHandler<Env> {
	const urls = opts.urls ?? authUrls();
	return async (c, next) => {
		const session = await auth.api.getSession({ headers: c.req.raw.headers });
		if (session?.user) {
			c.set('user', { id: session.user.id, name: session.user.name, email: session.user.email });
			await next();
			return;
		}
		// A one-time link's session reaches only its app (§10.8).
		const link = readLinkSession(c);
		if (link && linkAllows(link, c.req.method, new URL(c.req.url).pathname)) {
			c.set('user', { id: link.userId, name: link.name, email: link.email });
			c.set('link', link);
			await next();
			return;
		}
		// OAuth 2.1 PKCE JWT access tokens issued for the Data API resource audience.
		const bearer = bearerTokenOf(c);
		if (opts.allowDataApiJwt && bearer && JWT_RE.test(bearer)) {
			const resources = opts.expectedResources
				? opts.expectedResources(c)
				: meCandidateDataApiResources(bearer, urls.api);
			const verified = await verifyOAuthAccessToken(auth, c.req.raw, resources);
			if (verified) {
				c.set('user', verified.user);
				await next();
				return;
			}
		}
		throw new ProblemError('unauthorized', 'Sign in to continue.');
	};
}

/** App data routes, which people outside the workspace may reach when the app's audience lets them (§12.4). */
const APP_DATA = APP_DATA_ROUTE;

/**
 * The workspace's routes: members as usual. On an app's data routes (`/apps/:app/v1/…`, not the preview), anyone
 * else gets a visitor principal (a signed-in guest, or anonymous); the app's audience then decides (§12.4).
 */
export function requireMemberOrVisitor(core: Core, auth: Auth, urls = authUrls()): MiddlewareHandler<Env> {
	const standardUser = requireUser(auth, { urls });
	const dataApiUser = requireUser(auth, {
		urls,
		allowDataApiJwt: true,
		expectedResources: (c) => {
			const m = APP_DATA.exec(new URL(c.req.url).pathname);
			if (!m) return [urls.dataApiResource];
			const ws = decodeURIComponent(m[1] ?? '');
			const app = decodeURIComponent(m[2] ?? '');
			return [appDataApiResource(urls.api, ws, app), urls.dataApiResource];
		},
	});
	const member = requireMember(core);
	return async (c, next) => {
		const pathname = new URL(c.req.url).pathname;
		if (!APP_DATA.test(pathname)) {
			await standardUser(c, async () => {
				await member(c, next);
			});
			return;
		}
		const ws = c.req.param('ws') ?? '';
		// A data API key (§14.2): its owner, in its app, in production.
		const bearer = bearerTokenOf(c);
		if (bearer && looksLikeApiKey(bearer)) {
			const app = decodeURIComponent(APP_DATA.exec(pathname)?.[2] ?? '');
			const p = await core.apiKeys.principal(bearer, ws, app);
			if (p.apiKey?.readOnly && c.req.method !== 'GET' && c.req.method !== 'HEAD')
				throw new ProblemError('forbidden', 'This key can only read.');
			c.set('principal', p);
			await next();
			return;
		}
		const env = c.req.header('sharable-environment') ?? c.req.query('env') ?? 'production';
		let signedIn = false;
		try {
			await dataApiUser(c, async () => {
				signedIn = true;
			});
		} catch (e) {
			if (!(e instanceof ProblemError) || e.status !== 401) throw e;
			// Never silently downgrade an explicit invalid / wrong-audience / wrong-app Bearer credential to anonymous.
			if (bearer) throw e;
		}
		if (signedIn) {
			const u = c.get('user');
			try {
				c.set('principal', await core.workspaces.principalFor(u.id, ws, env));
			} catch (e) {
				if (!(e instanceof ProblemError) || e.status !== 404) throw e;
				// People outside the workspace only ever see production: sandboxes are for its builders.
				c.set('principal', await core.workspaces.visitorPrincipal(ws, u));
			}
		} else c.set('principal', await core.workspaces.visitorPrincipal(ws));
		await next();
	};
}

/** Resolve the principal for `:ws`; the environment comes from the `Sharable-Environment` header or `?env=`. */
export function requireMember(core: Core): MiddlewareHandler<Env> {
	return async (c, next) => {
		const ws = c.req.param('ws');
		if (!ws) throw new ProblemError('notFound', 'No workspace in the path.');
		const env = c.req.header('sharable-environment') ?? c.req.query('env') ?? 'production';
		c.set('principal', await core.workspaces.principalFor(c.get('user').id, ws, env));
		await next();
	};
}

const MAX_JSON_BODY = 2 * 1024 * 1024; // 2 MiB

export async function jsonBody(c: Context, maxBytes = MAX_JSON_BODY): Promise<Record<string, unknown>> {
	const ct = c.req.header('content-type');
	const len = Number(c.req.header('content-length') ?? 0);
	if (len > maxBytes) throw new ProblemError('badRequest', 'Request body is too large.');
	const text = await c.req.text();
	if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new ProblemError('badRequest', 'Request body is too large.');
	if (!text.trim()) return {};
	if (ct && !ct.toLowerCase().split(';')[0]?.trim().endsWith('json'))
		throw new ProblemError('badRequest', 'Content-Type must be application/json.');
	const body = JSON.parse(text);
	if (!body || typeof body !== 'object' || Array.isArray(body))
		throw new ProblemError('badRequest', 'Send a JSON object.');
	return body;
}
