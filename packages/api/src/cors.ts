/**
 * Strict, per-app CORS middleware for external SPA frontends (Lovable, v0, Bolt, Cursor, Vercel, etc.).
 *
 * Covers:
 * - `/api/w/:ws/apps/:app/v1/*` (validates `Origin` against that specific app's `api.allowedOrigins`)
 * - `/api/me` and `/api/auth/oauth2/*` (validates `Origin` against trusted origins or any app's `api.allowedOrigins`)
 * - `/.well-known/oauth-*` and `/.well-known/openid-configuration*` (public OAuth discovery metadata)
 */
import type { Core } from '@sharablework/core';
import { isOriginAllowed } from '@sharablework/metadata';
import type { MiddlewareHandler } from 'hono';
import type { authUrls } from './auth.ts';
import type { Env } from './context.ts';

const ALLOW_METHODS = 'GET, POST, PATCH, PUT, DELETE, OPTIONS';
const ALLOW_HEADERS = 'Authorization, Content-Type, If-Match, Sharable-Contract';
const EXPOSE_HEADERS = 'ETag, Deprecation, Sunset';

const APP_DATA_API_PATH = /^\/api\/w\/([^/]+)\/apps\/([^/]+)\/v1(\/|$)/;
const APP_PREVIEW_API_PATH = /^\/api\/w\/([^/]+)\/apps\/([^/]+)\/preview\/v1(\/|$)/;

function extractAllowedOrigins(appBody: unknown): string[] {
	if (!appBody || typeof appBody !== 'object') return [];
	const api = (appBody as { api?: { enabled?: boolean; allowedOrigins?: unknown } }).api;
	if (!api || api.enabled === false) return [];
	if (!Array.isArray(api.allowedOrigins)) return [];
	return api.allowedOrigins.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

async function allowedOriginsForApp(
	core: Core,
	wsParam: string,
	appParam: string,
	draftOnly: boolean,
): Promise<string[]> {
	return core.db.systemRead('cors-app-origins').run(async (tx) => {
		const wsRow = await tx
			.selectFrom('workspaces')
			.select('id')
			.where((eb) => eb.or([eb('id', '=', wsParam), eb('slug', '=', wsParam)]))
			.executeTakeFirst();
		if (!wsRow) return [];

		const defRow = await tx
			.selectFrom('definitions')
			.select(['id', 'body'])
			.where('workspace_id', '=', wsRow.id)
			.where('kind', '=', 'app')
			.where('name', '=', appParam)
			.where('archived_at', 'is', null)
			.executeTakeFirst();
		if (!defRow) return [];

		if (!draftOnly) {
			const liveRow = await tx
				.selectFrom('app_live')
				.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
				.select('app_versions.app as app')
				.where('app_live.workspace_id', '=', wsRow.id)
				.where('app_live.app_id', '=', defRow.id)
				.executeTakeFirst();
			if (liveRow) return extractAllowedOrigins(liveRow.app);
		}
		return extractAllowedOrigins(defRow.body);
	});
}

async function allConfiguredAppOrigins(core: Core): Promise<string[]> {
	return core.db.systemRead('cors-all-app-origins').run(async (tx) => {
		const out = new Set<string>();
		const [defs, lives] = await Promise.all([
			tx.selectFrom('definitions').select('body').where('kind', '=', 'app').where('archived_at', 'is', null).execute(),
			tx
				.selectFrom('app_live')
				.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
				.select('app_versions.app as app')
				.execute(),
		]);
		for (const row of defs) for (const o of extractAllowedOrigins(row.body)) out.add(o);
		for (const row of lives) for (const o of extractAllowedOrigins(row.app)) out.add(o);
		return [...out];
	});
}

function appendVaryOrigin(headers: Headers): void {
	const existing = headers.get('vary');
	if (!existing) {
		headers.set('vary', 'Origin');
		return;
	}
	const parts = existing.split(',').map((s) => s.trim().toLowerCase());
	if (!parts.includes('origin')) headers.set('vary', `${existing}, Origin`);
}

function applyCorsHeaders(headers: Headers, origin: string, preflight: boolean): void {
	headers.set('access-control-allow-origin', origin);
	appendVaryOrigin(headers);
	headers.set('access-control-expose-headers', EXPOSE_HEADERS);
	if (preflight) {
		headers.set('access-control-allow-methods', ALLOW_METHODS);
		headers.set('access-control-allow-headers', ALLOW_HEADERS);
		headers.set('access-control-max-age', '600');
	}
}

export function externalFrontendCors(core: Core, urls: ReturnType<typeof authUrls>): MiddlewareHandler<Env> {
	const trusted = [new URL(urls.web).origin, new URL(urls.api).origin];

	return async (c, next) => {
		const path = c.req.path;
		const appDataMatch = APP_DATA_API_PATH.exec(path);
		const appPreviewMatch = APP_PREVIEW_API_PATH.exec(path);
		const isMeOrOAuth = path === '/api/me' || path.startsWith('/api/auth/oauth2/');
		const isWellKnownOAuth =
			path.startsWith('/.well-known/oauth-') ||
			path.startsWith('/.well-known/openid-configuration') ||
			path === '/api/auth/.well-known/openid-configuration';

		if (!appDataMatch && !appPreviewMatch && !isMeOrOAuth && !isWellKnownOAuth) {
			return next();
		}

		const origin = c.req.header('origin');
		const isPreflight = c.req.method.toUpperCase() === 'OPTIONS';

		if (!origin) {
			if (isPreflight) return c.body(null, 204);
			return next();
		}

		let allowed = false;
		if (isWellKnownOAuth) {
			allowed = true;
		} else if (isOriginAllowed(origin, trusted)) {
			allowed = true;
		} else if (appDataMatch || appPreviewMatch) {
			const match = (appDataMatch ?? appPreviewMatch)!;
			const wsParam = decodeURIComponent(match[1] ?? '');
			const appParam = decodeURIComponent(match[2] ?? '');
			const patterns = await allowedOriginsForApp(core, wsParam, appParam, Boolean(appPreviewMatch));
			allowed = isOriginAllowed(origin, patterns);
		} else if (isMeOrOAuth) {
			const patterns = await allConfiguredAppOrigins(core);
			allowed = isOriginAllowed(origin, patterns);
		}

		if (isPreflight) {
			if (!allowed) {
				return new Response(null, { status: 403, headers: { vary: 'Origin' } });
			}
			const headers = new Headers();
			applyCorsHeaders(headers, origin, true);
			return new Response(null, { status: 204, headers });
		}

		await next();
		if (allowed) {
			applyCorsHeaders(c.res.headers, origin, false);
		} else {
			appendVaryOrigin(c.res.headers);
		}
	};
}
