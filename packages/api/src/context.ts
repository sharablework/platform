/** Request context: the signed-in user and, under /w/:ws, the principal (built only here, §11.3). */
import { type Core, type DataTokenClaims, looksLikeApiKey, type RecordPrincipal } from '@sharablework/core';
import { ProblemError } from '@sharablework/metadata';
import type { Context, MiddlewareHandler } from 'hono';
import type { Auth } from './auth.ts';
import { type LinkSession, linkAllows, readLinkSession } from './link-session.ts';

export interface SessionUser {
	id: string;
	name: string;
	email: string;
	createdAt?: string;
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

export function requireUser(auth: Auth): MiddlewareHandler<Env> {
	return async (c, next) => {
		const session = await auth.api.getSession({ headers: c.req.raw.headers });
		if (session?.user) {
			const rawCreatedAt = (session.user as { createdAt?: Date | string }).createdAt;
			const createdAt =
				rawCreatedAt instanceof Date
					? rawCreatedAt.toISOString()
					: typeof rawCreatedAt === 'string'
						? rawCreatedAt
						: undefined;
			c.set('user', {
				id: session.user.id,
				name: session.user.name,
				email: session.user.email,
				...(createdAt ? { createdAt } : {}),
			});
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
		throw new ProblemError('unauthorized', 'Sign in to continue.');
	};
}

/** App data routes, which people outside the workspace may reach when the app's audience lets them (§12.4). */
const APP_DATA = /^\/api\/w\/[^/]+\/apps\/([^/]+)\/v1(\/|$)/;

/**
 * The workspace's routes: members as usual. On an app's data routes (`/apps/:app/v1/…`, not the preview), anyone
 * else gets a visitor principal (a signed-in guest, or anonymous); the app's audience then decides (§12.4).
 */
export function requireMemberOrVisitor(core: Core, auth: Auth): MiddlewareHandler<Env> {
	const user = requireUser(auth);
	const member = requireMember(core);
	return async (c, next) => {
		if (!APP_DATA.test(new URL(c.req.url).pathname)) {
			await user(c, async () => {
				await member(c, next);
			});
			return;
		}
		const ws = c.req.param('ws') ?? '';
		// A data API key (§14.2): its owner, in its app, in production.
		const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
		if (bearer && looksLikeApiKey(bearer)) {
			const app = decodeURIComponent(APP_DATA.exec(new URL(c.req.url).pathname)?.[1] ?? '');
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
			await user(c, async () => {
				signedIn = true;
			});
		} catch (e) {
			if (!(e instanceof ProblemError) || e.status !== 401) throw e;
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
