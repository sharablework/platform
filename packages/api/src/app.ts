/**
 * The HTTP surface (§14):
 *
 * - `/api/auth/*`                                Better Auth (cookies for the web app, bearer tokens for the API)
 * - `/api/me`                                    the signed-in user and their workspaces
 * - `/api/admin/v1/w/:ws/…`                      Admin API: definitions, members, environments, records (builders)
 * - `/api/w/:ws/apps`                            apps the person can open
 * - `/api/w/:ws/apps/:app/v1/…`                  Data API of one app: runtime model, OpenAPI, record CRUD
 */

import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider';
import {
	adminRequestMessage,
	applyRebind,
	appRealtimeTopic,
	assertKind,
	type Core,
	EVENT_TYPES,
	planRebind,
	userRealtimeTopic,
} from '@sharablework/core';
import {
	canBuild,
	DEFAULT_POLICY_PACK,
	type DefinitionKind,
	defaultRedirectUrisForOrigins,
	type Filter,
	isProblemError,
	isValidAllowedOrigin,
	ProblemError,
	type SortSpec,
	type TableDef,
	WORKSPACE_ROLES,
	type WorkspaceRole,
} from '@sharablework/metadata';
import { createSlackExtension, type SlackExtensionConfig } from '@sharablework/slack';
import { type Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { suggestFormula } from './ai-formula.ts';
import { Assistant, type AssistantEvent } from './assistant.ts';
import { type Auth, authUrls, captureSignInLink, ensureAppSpaOAuthClient } from './auth.ts';
import {
	assertCanAddMember,
	assertCanConnect,
	assertCanCreateApp,
	assertCanSetMemberRole,
	assertFeatureAllowed,
	type BillingConfig,
	BillingService,
	billingConfigFromEnv,
	getWorkspaceEntitlements,
	mountStripeWebhookRoute,
	mountWorkspaceBillingRoutes,
} from './billing/index.ts';
import { FAKE_AIRTABLE_PATH, FAKE_GOOGLE_PATH, FAKE_SALESFORCE_PATH } from './connectors.ts';
import { type Env, jsonBody, requireMember, requireMemberOrVisitor, requireUser } from './context.ts';
import { externalFrontendCors } from './cors.ts';
import { type FeedbackOpsConfig, opsFeedbackRoutes, workspaceFeedbackRoutes } from './feedback-routes.ts';
import { functionAiRoute, functionFetchRoute, functionFilesRoute, functionRoutes } from './function-routes.ts';
import { identityAdminRoutes, scimRoutes } from './identity-routes.ts';
import { clearLinkCookie, LINK_SESSION_SECONDS, linkCookie } from './link-session.ts';
import { mountMcp } from './mcp/http.ts';
import { adminMigrateRoutes, publicMigrateRoutes } from './migrate-routes.ts';
import { openApiFor } from './openapi.ts';
import { onError } from './problem.ts';
import { clientIp, DEFAULT_RATE_LIMITS, type RateLimits, rateLimit } from './rate-limit.ts';
import { recordRoutes } from './records-routes.ts';
import { extractSignupContextFromRequest, type SignupContextTracker } from './signup-notify.ts';
import { versionRoutes } from './versions-routes.ts';

/** URL segments of definition kinds. */
export const KIND_PATHS: Record<string, DefinitionKind> = {
	tables: 'table',
	'record-types': 'recordType',
	views: 'view',
	queries: 'query',
	pages: 'page',
	functions: 'function',
	pipelines: 'pipeline',
	components: 'component',
	connectors: 'connector',
	apps: 'app',
};

/**
 * Public forms: at most 10 submissions a minute per app and address, per API task. WAF rate rules in front of the
 * cell are the first line (§11.5); this stops a single client flooding a form that slips past them.
 */
const formHits = new Map<string, number[]>();
const MAX_FORM_BUCKETS = 10_000;
function formLimit(key: string, perMinute = 10): void {
	const now = Date.now();
	const recent = (formHits.get(key) ?? []).filter((t) => now - t < 60_000);
	if (recent.length >= perMinute)
		throw new ProblemError('tooManyRequests', 'Too many submissions from here. Try again in a minute.');
	recent.push(now);
	// Refresh insertion order for bounded LRU eviction (never wipe all buckets at once).
	formHits.delete(key);
	if (formHits.size >= MAX_FORM_BUCKETS) {
		const oldest = formHits.keys().next().value;
		if (oldest !== undefined) formHits.delete(oldest);
	}
	formHits.set(key, recent);
}

const SAFE_FN_CONTENT_TYPES = new Set(['application/json', 'text/plain', 'text/csv']);
const MAX_PAGE_FILE_BYTES = 6 * 1024 * 1024;
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_FN_BODY_BYTES = 1_000_000;

/** Link-preview bots (Slack, Twitter, etc.) that prefetch URLs without a human clicking; never burn one-time tokens. */
const LINK_PREVIEW_BOT = /Slackbot-LinkExpanding|Slack-ImgProxy|Twitterbot|facebookexternalhit|LinkedInBot|Discordbot/i;

export type AppSlackMount = Omit<
	SlackExtensionConfig,
	'sharableApiUrl' | 'sharableWebUrl' | 'extensionBaseUrl' | 'sharableFetch'
> & {
	extensionBaseUrl?: string;
	sharableFetch?: SlackExtensionConfig['sharableFetch'];
};

export function createApp(
	core: Core,
	auth: Auth,
	urls = authUrls(),
	opts: {
		rateLimits?: RateLimits | false;
		slack?: AppSlackMount;
		billing?: BillingConfig;
		ops?: FeedbackOpsConfig;
		openaiAppsChallenge?: string;
		signupContext?: SignupContextTracker;
	} = {},
): Hono<Env> {
	const app = new Hono<Env>();
	const billing = new BillingService(core, urls.web, opts.billing ?? billingConfigFromEnv(process.env));
	app.onError(onError);
	app.notFound((c) => onError(new ProblemError('notFound', `Nothing at ${c.req.method} ${c.req.path}.`), c));
	const trustedOrigins = new Set([new URL(urls.web).origin, new URL(urls.api).origin]);
	// Per-app CORS for external SPA frontends (`/api/w/:ws/apps/:app/v1/*`, `/api/me`, `/api/auth/oauth2/*`).
	app.use('*', externalFrontendCors(core, urls));
	// Security headers & CSRF origin guard for cookie-authenticated mutating API requests.
	app.use('/api/*', async (c, next) => {
		const method = c.req.method.toUpperCase();
		const path = c.req.path;
		if (
			method !== 'GET' &&
			method !== 'HEAD' &&
			method !== 'OPTIONS' &&
			!path.startsWith('/api/auth/') &&
			!path.startsWith('/api/scim/') &&
			!path.startsWith('/api/fn/') &&
			!path.startsWith('/api/webhooks/') &&
			!c.req.header('authorization') &&
			c.req.header('cookie')
		) {
			const sfs = c.req.header('sec-fetch-site');
			if (sfs && sfs !== 'same-origin' && sfs !== 'none')
				throw new ProblemError('forbidden', 'Cross-site request blocked.');
			const origin = c.req.header('origin');
			if (origin && !trustedOrigins.has(origin)) throw new ProblemError('forbidden', 'Cross-origin request blocked.');
			if (!origin && !sfs) {
				const ref = c.req.header('referer');
				if (ref) {
					let refOrigin = '';
					try {
						refOrigin = new URL(ref).origin;
					} catch {
						refOrigin = '';
					}
					if (!trustedOrigins.has(refOrigin)) throw new ProblemError('forbidden', 'Cross-origin request blocked.');
				}
			}
		}
		await next();
		if (!c.res.headers.has('x-content-type-options')) c.res.headers.set('x-content-type-options', 'nosniff');
	});
	// Structural API/MCP latency & status observer (ADR 0002): never inspects headers, queries or payloads.
	app.use('*', async (c, next) => {
		const path = c.req.path;
		if (path === '/api/health' || !(path.startsWith('/api/') || path.startsWith('/mcp'))) return next();
		const t0 = performance.now();
		await next();
		const surface = path.startsWith('/api/admin/')
			? 'admin_api'
			: path.startsWith('/mcp/w/')
				? 'app_mcp'
				: path.startsWith('/mcp')
					? 'builder_mcp'
					: 'data_api';
		core.telemetry.observeApiRequest({ surface, status: c.res.status, durationMs: performance.now() - t0 });
	});
	if (opts.rateLimits !== false) {
		app.use(
			'*',
			rateLimit(opts.rateLimits ?? DEFAULT_RATE_LIMITS, Date.now, (obs) => core.telemetry.observeRateLimit(obs)),
		);
	}

	app.get('/api/health', (c) => c.json({ ok: true }));
	// Customer site domains (§15.2): which app a domain serves, for the web app before anyone signs in.
	app.get('/api/sites/resolve', async (c) => {
		const site = await core.sites.resolve(c.req.query('host') ?? '');
		if (!site) throw new ProblemError('notFound', 'No site here.');
		return c.json(site, 200, { 'cache-control': 'public, max-age=60' });
	});
	// SCIM 2.0 for identity providers, with a workspace's SCIM token (§11.1).
	app.route('/api/scim/v2', scimRoutes(core, urls));
	// Stripe platform billing webhooks (raw body signature verification before JSON parsing).
	mountStripeWebhookRoute(app, billing);

	// Connections (§4.4): the vendor sends the person back here after they sign in. The state names the workspace
	// and person; it is single-use and expires in minutes.
	const connectionCallback = `${urls.api}/api/connections/callback`;
	// Locally only: the emails the outbox kept (§11.6.4), to follow invitations and sign-in links without a mail server.
	// Never in the cloud, where the outbox stands in for an unconfigured SES: it holds links that sign people in.
	const outbox = core.host.mail as { messages?: unknown[] } | undefined;
	if (core.host.name === 'local' && process.env.SHARABLE_HOST !== 'cloud' && Array.isArray(outbox?.messages))
		app.get('/api/dev/outbox', (c) =>
			c.json({ items: [...(outbox.messages as unknown[])].reverse() }, 200, { 'cache-control': 'no-store' }),
		);
	// Locally (SHARABLE_FAKE_GITHUB=1): the fake GitHub's install page agrees at once.
	if (process.env.SHARABLE_FAKE_GITHUB === '1' && process.env.SHARABLE_HOST !== 'cloud')
		app.get('/api/dev/fake-github/apps/:slug/installations/new', (c) =>
			c.redirect(
				`/api/github/callback?installation_id=4242&setup_action=install&state=${encodeURIComponent(c.req.query('state') ?? '')}`,
			),
		);
	// Page images: public content, served by hash once registered (never other blobs).
	app.get('/api/w/:ws/page-files/:hash', async (c) => {
		const f = await core.pageFiles.read(c.req.param('ws'), c.req.param('hash'));
		if (!f) throw new ProblemError('notFound', 'There is no such image.');
		return c.body(f.bytes as never, 200, {
			'content-type': f.contentType,
			'cache-control': 'public, max-age=31536000, immutable',
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'",
		});
	});
	// GitHub's "Setup URL" after installing the Sharable App (§8.6): keep the installation, back to the Studio.
	app.get('/api/github/callback', async (c) => {
		const installation = c.req.query('installation_id') ?? '';
		const state = c.req.query('state') ?? '';
		const code = c.req.query('code') ?? undefined;
		try {
			const session = await auth.api.getSession({ headers: c.req.raw.headers });
			if ((process.env.NODE_ENV === 'production' || process.env.SHARABLE_HOST === 'cloud') && !session?.user)
				throw new ProblemError('unauthorized', 'Sign in before completing GitHub installation.');
			const r = await core.github.finishInstall(state, installation, {
				...(code ? { code } : {}),
				...(session?.user ? { userId: session.user.id } : {}),
			});
			return c.redirect(`${urls.web}${r.returnTo}${r.returnTo.includes('?') ? '&' : '?'}github=connected`);
		} catch (e) {
			const message = isProblemError(e) ? (e.problem.detail ?? e.problem.title) : 'Connecting GitHub failed.';
			return c.redirect(`${urls.web}/?githubError=${encodeURIComponent(message)}`);
		}
	});
	app.get('/api/connections/callback', async (c) => {
		const back = (path: string, query: Record<string, string>) =>
			c.redirect(
				`${urls.web}${path.startsWith('/') ? path : '/'}${path.includes('?') ? '&' : '?'}${new URLSearchParams(query)}`,
			);
		const state = c.req.query('state') ?? '';
		// An error lands back where the person started, so they see it there.
		const returnTo = (await core.connections.returnTo(state)) ?? '/';
		const error = c.req.query('error_description') ?? c.req.query('error');
		if (error) {
			// The system only lets apps its admin approved connect (§10.9): offer to ask the admin instead.
			const blocked = await core.connections.blocked(state, `${c.req.query('error') ?? ''} ${error}`);
			if (blocked) return back(returnTo, { adminNeeded: blocked.connector });
			return back(returnTo, { connectError: error });
		}
		try {
			const r = await core.connections.finish(state, c.req.query('code') ?? '', connectionCallback);
			// Kick off any `perUser` synced streams matching this newly connected connector right away.
			await core.streams
				.startedForConnection(
					{
						workspaceId: r.workspaceId,
						environment: r.environment,
						memberId: r.memberId,
						workspaceRole: 'member',
						appRoles: [],
						actor: 'user',
					},
					r.connector,
					r.connectionName,
				)
				.catch(() => undefined);
			return back(r.returnTo, { connected: r.connection });
		} catch (e) {
			return back(returnTo, {
				connectError: isProblemError(e) ? (e.problem.detail ?? e.problem.title) : 'Connecting failed.',
			});
		}
	});
	// Locally, the fake Google's and Airtable's sign-in pages agree at once too.
	const fakeGoogleOn =
		(process.env.SHARABLE_FAKE_GOOGLE_SHEETS === '1' ||
			process.env.SHARABLE_FAKE_GOOGLE_GMAIL === '1' ||
			process.env.SHARABLE_FAKE_GOOGLE_MEET === '1') &&
		process.env.SHARABLE_HOST !== 'cloud';
	for (const [enabled, path] of [
		[fakeGoogleOn, `${FAKE_GOOGLE_PATH}/o/oauth2/v2/auth`],
		[
			process.env.SHARABLE_FAKE_AIRTABLE === '1' && process.env.SHARABLE_HOST !== 'cloud',
			`${FAKE_AIRTABLE_PATH}/oauth2/v1/authorize`,
		],
	] as const)
		if (enabled)
			app.get(path, (c) => {
				const to = new URL(c.req.query('redirect_uri') ?? '');
				if (to.origin !== new URL(urls.api).origin) throw new ProblemError('badRequest', 'Unknown redirect.');
				to.searchParams.set('code', 'good-code');
				to.searchParams.set('state', c.req.query('state') ?? '');
				return c.redirect(to.toString());
			});
	// Locally, the fake Salesforce's sign-in page agrees at once (SHARABLE_FAKE_SALESFORCE=1).
	if (process.env.SHARABLE_FAKE_SALESFORCE === '1' && process.env.SHARABLE_HOST !== 'cloud')
		app.get(`${FAKE_SALESFORCE_PATH}/services/oauth2/authorize`, (c) => {
			const to = new URL(c.req.query('redirect_uri') ?? '');
			if (to.origin !== new URL(urls.api).origin) throw new ProblemError('badRequest', 'Unknown redirect.');
			to.searchParams.set('code', 'good-code');
			to.searchParams.set('state', c.req.query('state') ?? '');
			return c.redirect(to.toString());
		});
	// OAuth discovery for MCP clients (RFC 9728, RFC 8414, OIDC), at the root where clients look for it.
	const asMetadata = oauthProviderAuthServerMetadata(auth as never);
	const oidcMetadata = oauthProviderOpenIdConfigMetadata(auth as never);
	const prmHandler = async (c: Context<Env>) => {
		const url = new URL(c.req.url);
		// Exact-match RFC 9728 metadata for the Builder MCP endpoint (`resource` matches the full URL).
		if (url.pathname === '/.well-known/oauth-protected-resource/mcp/builder') {
			const baseUrl = new URL('/.well-known/oauth-protected-resource/mcp', url);
			const baseRes = await auth.handler(new Request(baseUrl, { method: 'GET', headers: c.req.raw.headers }));
			if (baseRes.ok) {
				const meta = (await baseRes.json()) as Record<string, unknown>;
				return c.json({ ...meta, resource: urls.mcpBuilderResource }, 200, {
					'cache-control': 'public, max-age=15, stale-while-revalidate=15, stale-if-error=86400',
				});
			}
			return baseRes;
		}
		const res = await auth.handler(c.req.raw);
		if (res.status !== 404) return res;
		// Other MCP subpath probes (e.g. `/mcp/w/:ws/apps/:app`) share the canonical `/mcp` resource metadata.
		if (url.pathname.startsWith('/.well-known/oauth-protected-resource/mcp/')) {
			url.pathname = '/.well-known/oauth-protected-resource/mcp';
			return auth.handler(new Request(url, { method: c.req.method, headers: c.req.raw.headers }));
		}
		return res;
	};
	app.get('/.well-known/oauth-protected-resource', (c) => auth.handler(c.req.raw));
	app.get('/.well-known/oauth-protected-resource/*', prmHandler);
	app.get('/.well-known/oauth-authorization-server', (c) => asMetadata(c.req.raw));
	app.get('/.well-known/oauth-authorization-server/*', (c) => asMetadata(c.req.raw));
	app.get('/.well-known/openid-configuration', (c) => oidcMetadata(c.req.raw));
	app.get('/.well-known/openid-configuration/*', (c) => oidcMetadata(c.req.raw));
	app.get('/api/auth/.well-known/openid-configuration', (c) => oidcMetadata(c.req.raw));
	// Domain verification challenge for OpenAI ChatGPT & Codex plugin directory submissions.
	app.get('/.well-known/openai-apps-challenge', (c) => {
		const token = (opts.openaiAppsChallenge ?? process.env.OPENAI_APPS_CHALLENGE ?? '').trim();
		if (!token) throw new ProblemError('notFound', 'OpenAI apps domain verification challenge is not configured.');
		return c.text(token, 200, { 'cache-control': 'no-store' });
	});
	// Clear any one-time link session cookie alongside Better Auth's session cookies on sign-out.
	app.post('/api/auth/sign-out', async (c) => {
		const res = await auth.handler(c.req.raw);
		if (!res.ok) return res;
		const headers = new Headers(res.headers);
		headers.append('set-cookie', clearLinkCookie(urls.web));
		return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
	});
	app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
		if (!opts.signupContext) return auth.handler(c.req.raw);
		const ctx = extractSignupContextFromRequest(c.req.raw, c.req.path);
		if (
			c.req.method === 'POST' &&
			(c.req.path === '/api/auth/sign-in/magic-link' || c.req.path === '/api/auth/email-otp/send-verification-otp')
		) {
			try {
				const body = (await c.req.raw.clone().json()) as { email?: unknown };
				if (typeof body?.email === 'string' && body.email.includes('@')) {
					opts.signupContext.rememberForEmail(body.email, ctx);
				}
			} catch {
				// Non-JSON body; let Better Auth handle validation.
			}
		}
		return opts.signupContext.run(ctx, () => auth.handler(c.req.raw));
	});

	const user = requireUser(auth, { urls });
	const dataApiMeUser = requireUser(auth, { urls, allowDataApiJwt: true });
	const member = requireMember(core);
	/** Who an invitation is from: the member's name in the workspace, and their address to reply to. */
	const sharer = (c: Context<Env>) => ({
		name: c.get('principal').displayName || c.get('user').name || c.get('user').email,
		email: c.get('user').email,
	});

	app.get('/api/me', dataApiMeUser, async (c) => {
		const u = c.get('user');
		const link = c.get('link');
		const workspaces = (await core.workspaces.listForUser(u.id)).filter((w) => !link || w.id === link.workspaceId);
		return c.json(
			{ user: u, workspaces, ...(link ? { link: { app: link.app, workspace: link.workspaceSlug } } : {}) },
			200,
			{ 'cache-control': 'no-store' },
		);
	});

	// One-time sign-in links (§10.8): use the token once, start a link session for its app, go to the target.
	// Ignore HEAD requests and link-preview bots (Slack, etc.) so unfurl prefetches never consume a one-time token.
	app.on(['GET', 'HEAD'], '/api/link', async (c) => {
		const headers = { 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
		if (c.req.method === 'HEAD' || LINK_PREVIEW_BOT.test(c.req.header('user-agent') ?? '')) {
			return c.html(
				'<!doctype html><html><head><title>Sharable</title><meta property="og:title" content="Sharable App" /><meta property="og:description" content="Open this link in your browser to sign in to Sharable." /></head><body></body></html>',
				200,
				headers,
			);
		}
		const token = c.req.query('t');
		try {
			if (!token) throw new ProblemError('unauthorized', 'This link is incomplete.');
			const r = await core.links.redeem(token);
			const u = await core.workspaces.userById(r.userId);
			const ws = r.path.split('/')[2] ?? '';
			const session = {
				userId: r.userId,
				name: u?.name ?? '',
				email: u?.email ?? '',
				workspaceId: r.workspaceId,
				workspaceSlug: ws,
				app: r.appSlug,
				exp: Date.now() + LINK_SESSION_SECONDS * 1000,
			};
			return c.body(null, 302, { ...headers, location: r.path, 'set-cookie': linkCookie(session, urls.web) });
		} catch {
			// Expired or used: behave like the plain URL, which asks for sign-in if needed.
			return c.body(null, 302, { ...headers, location: '/' });
		}
	});
	app.post('/api/link', async (c) => {
		const headers = { 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
		const body = await jsonBody(c);
		const token = String(body.token ?? '');
		if (!token) throw new ProblemError('unauthorized', 'This link is incomplete.');
		const r = await core.links.redeem(token);
		const u = await core.workspaces.userById(r.userId);
		const ws = r.path.split('/')[2] ?? '';
		const session = {
			userId: r.userId,
			name: u?.name ?? '',
			email: u?.email ?? '',
			workspaceId: r.workspaceId,
			workspaceSlug: ws,
			app: r.appSlug,
			exp: Date.now() + LINK_SESSION_SECONDS * 1000,
		};
		return c.json({ path: r.path }, 200, { ...headers, 'set-cookie': linkCookie(session, urls.web) });
	});

	// Invitations (§11.6.4). Tokens travel in bodies, never in addresses the server logs.
	app.post('/api/invites/info', async (c) => {
		const body = await jsonBody(c);
		return c.json(await core.sharing.inviteInfo(String(body.token ?? '')), 200, { 'cache-control': 'no-store' });
	});
	app.post('/api/invites/accept', async (c) => {
		const body = await jsonBody(c);
		const token = String(body.token ?? '');
		const session = await auth.api.getSession({ headers: c.req.raw.headers });
		if (session?.user)
			return c.json(
				await core.sharing.acceptInvite(token, {
					id: session.user.id,
					email: session.user.email,
					name: session.user.name,
				}),
			);
		const info = await core.sharing.inviteInfo(token);
		if (info.state !== 'valid' || !info.email)
			throw new ProblemError('gone', 'This invitation link has expired or was already used.');
		// Someone with an account, or whose company signs them in, signs in first: an invitation never opens an
		// existing account on its own.
		if (info.sso) return c.json({ signIn: 'sso', email: info.email });
		if (info.hasAccount) return c.json({ signIn: 'account', email: info.email });
		const name = String(body.name ?? '')
			.replace(/[\r\n]+/g, ' ')
			.trim()
			.slice(0, 80);
		if (!name) throw new ProblemError('validation', 'Type your name.');
		// A new person: a sign-in link made here and handed straight back, which creates their account (D49). The
		// invitation page then uses the invitation, signed in.
		// The plugin's endpoints aren't in the inferred type (the options are built as plain BetterAuthOptions).
		const api = auth.api as unknown as {
			signInMagicLink(a: { body: Record<string, string>; headers: Headers }): Promise<unknown>;
		};
		if (opts.signupContext && info.email) {
			const inviteCtx = extractSignupContextFromRequest(c.req.raw, c.req.path);
			opts.signupContext.rememberForEmail(info.email, {
				...inviteCtx,
				method: 'invite',
				invitedTo: {
					workspace: info.workspace ?? '',
					...(info.app ? { app: info.app } : {}),
					...(info.from ? { from: info.from } : {}),
				},
			});
		}
		const url = await captureSignInLink(() =>
			api.signInMagicLink({
				body: { email: info.email as string, name, callbackURL: `${urls.web}/invite` },
				headers: c.req.raw.headers,
			}),
		);
		if (!url) throw new ProblemError('unavailable', "Couldn't sign you in. Try the link again.");
		return c.json({ signIn: 'link', url });
	});
	app.post('/api/invites/resend', async (c) => {
		const body = await jsonBody(c);
		await core.sharing.resendInvite(String(body.token ?? ''), urls.web);
		return c.json({ ok: true });
	});
	// Requests for access (§11.6.6): someone signed in who followed a link to an app they can't open.
	app.get('/api/access-requests/:ws/:app', user, async (c) => {
		const ctx = await core.sharing.requestContext(c.get('user'), c.req.param('ws'), c.req.param('app'));
		if (!ctx) throw new ProblemError('notFound', "This link doesn't open anything you can see.");
		return c.json(ctx);
	});
	app.post('/api/access-requests/:ws/:app', user, async (c) => {
		const body = await jsonBody(c);
		await core.sharing.requestAccess(
			c.get('user'),
			c.req.param('ws'),
			c.req.param('app'),
			{
				...(typeof body.path === 'string' ? { path: body.path } : {}),
				...(typeof body.note === 'string' ? { note: body.note } : {}),
				...(typeof body.from === 'string' ? { from: body.from } : {}),
				...(typeof body.level === 'string' ? { level: body.level } : {}),
			},
			urls.web,
		);
		return c.json({ ok: true }, 201);
	});

	// The bell (§11.6.7): a signed-in person's notifications in a workspace, members and guests outside it alike.
	app.get('/api/notifications/:ws', user, async (c) =>
		c.json(await core.notifications.list(c.get('user').id, c.req.param('ws')), 200, { 'cache-control': 'no-store' }),
	);
	app.post('/api/notifications/:ws/read', user, async (c) => {
		const body = await jsonBody(c);
		const ids = body.all === true ? 'all' : Array.isArray(body.ids) ? body.ids.map(String) : [];
		await core.notifications.markRead(c.get('user').id, c.req.param('ws'), ids);
		return c.body(null, 204);
	});
	// Live notifications SSE stream (Phase 11b): pushes instant notification signals to the signed-in person.
	app.get('/api/notifications/:ws/stream', user, async (c) => {
		const realtime = core.host.realtime;
		if (!realtime) throw new ProblemError('unavailable', 'Live streams are not enabled on this server.');
		const wsParam = c.req.param('ws');
		const wsRow = await core.db.systemRead('ws-stream').run((tx) =>
			tx
				.selectFrom('workspaces')
				.select('id')
				.where((eb) => eb.or([eb('id', '=', wsParam), eb('slug', '=', wsParam)]))
				.executeTakeFirst(),
		);
		if (!wsRow) throw new ProblemError('notFound', `There is no workspace '${wsParam}'.`);
		const topic = userRealtimeTopic(wsRow.id, c.get('user').id);
		return streamSSE(c, async (stream) => {
			await stream.writeSSE({ event: 'ready', data: JSON.stringify({ topic }) });
			let closed = false;
			const unsub = realtime.subscribe(topic, (ev) => {
				if (closed) return;
				void stream.writeSSE({ event: ev.type, data: JSON.stringify(ev.data) }).catch(() => {});
			});
			await new Promise<void>((resolve) => {
				const timer = setInterval(() => {
					if (closed) return;
					void stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => {});
				}, 25_000);
				stream.onAbort(() => {
					closed = true;
					clearInterval(timer);
					unsub();
					resolve();
				});
			});
		});
	});

	app.post('/api/workspaces', user, async (c) => {
		const body = await jsonBody(c);
		const ws = await core.workspaces.createWorkspace(c.get('user'), {
			name: typeof body.name === 'string' ? body.name : undefined,
			timeZone: typeof body.timeZone === 'string' ? body.timeZone : undefined,
		});
		return c.json(ws, 201);
	});

	// Admin API -------------------------------------------------------------------------------------
	const admin = new Hono<Env>();
	admin.use('*', user, member);
	admin.route('/migrations', adminMigrateRoutes(core, auth, urls));

	admin.get('/members', async (c) => c.json({ items: await core.workspaces.members(c.get('principal')) }));
	admin.post('/members', async (c) => {
		const body = await jsonBody(c);
		const email = String(body.email ?? '');
		const role = String(body.role ?? 'member') as WorkspaceRole;
		if (!WORKSPACE_ROLES.includes(role)) throw new ProblemError('validation', `Unknown role '${role}'.`);
		const p = c.get('principal');
		await assertCanAddMember(core.db, p.workspaceId, role, billing.enabled);
		// Someone new gets an invitation by email and joins when they use it (§11.6.4).
		const r = await core.sharing.inviteMember(p, email, role, urls.web, sharer(c));
		return c.json(r.added ?? { invited: r.invited }, 201);
	});
	admin.patch('/members/:id', async (c) => {
		const body = await jsonBody(c);
		const role = String(body.role ?? '') as WorkspaceRole;
		if (!WORKSPACE_ROLES.includes(role)) throw new ProblemError('validation', `Unknown role '${role}'.`);
		const p = c.get('principal');
		await assertCanSetMemberRole(core.db, p.workspaceId, c.req.param('id'), role, billing.enabled);
		return c.json(await core.workspaces.setRole(p, c.req.param('id'), role));
	});
	admin.delete('/members/:id', async (c) => {
		await core.workspaces.removeMember(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Invitations to join that haven't been used yet (§11.6.4).
	admin.get('/member-invites', async (c) => c.json({ items: await core.sharing.memberInvites(c.get('principal')) }));
	admin.delete('/member-invites/:id', async (c) => {
		await core.sharing.revokeMemberInvite(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Collaborating on building an app: its owner, co-builders (`app.editors`) and pending builder invitations.
	admin.get('/apps/:app/builders', async (c) =>
		c.json(await core.sharing.builders(c.get('principal'), c.req.param('app'))),
	);
	admin.post('/apps/:app/builders', async (c) => {
		const body = await jsonBody(c);
		const people = Array.isArray(body.people) ? body.people.map(String) : [];
		return c.json(
			await core.sharing.addBuilders(
				c.get('principal'),
				c.req.param('app'),
				{
					people,
					...(typeof body.note === 'string' ? { note: body.note } : {}),
				},
				urls.web,
				sharer(c),
			),
		);
	});
	admin.delete('/apps/:app/builders/:id', async (c) => {
		await core.sharing.removeBuilder(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Sharing an app with people (§11.6): the access list, live; invitations; requests for access.
	admin.get('/apps/:app/people', async (c) =>
		c.json(await core.sharing.people(c.get('principal'), c.req.param('app'))),
	);
	admin.post('/apps/:app/people', async (c) => {
		const body = await jsonBody(c);
		const people = Array.isArray(body.people) ? body.people.map(String) : [];
		return c.json(
			await core.sharing.share(
				c.get('principal'),
				c.req.param('app'),
				{
					people,
					...(typeof body.level === 'string' ? { level: body.level } : {}),
					...(typeof body.note === 'string' ? { note: body.note } : {}),
					...(typeof body.path === 'string' ? { path: body.path } : {}),
					...(typeof body.title === 'string' ? { title: body.title } : {}),
					silent: body.silent === true,
				},
				urls.web,
				sharer(c),
			),
		);
	});
	admin.patch('/apps/:app/people/:id', async (c) => {
		const body = await jsonBody(c);
		await core.sharing.setLevel(c.get('principal'), c.req.param('app'), c.req.param('id'), String(body.level ?? ''));
		return c.json({ ok: true });
	});
	admin.delete('/apps/:app/people/:id', async (c) => {
		await core.sharing.remove(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.delete('/apps/:app/record-grants/:id', async (c) => {
		await core.sharing.removeRecordGrant(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.get('/apps/:app/access-requests', async (c) =>
		c.json({ items: await core.sharing.requests(c.get('principal'), c.req.param('app')) }),
	);
	// One request, for the page the owner's email opens: Approve or Decline, signed in (§11.6.6).
	admin.get('/access-requests/:id', async (c) =>
		c.json(await core.sharing.request(c.get('principal'), c.req.param('id'))),
	);
	admin.post('/apps/:app/access-requests/:id', async (c) => {
		const body = await jsonBody(c);
		const r = await core.sharing.decide(
			c.get('principal'),
			c.req.param('app'),
			c.req.param('id'),
			{ approve: body.approve === true, ...(typeof body.level === 'string' ? { level: body.level } : {}) },
			urls.web,
		);
		return c.json(r ?? { ok: true });
	});
	admin.get('/settings', async (c) => c.json(await core.workspaces.settings(c.get('principal'))));
	admin.patch('/settings', async (c) => {
		const body = await jsonBody(c);
		const p = c.get('principal');
		const out: Record<string, unknown> = {};
		if (typeof body.name === 'string') Object.assign(out, await core.workspaces.rename(p, body.name));
		if (typeof body.surround === 'string') Object.assign(out, await core.workspaces.setSurround(p, body.surround));
		if (Object.keys(out).length > 0) return c.json(out);
		throw new ProblemError('badRequest', "Send the workspace 'name' or 'surround'.");
	});
	// Data rules (§12.3): what happens to sensitive data where, and how far apps that show it reach.
	admin.get('/data-rules', async (c) => c.json(await core.workspaces.dataRules(c.get('principal'))));
	admin.put('/data-rules', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'dataRulesAndSandboxes', billing.enabled);
		return c.json(await core.workspaces.setDataRules(p, await jsonBody(c)));
	});
	// GitHub sync (§8.6): connect the App, then link apps to repository folders.
	admin.get('/github', async (c) => c.json(await core.github.status(c.get('principal'))));
	admin.post('/github/install', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'githubSync', billing.enabled);
		const body = await jsonBody(c).catch(() => ({}) as Record<string, unknown>);
		const returnTo = typeof body.returnTo === 'string' && body.returnTo.startsWith('/') ? body.returnTo : '/';
		return c.json({ url: await core.github.installUrl(p, returnTo) });
	});
	admin.get('/github/repos', async (c) => c.json({ items: await core.github.repositories(c.get('principal')) }));
	admin.get('/apps/:app/github', async (c) =>
		c.json({ link: await core.github.link(c.get('principal'), c.req.param('app')) }),
	);
	admin.put('/apps/:app/github', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'githubSync', billing.enabled);
		const b = await jsonBody(c);
		if (typeof b.repo !== 'string') throw new ProblemError('badRequest', "Send the 'repo' (owner/name).");
		return c.json({
			link: await core.github.setLink(p, c.req.param('app'), {
				repo: b.repo,
				...(typeof b.branch === 'string' && b.branch ? { branch: b.branch } : {}),
				...(typeof b.folder === 'string' ? { folder: b.folder } : {}),
				...(b.mode === 'pr' || b.mode === 'push' ? { mode: b.mode } : {}),
			}),
		});
	});
	admin.delete('/apps/:app/github', async (c) => {
		await core.github.removeLink(c.get('principal'), c.req.param('app'));
		return c.body(null, 204);
	});
	// Two-way (§8.6): changes made in GitHub come into the draft; clashes wait for a choice per file.
	admin.post('/apps/:app/github/import', async (c) =>
		c.json({ link: await core.github.importNow(c.get('principal'), c.req.param('app')) }),
	);
	admin.post('/apps/:app/github/resolve', async (c) => {
		const body = await jsonBody(c);
		const choices = Object.fromEntries(
			Object.entries((body.choices ?? {}) as Record<string, unknown>).filter(
				(e): e is [string, 'github' | 'sharable'] => e[1] === 'github' || e[1] === 'sharable',
			),
		);
		return c.json({ link: await core.github.resolve(c.get('principal'), c.req.param('app'), choices) });
	});
	admin.post('/apps/:app/github/sync', async (c) =>
		c.json({ link: await core.github.syncNow(c.get('principal'), c.req.param('app')) }),
	);
	// Images for pages (§7.3): the image's bytes as the body; its name in ?name=.
	admin.post('/page-files', async (c) => {
		const len = Number(c.req.header('content-length') ?? 0);
		if (len > MAX_PAGE_FILE_BYTES) throw new ProblemError('badRequest', 'Image exceeds the 6 MB upload limit.');
		const bytes = new Uint8Array(await c.req.arrayBuffer());
		if (bytes.byteLength > MAX_PAGE_FILE_BYTES)
			throw new ProblemError('badRequest', 'Image exceeds the 6 MB upload limit.');
		return c.json(await core.pageFiles.upload(c.get('principal'), bytes, c.req.query('name') ?? 'image'), 201);
	});
	admin.get('/data-map', async (c) =>
		c.json(await core.dataMap.dataMap(c.get('principal'), { all: c.req.query('all') === 'true' })),
	);
	admin.get('/activity', async (c) =>
		c.json(
			await core.dataMap.activity(c.get('principal'), {
				action: c.req.query('action'),
				before: c.req.query('before'),
				limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
			}),
		),
	);
	admin.post('/data-rules/reset', async (c) =>
		c.json(await core.workspaces.setDataRules(c.get('principal'), DEFAULT_POLICY_PACK)),
	);
	// The builders' model of every data type (Studio renders records with it).
	admin.get('/_runtime', async (c) => c.json(await core.apps.runtime(c.get('principal'))));

	// Records on the draft, for builders (Studio data grid): `/records/:recordType…`.
	admin.route(
		'/records',
		recordRoutes(core, () => ({ channel: 'ui', origin: 'studio' })),
	);
	versionRoutes(admin, core);

	// Start from a spreadsheet (§10.9): upload a CSV or XLSX (multipart `file`), see what Sharable inferred.
	admin.post('/imports', async (c) => {
		const len = Number(c.req.header('content-length') ?? 0);
		if (len > MAX_IMPORT_BYTES) throw new ProblemError('badRequest', 'Spreadsheet exceeds the 25 MB upload limit.');
		const body = await c.req.parseBody();
		const file = body.file;
		if (!(file instanceof File))
			throw new ProblemError('badRequest', 'Send the spreadsheet as a multipart field named "file".');
		if (file.size > MAX_IMPORT_BYTES)
			throw new ProblemError('badRequest', 'Spreadsheet exceeds the 25 MB upload limit.');
		return c.json(
			await core.imports.stage(c.get('principal'), file.name, new Uint8Array(await file.arrayBuffer())),
			201,
		);
	});
	admin.get('/imports/:id', async (c) => c.json(await core.imports.get(c.get('principal'), c.req.param('id'))));

	// The Studio assistant (§10.5): builders only; a turn streams as server-sent events.
	const assistant = new Assistant(core, core.host.models, urls.web, urls.api);
	const builderOnly = (c: { get: (k: 'principal') => { workspaceRole?: string } }) => {
		const role = c.get('principal').workspaceRole;
		if (role !== 'owner' && role !== 'admin' && role !== 'builder')
			throw new ProblemError('forbidden', 'Only builders can use the assistant.');
	};
	admin.get('/assistant', async (c) => c.json({ available: assistant.available }));
	// "Describe it" for calculated fields in design mode: a checked formula and a plain description, not saved.
	admin.post('/ai/formula', async (c) => {
		const body = await jsonBody(c);
		const p = c.get('principal');
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can add calculated fields.');
		const table = (await core.definitions.get(p, 'table', String(body.table ?? ''))).definition as TableDef;
		return c.json(await suggestFormula(core.host.models, p, table, String(body.request ?? '')));
	});
	admin.get('/assistant/conversations', async (c) => {
		builderOnly(c);
		const app = c.req.query('app') || undefined;
		return c.json({ items: await assistant.conversations(c.get('principal'), { app }) });
	});
	admin.get('/assistant/conversations/:id', async (c) => {
		builderOnly(c);
		return c.json(await assistant.transcript(c.get('principal'), c.req.param('id')));
	});
	// What one conversation changed, to undo one change at a time (newest first) or all of them.
	admin.get('/assistant/conversations/:id/changes', async (c) => {
		builderOnly(c);
		return c.json({ items: await assistant.changes(c.get('principal'), c.req.param('id')) });
	});
	admin.post('/changes/:id/undo', async (c) => {
		await core.definitions.undo(c.get('principal'), c.req.param('id'), { origin: 'studio' });
		return c.body(null, 204);
	});
	admin.post('/assistant/turn', async (c) => {
		builderOnly(c);
		if (!assistant.available)
			throw new ProblemError(
				'unavailable',
				"The assistant isn't set up on this server: it needs a connection to its AI model.",
			);
		const body = await jsonBody(c);
		const input = {
			text: String(body.text ?? ''),
			conversation: typeof body.conversation === 'string' ? body.conversation : undefined,
			app: typeof body.app === 'string' ? body.app : undefined,
		};
		const principal = { ...c.get('principal'), userId: c.get('user').id };
		return streamSSE(c, async (stream) => {
			let chain = Promise.resolve();
			const emit = (e: AssistantEvent) => {
				chain = chain.then(() => stream.writeSSE({ event: e.type, data: JSON.stringify(e) }));
			};
			const abort = new AbortController();
			stream.onAbort(() => abort.abort());
			// A comment line every 15 seconds keeps proxies (CloudFront allows 60 seconds between bytes) from closing
			// the stream while the model thinks. Clients ignore lines that aren't `data:`.
			const heartbeat = setInterval(() => {
				chain = chain.then(() => stream.write(': ping\n\n')).then(() => undefined);
			}, 15_000);
			try {
				await assistant.turn(principal, input, emit, abort.signal);
			} catch (e) {
				const message = isProblemError(e) ? (e.problem.detail ?? e.problem.title) : 'Something went wrong on our side.';
				if (!isProblemError(e)) console.error(e);
				emit({ type: 'error', message });
			} finally {
				clearInterval(heartbeat);
			}
			await chain;
		});
	});

	// Connections and their catalogs (§4.3, §4.4).
	admin.get('/connections', async (c) =>
		c.json({
			available: await core.connections.availableFor(c.get('principal')),
			items: await core.connections.list(c.get('principal')),
			// The live monitor's latest check of each (§4.5).
			health: await core.monitor.health(c.get('principal')),
		}),
	);
	admin.post('/connections/:id/check', async (c) =>
		c.json(await core.monitor.checkNow(c.get('principal'), c.req.param('id'))),
	);
	admin.post('/connections/start', async (c) => {
		const body = await jsonBody(c);
		const p = c.get('principal');
		await assertCanConnect(core.db, p.workspaceId, String(body.connector ?? ''), billing.enabled);
		const options =
			body.options && typeof body.options === 'object' && !Array.isArray(body.options)
				? (body.options as Record<string, unknown>)
				: undefined;
		// A custom connector that needs no credentials: one test read, then save.
		if (body.noAuth === true)
			return c.json({
				connection: await core.connections.connectWithoutAuth(c.get('principal'), String(body.connector ?? '')),
			});
		// A system that connects with an API key: no sign-in page, the key is tried and kept.
		if (typeof body.apiKey === 'string')
			return c.json({
				connection: await core.connections.connectWithKey(
					c.get('principal'),
					String(body.connector ?? ''),
					body.apiKey,
					typeof body.site === 'string' ? body.site : undefined,
					options,
				),
			});
		const returnTo = typeof body.returnTo === 'string' && body.returnTo.startsWith('/') ? body.returnTo : '/';
		const url = await core.connections.start(c.get('principal'), String(body.connector ?? ''), {
			redirectUri: connectionCallback,
			returnTo,
			...(typeof body.site === 'string' ? { site: body.site } : {}),
			...(options ? { options } : {}),
		});
		return c.json({ url });
	});
	admin.delete('/connections/:id', async (c) => {
		await core.connections.remove(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.get('/connections/:id/catalog', async (c) =>
		c.json({
			objects: await core.catalog.browse(c.get('principal'), c.req.param('id'), c.req.query('object') || undefined),
		}),
	);
	admin.post('/connections/:id/install', async (c) => {
		const p = c.get('principal');
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can add tables.');
		const body = await jsonBody(c);
		return c.json(
			await core.catalog.install(
				p,
				{
					connection: c.req.param('id'),
					object: String(body.object ?? ''),
					...(typeof body.label === 'string' ? { label: body.label } : {}),
					...(typeof body.name === 'string' ? { name: body.name } : {}),
					...(body.storage === 'live' || body.storage === 'synced' ? { storage: body.storage } : {}),
				},
				{ origin: 'studio' },
			),
			201,
		);
	});
	// Environments (§8.5): production and sandboxes, and masked samples for a sandbox.
	admin.get('/environments', async (c) => c.json({ items: await core.environments.list(c.get('principal')) }));
	admin.post('/environments', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'dataRulesAndSandboxes', billing.enabled);
		const body = await jsonBody(c);
		return c.json(await core.environments.create(p, typeof body.name === 'string' ? body.name : undefined), 201);
	});
	admin.delete('/environments/:name', async (c) => {
		await core.environments.remove(c.get('principal'), c.req.param('name'));
		return c.body(null, 204);
	});
	admin.post('/environments/:name/fill', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.environments.fill(c.get('principal'), c.req.param('name'), {
				...(typeof body.perTable === 'number' ? { perTable: body.perTable } : {}),
			}),
		);
	});
	// Environment release promotion (Phase 12c): diff draft vs live + promote to production.
	admin.get('/apps/:app/promote/diff', async (c) =>
		c.json(
			await core.environments.promotionDiff(c.get('principal'), c.req.param('app'), {
				...(c.req.query('from') ? { from: c.req.query('from') } : {}),
			}),
		),
	);
	admin.post('/apps/:app/promote', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.environments.promote(c.get('principal'), c.req.param('app'), {
				...(typeof body.from === 'string' ? { from: body.from } : {}),
				...(typeof body.note === 'string' ? { note: body.note } : {}),
			}),
			201,
		);
	});
	// Workspace Groups / Teams (Phase 12a)
	admin.get('/groups', async (c) => c.json({ items: await core.groups.list(c.get('principal')) }));
	admin.post('/groups', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.groups.create(c.get('principal'), {
				...(typeof body.name === 'string' ? { name: body.name } : {}),
				displayName: String(body.displayName ?? ''),
				...(Array.isArray(body.memberIds) ? { memberIds: body.memberIds.map(String) } : {}),
			}),
			201,
		);
	});
	admin.patch('/groups/:id', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.groups.update(c.get('principal'), c.req.param('id'), {
				...(typeof body.displayName === 'string' ? { displayName: body.displayName } : {}),
				...(typeof body.name === 'string' ? { name: body.name } : {}),
			}),
		);
	});
	admin.put('/groups/:id/members', async (c) => {
		const body = await jsonBody(c);
		const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
		return c.json(await core.groups.setMembers(c.get('principal'), c.req.param('id'), memberIds));
	});
	admin.delete('/groups/:id', async (c) => {
		await core.groups.remove(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Moving a data type onto another table (§10.9 rebind_record_type): the plan, or (apply) the move.
	admin.post('/record-types/:name/rebind', async (c) => {
		const body = await jsonBody(c);
		const args = {
			recordType: c.req.param('name'),
			table: String(body.table ?? ''),
			...(body.mapping && typeof body.mapping === 'object'
				? { mapping: body.mapping as Record<string, string | null> }
				: {}),
		};
		if (body.apply === true)
			return c.json(await applyRebind(core.definitions, c.get('principal'), args, { origin: origin(c) }));
		const { snap: _s, ...plan } = await planRebind(core.definitions, c.get('principal'), args);
		return c.json(plan);
	});
	// Secrets for code (§9.3): names and what uses them; values are set, never read back.
	admin.get('/secrets', async (c) => c.json({ items: await core.secrets.list(c.get('principal')) }));
	admin.put('/secrets/:name', async (c) => {
		const body = await jsonBody(c);
		await core.secrets.set(c.get('principal'), c.req.param('name'), typeof body.value === 'string' ? body.value : '');
		return c.body(null, 204);
	});
	admin.delete('/secrets/:name', async (c) => {
		await core.secrets.remove(c.get('principal'), c.req.param('name'));
		return c.body(null, 204);
	});
	// The machine (§7.11): an app as layers of building blocks; the workspace's apps as objects.
	admin.get('/apps/:app/machine', async (c) => c.json(await core.apps.machine(c.get('principal'), c.req.param('app'))));
	admin.get('/machines', async (c) => c.json({ items: await core.apps.shelf(c.get('principal')) }));
	// Record trails (§12.9): an app's trails in a window, one trail with its steps, what passed through each block.
	// Pending trails are written first, so what a builder just did is there.
	const trailWindow = (v: string | undefined) => (v === 'day' || v === 'week' ? v : 'hour');
	admin.get('/apps/:app/trails', async (c) => {
		await core.trails.flush();
		const q = c.req.query();
		return c.json(
			await core.trailReader.list(c.get('principal'), c.req.param('app'), {
				window: trailWindow(q.window),
				...(q.outcome === 'ok' || q.outcome === 'stopped' ? { outcome: q.outcome } : {}),
				...(q.surface ? { surface: q.surface } : {}),
				...(q.block ? { block: q.block } : {}),
				...(q.record ? { recordId: q.record } : {}),
				...(q.q ? { q: q.q } : {}),
				...(q.reads === 'true' ? { writes: false } : {}),
				...(q.limit ? { limit: Number(q.limit) } : {}),
			}),
		);
	});
	admin.get('/apps/:app/activity', async (c) => {
		await core.trails.flush();
		return c.json(
			await core.trailReader.activity(c.get('principal'), c.req.param('app'), trailWindow(c.req.query('window'))),
		);
	});
	admin.get('/trails/:id', async (c) => {
		await core.trails.flush();
		return c.json(await core.trailReader.get(c.get('principal'), c.req.param('id')));
	});
	// Data API keys (§14.2): per app, acting as the person who makes them; shown once.
	admin.get('/apps/:app/api-keys', async (c) =>
		c.json({ items: await core.apiKeys.list(c.get('principal'), c.req.param('app')) }),
	);
	admin.post('/apps/:app/api-keys', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.apiKeys.create(c.get('principal'), c.req.param('app'), {
				label: String(body.label ?? ''),
				readOnly: body.readOnly === true,
			}),
			201,
		);
	});
	admin.delete('/apps/:app/api-keys/:id', async (c) => {
		await core.apiKeys.revoke(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	// External SPA frontend OAuth 2.1 PKCE client registration & origin sync (Lovable, v0, Bolt, Cursor, etc.).
	admin.post('/apps/:app/oauth-client', async (c) => {
		const p = c.get('principal');
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can configure external frontend auth.');
		const appSlug = c.req.param('app');
		const body = await jsonBody(c);
		const env = await core.definitions.get(p, 'app', appSlug);
		const existing = env.definition as {
			name: string;
			slug: string;
			api: {
				enabled: boolean;
				audience?: unknown;
				allowedOrigins?: string[];
				oauthClientId?: string;
				redirectUris?: string[];
			};
		};
		const allowedOrigins = Array.isArray(body.allowedOrigins)
			? [...new Set(body.allowedOrigins.map((x) => String(x).trim()).filter(Boolean))]
			: (existing.api.allowedOrigins ?? []);
		for (const o of allowedOrigins) {
			if (!isValidAllowedOrigin(o)) {
				throw new ProblemError(
					'validation',
					`'${o}' is not a valid allowed origin. Use an exact https:// origin, http://localhost, or https://*.domain.tld.`,
				);
			}
		}
		const explicitRedirects = Array.isArray(body.redirectUris)
			? [...new Set(body.redirectUris.map((x) => String(x).trim()).filter(Boolean))]
			: undefined;
		const redirectUris =
			explicitRedirects && explicitRedirects.length > 0
				? explicitRedirects
				: existing.api.redirectUris?.length && !Array.isArray(body.allowedOrigins)
					? existing.api.redirectUris
					: defaultRedirectUrisForOrigins(allowedOrigins);
		const spa = await ensureAppSpaOAuthClient(auth, {
			clientId: existing.api.oauthClientId,
			appName: existing.name,
			workspaceSlug: p.workspaceSlug,
			appSlug: existing.slug,
			redirectUris,
			apiBaseUrl: urls.api,
			userId: c.get('user').id,
		});
		const nextApi = {
			...existing.api,
			enabled: true,
			allowedOrigins,
			oauthClientId: spa.clientId,
			redirectUris: spa.redirectUris,
		};
		await core.definitions.put(
			p,
			'app',
			appSlug,
			{ api: nextApi },
			{ origin: origin(c), summary: 'Configured external frontend OAuth PKCE client' },
		);
		return c.json(
			{
				clientId: spa.clientId,
				resource: spa.resource,
				redirectUris: spa.redirectUris,
				allowedOrigins,
				issuer: urls.issuer,
				authorizationEndpoint: `${urls.api}/api/auth/oauth2/authorize`,
				tokenEndpoint: `${urls.api}/api/auth/oauth2/token`,
			},
			201,
		);
	});
	// Outbound events (§13.4): an app's webhooks, their delivery log, a test message, turning one back on.
	admin.get('/apps/:app/webhooks', async (c) =>
		c.json({ items: await core.events.list(c.get('principal'), c.req.param('app')), events: EVENT_TYPES }),
	);
	admin.post('/apps/:app/webhooks', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'webhooks', billing.enabled);
		const body = await jsonBody(c);
		return c.json(
			await core.events.create(p, c.req.param('app'), {
				url: String(body.url ?? ''),
				events: Array.isArray(body.events) ? body.events.map(String) : [],
				...(Array.isArray(body.recordTypes) ? { recordTypes: body.recordTypes.map(String) } : {}),
			}),
			201,
		);
	});
	admin.delete('/apps/:app/webhooks/:id', async (c) => {
		await core.events.remove(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.get('/apps/:app/webhooks/:id/deliveries', async (c) =>
		c.json({ items: await core.events.deliveries(c.get('principal'), c.req.param('app'), c.req.param('id')) }),
	);
	admin.post('/apps/:app/webhooks/:id/test', async (c) =>
		c.json(await core.events.test(c.get('principal'), c.req.param('app'), c.req.param('id'))),
	);
	admin.post('/apps/:app/webhooks/:id/enable', async (c) => {
		await core.events.enable(c.get('principal'), c.req.param('app'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Data subject requests (§12.7), admins: the person's details travel in bodies, never in addresses.
	const subjectOf = async (c: Context<Env>) => String((await jsonBody(c)).subject ?? '');
	admin.post('/privacy/search', async (c) => c.json(await core.privacy.search(c.get('principal'), await subjectOf(c))));
	admin.post('/privacy/access', async (c) =>
		c.json(await core.privacy.access(c.get('principal'), await subjectOf(c)), 201),
	);
	admin.post('/privacy/anonymise', async (c) =>
		c.json(await core.privacy.anonymise(c.get('principal'), await subjectOf(c)), 201),
	);
	admin.post('/privacy/delete', async (c) =>
		c.json(await core.privacy.erase(c.get('principal'), await subjectOf(c)), 201),
	);
	admin.get('/privacy/requests', async (c) => c.json({ items: await core.privacy.requests(c.get('principal')) }));
	admin.get('/privacy/requests/:id/file', async (c) => {
		const f = await core.privacy.file(c.get('principal'), c.req.param('id'));
		return c.body(f.bytes as never, 200, {
			'content-type': 'application/json',
			'content-disposition': `attachment; filename="${f.filename}"`,
			'cache-control': 'private, no-store',
		});
	});
	admin.get('/privacy/holds', async (c) => c.json({ items: await core.privacy.holds(c.get('principal')) }));
	admin.post('/privacy/holds', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.privacy.hold(c.get('principal'), String(body.subject ?? ''), String(body.reason ?? '')),
			201,
		);
	});
	admin.delete('/privacy/holds/:id', async (c) => {
		await core.privacy.release(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Privacy-preserving platform telemetry preferences, local health & payload inspector (ADR 0002, TELEMETRY.md).
	admin.get('/telemetry', async (c) => c.json(await core.telemetry.status(c.get('principal'))));
	admin.put('/telemetry', async (c) =>
		c.json(await core.telemetry.setWorkspaceSettings(c.get('principal'), await jsonBody(c))),
	);
	admin.get('/telemetry/health', async (c) => {
		const w = c.req.query('window');
		const windowKey = w === '1h' || w === '7d' ? w : '24h';
		return c.json(await core.telemetry.workspaceHealth(c.get('principal'), windowKey));
	});
	admin.post('/telemetry/feedback', async (c) =>
		c.json(core.telemetry.observeFeedbackTag(c.get('principal'), await jsonBody(c)), 201),
	);
	// Opt-in session feedback submissions (explicit per-session consent, separate from zero-PII passive telemetry).
	admin.route('/feedback', workspaceFeedbackRoutes(core));
	// Customer site domains (§15.2), the app's builders.
	admin.get('/apps/:app/domains', async (c) =>
		c.json({ items: await core.sites.list(c.get('principal'), c.req.param('app')) }),
	);
	admin.post('/apps/:app/domains', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'customDomains', billing.enabled);
		const body = await jsonBody(c);
		return c.json(await core.sites.add(p, c.req.param('app'), String(body.domain ?? '')), 201);
	});
	admin.delete('/apps/:app/domains/:domain', async (c) => {
		await core.sites.remove(c.get('principal'), c.req.param('app'), c.req.param('domain'));
		return c.body(null, 204);
	});
	// Complete app deletion: preflight dependency plan + permanent delete (registered before generic `/:kind/:name`).
	const parseKeepTables = (raw: unknown): string[] | undefined => {
		if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
		if (typeof raw === 'string' && raw.trim())
			return raw
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		return undefined;
	};
	admin.get('/apps/:app/delete-plan', async (c) =>
		c.json(
			await core.appDelete.plan(c.get('principal'), c.req.param('app'), {
				keepTables: parseKeepTables(c.req.query('keepTables')),
			}),
		),
	);
	admin.delete('/apps/:app', async (c) => {
		const body = await jsonBody(c);
		const confirm = typeof body.confirm === 'string' ? body.confirm : (c.req.query('confirm') ?? '');
		const keepTables = parseKeepTables(body.keepTables ?? c.req.query('keepTables'));
		return c.json(
			await core.appDelete.remove(c.get('principal'), c.req.param('app'), {
				confirm,
				...(keepTables ? { keepTables } : {}),
			}),
		);
	});
	// Organisations and their asset library (§8.7): the Library across workspaces.
	admin.get('/organisations', async (c) =>
		c.json({
			items: await core.organisations.list(c.get('principal')),
			library: await core.organisations.library(c.get('principal')),
		}),
	);
	admin.post('/organisations', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'sharedOrgLibrary', billing.enabled);
		const body = await jsonBody(c);
		return c.json(await core.organisations.create(p, String(body.name ?? '')), 201);
	});
	admin.post('/organisations/:id/workspaces', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.organisations.addWorkspace(c.get('principal'), c.req.param('id'), String(body.workspace ?? '')),
		);
	});
	admin.post('/organisations/publish', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'sharedOrgLibrary', billing.enabled);
		const body = await jsonBody(c);
		return c.json(
			await core.organisations.publish(
				p,
				String(body.asset ?? ''),
				typeof body.organisation === 'string' ? body.organisation : undefined,
			),
		);
	});
	admin.post('/organisations/import', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.organisations.importAsset(c.get('principal'), {
				organisation: String(body.organisation ?? ''),
				workspace: String(body.workspace ?? ''),
				asset: String(body.asset ?? ''),
			}),
			201,
		);
	});
	// Single sign-on and SCIM tokens (§11.1), admins.
	identityAdminRoutes(admin, core, auth, urls, billing.enabled);
	// Table shares (§13.4): this workspace's shares to others, the ones others made to it, and using one here.
	admin.get('/shares', async (c) => {
		const p = c.get('principal');
		return c.json({
			outgoing: canBuild(p) ? await core.shares.list(p) : [],
			incoming: await core.shares.incoming(p),
		});
	});
	admin.post('/shares', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.shares.create(c.get('principal'), {
				recordType: String(body.recordType ?? ''),
				workspace: String(body.workspace ?? ''),
				...(Array.isArray(body.people) ? { people: body.people.map(String) } : {}),
				canChange: body.canChange === true,
			}),
			201,
		);
	});
	admin.delete('/shares/:id', async (c) => {
		await core.shares.revoke(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.post('/shares/:id/use', async (c) => {
		const p = c.get('principal');
		const used = await core.shares.use(p, c.req.param('id'));
		const body = await jsonBody(c);
		// Adding the table too is the usual next step; `install: false` only connects.
		if (body.install === false) return c.json(used, 201);
		const installed = await core.catalog.install(
			p,
			{ connection: used.connection, object: used.object, storage: 'live' },
			{ origin: 'studio' },
		);
		return c.json({ ...used, ...installed }, 201);
	});
	// Admin setup requests (§10.9): ask the admin to approve a system, the admin's page, and closing them.
	const withMessage = (r: { system: string; path: string; note?: string }, from: string, ws: string) => {
		const url = `${urls.web}/w/${ws}${r.path}`;
		return { ...r, url, message: adminRequestMessage({ system: r.system, from, url, note: r.note }) };
	};
	admin.get('/admin-requests', async (c) => {
		const p = c.get('principal');
		return c.json({
			items: (await core.adminRequests.list(p)).map((r) =>
				withMessage(r, p.displayName ?? '', c.req.param('ws') ?? ''),
			),
		});
	});
	admin.post('/admin-requests', async (c) => {
		const p = c.get('principal');
		const body = await jsonBody(c);
		const r = await core.adminRequests.create(
			p,
			String(body.connector ?? ''),
			typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined,
		);
		return c.json(withMessage(r, p.displayName ?? '', c.req.param('ws') ?? ''), 201);
	});
	admin.get('/admin-requests/:id', async (c) => {
		const p = c.get('principal');
		return c.json(
			withMessage(await core.adminRequests.get(p, c.req.param('id')), p.displayName ?? '', c.req.param('ws') ?? ''),
		);
	});
	admin.post('/admin-requests/:id/seen', async (c) => {
		await core.adminRequests.seen(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	admin.post('/admin-requests/:id/dismiss', async (c) => {
		await core.adminRequests.dismiss(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
	// Pipelines (§13.3, ADR 0003): app-owned data flows (plus workspace-level routes for compatibility).
	admin.get('/apps/:app/pipelines', async (c) =>
		c.json({ items: await core.pipelines.list(c.get('principal'), { app: c.req.param('app') }) }),
	);
	admin.put('/apps/:app/pipelines/:name', async (c) =>
		c.json(
			await core.pipelines.save(c.get('principal'), c.req.param('name'), await jsonBody(c), {
				origin: origin(c),
				app: c.req.param('app'),
			}),
		),
	);
	admin.delete('/apps/:app/pipelines/:name', async (c) =>
		c.json(
			await core.pipelines.remove(c.get('principal'), c.req.param('name'), {
				origin: origin(c),
				app: c.req.param('app'),
			}),
		),
	);
	admin.get('/apps/:app/pipelines/:name/runs', async (c) =>
		c.json(await core.pipelines.status(c.get('principal'), c.req.param('name'))),
	);
	admin.post('/apps/:app/pipelines/:name/run', async (c) =>
		c.json(await core.pipelines.runNow(c.get('principal'), c.req.param('name')), 202),
	);
	admin.post('/apps/:app/pipelines/:name/attach', async (c) => {
		const b = await jsonBody(c);
		return c.json(
			await core.pipelines.attachTarget(
				c.get('principal'),
				{
					app: c.req.param('app'),
					pipeline: c.req.param('name'),
					targetTable: String(b.targetTable ?? ''),
					...(Array.isArray(b.targetFields) ? { targetFields: b.targetFields.map(String) } : {}),
					...(Array.isArray(b.matchBy) ? { matchBy: b.matchBy as ('email' | 'domain')[] } : {}),
					...(Array.isArray(b.ignoreDomains) ? { ignoreDomains: b.ignoreDomains.map(String) } : {}),
					...(typeof b.columnName === 'string' && b.columnName.trim() ? { columnName: b.columnName.trim() } : {}),
					...(typeof b.onlyMatched === 'boolean' ? { onlyMatched: b.onlyMatched } : {}),
					...(typeof b.addDetailSection === 'boolean' ? { addDetailSection: b.addDetailSection } : {}),
					...(typeof b.sectionLabel === 'string' && b.sectionLabel.trim()
						? { sectionLabel: b.sectionLabel.trim() }
						: {}),
					...(b.viewMode === 'feed' || b.viewMode === 'table' ? { viewMode: b.viewMode } : {}),
				},
				{ origin: origin(c) },
			),
		);
	});
	admin.get('/pipelines', async (c) =>
		c.json({ items: await core.pipelines.list(c.get('principal'), { app: c.req.query('app') || undefined }) }),
	);
	admin.post('/pipelines/communications', async (c) => {
		const raw = await jsonBody(c);
		const p = c.get('principal');
		const o = origin(c);
		const shareMode = raw.share === 'output' || raw.share === 'flow' || raw.share === 'full' ? raw.share : undefined;
		if (raw.share !== undefined && raw.share !== false && !shareMode) {
			throw new ProblemError(
				'validation',
				`'${String(raw.share)}' is not a valid sharing mode. Use 'output', 'flow', or 'full'.`,
			);
		}
		const created = await core.pipelines.createCommunicationsFlow(
			p,
			{
				...(typeof raw.app === 'string' && raw.app.trim() ? { app: raw.app.trim() } : {}),
				...(typeof raw.name === 'string' && raw.name.trim() ? { name: raw.name.trim() } : {}),
				...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
				...(typeof raw.output === 'string' && raw.output.trim() ? { output: raw.output.trim() } : {}),
				...(Array.isArray(raw.emailTables) ? { emailTables: raw.emailTables.map(String) } : {}),
				...(Array.isArray(raw.transcriptTables) ? { transcriptTables: raw.transcriptTables.map(String) } : {}),
				...(Array.isArray(raw.internalDomains) ? { internalDomains: raw.internalDomains.map(String) } : {}),
				...(raw.rules && typeof raw.rules === 'object' ? { rules: raw.rules as never } : {}),
				...(Array.isArray(raw.attachTo) ? { attachTo: raw.attachTo as never } : {}),
				...(typeof raw.scaffoldConnectionsPage === 'boolean'
					? { scaffoldConnectionsPage: raw.scaffoldConnectionsPage }
					: {}),
			},
			{ origin: o },
		);
		let shared: Awaited<ReturnType<typeof core.versions.shareAsset>> | undefined;
		if (shareMode) {
			shared = await core.versions.shareAsset(p, `pipeline:${created.pipeline}`, { origin: o, mode: shareMode });
		}
		return c.json({ ...created, ...(shared ? { shared } : {}) }, 201);
	});
	admin.put('/pipelines/:name', async (c) => {
		const raw = await jsonBody(c);
		const p = c.get('principal');
		const o = origin(c);
		const app = typeof raw.app === 'string' && raw.app.trim() ? raw.app.trim() : undefined;
		const shareMode = raw.share === 'output' || raw.share === 'flow' || raw.share === 'full' ? raw.share : undefined;
		if (raw.share !== undefined && raw.share !== false && !shareMode) {
			throw new ProblemError(
				'validation',
				`'${String(raw.share)}' is not a valid sharing mode. Use 'output', 'flow', or 'full'.`,
			);
		}
		const { app: _a, share: _s, ...body } = raw;
		const saved = await core.pipelines.save(p, c.req.param('name'), body, { origin: o, app });
		let shared: Awaited<ReturnType<typeof core.versions.shareAsset>> | undefined;
		if (shareMode) {
			shared = await core.versions.shareAsset(p, `pipeline:${saved.pipeline}`, { origin: o, mode: shareMode });
		}
		return c.json({ ...saved, ...(shared ? { shared } : {}) });
	});
	admin.delete('/pipelines/:name', async (c) =>
		c.json(
			await core.pipelines.remove(c.get('principal'), c.req.param('name'), {
				origin: origin(c),
			}),
		),
	);
	admin.get('/pipelines/:name/runs', async (c) =>
		c.json(await core.pipelines.status(c.get('principal'), c.req.param('name'))),
	);
	admin.post('/pipelines/:name/run', async (c) =>
		c.json(await core.pipelines.runNow(c.get('principal'), c.req.param('name')), 202),
	);
	// Connected tables (§8.12): check against the system now for changed fields (it also runs daily).
	admin.post('/tables/:name/refresh', async (c) =>
		c.json(await core.catalog.refresh(c.get('principal'), c.req.param('name'), { origin: origin(c) })),
	);
	// Synced tables (§13.1): the stream's health and runs, and syncing now.
	admin.get('/tables/:name/sync', async (c) =>
		c.json(await core.streams.status(c.get('principal'), c.req.param('name'))),
	);
	admin.post('/tables/:name/sync', async (c) =>
		c.json(await core.streams.runNow(c.get('principal'), c.req.param('name')), 202),
	);
	const kindOf = (segment: string) => {
		const k = KIND_PATHS[segment];
		if (!k) throw new ProblemError('notFound', `Unknown definition kind '${segment}'.`);
		return assertKind(k);
	};
	const origin = (c: { req: { header: (k: string) => string | undefined } }) => {
		const o = c.req.header('sharable-origin');
		return o === 'builder-mcp' || o === 'assistant' || o === 'cli' || o === 'github' ? o : 'studio';
	};

	admin.get('/:kind', async (c) =>
		c.json({ items: await core.definitions.list(c.get('principal'), kindOf(c.req.param('kind'))) }),
	);
	admin.get('/:kind/:name', async (c) => {
		const env = await core.definitions.get(c.get('principal'), kindOf(c.req.param('kind')), c.req.param('name'));
		return c.json(env, 200, { etag: `"${env.revision}"` });
	});
	admin.put('/:kind/:name', async (c) => {
		const ifMatch = c.req.header('if-match')?.replace(/"/g, '');
		const p = c.get('principal');
		const kind = kindOf(c.req.param('kind'));
		const name = c.req.param('name');
		if (kind === 'app') {
			await assertCanCreateApp(core.db, p.workspaceId, name, billing.enabled);
		}
		const result = await core.definitions.put(p, kind, name, await jsonBody(c), {
			origin: origin(c),
			expectedRevision: ifMatch ? Number(ifMatch) : undefined,
			summary: c.req.header('sharable-summary'),
		});
		return c.json(result, result.created ? 201 : 200, { etag: `"${result.revision}"` });
	});
	admin.delete('/:kind/:name', async (c) => {
		const kind = kindOf(c.req.param('kind'));
		const name = c.req.param('name');
		// Deleting a shared asset deprecates it: apps pinning it keep working (§8.7).
		const shared = await core.versions.getAsset(c.get('principal'), `${kind}:${name}`).catch(() => undefined);
		if (shared?.scope === 'workspace') {
			return c.json(await core.collaboration.deprecate(c.get('principal'), `${kind}:${name}`));
		}
		await core.definitions.archive(c.get('principal'), kind, name, { origin: origin(c) });
		return c.body(null, 204);
	});
	admin.get('/:kind/:name/history', async (c) =>
		c.json({
			items: await core.definitions.history(c.get('principal'), kindOf(c.req.param('kind')), c.req.param('name')),
		}),
	);

	app.route('/api/admin/v1/w/:ws', admin);

	// Apps and the Data API -------------------------------------------------------------------------
	const ws = new Hono<Env>();
	ws.use('*', requireMemberOrVisitor(core, auth, urls));
	// App contract versions (§14.3): `Sharable-Contract: <major>` picks the contract; the answer says which one served,
	// and when an old one is being retired.
	ws.use('/apps/:app/v1/*', async (c, next) => {
		const asked = c.req.header('sharable-contract');
		const major = asked && /^\d+$/.test(asked.trim()) ? Number(asked.trim()) : undefined;
		if (asked && major === undefined)
			throw new ProblemError('badRequest', 'Sharable-Contract is the contract major, a whole number like 2.');
		const route = await core.versions.contractFor(c.get('principal'), c.req.param('app') ?? '', major);
		if (route && major !== undefined && route.version !== route.current) c.set('contract', major);
		await next();
		if (!route) return;
		c.header('Sharable-Contract', route.version);
		if (route.sunsetAt && route.deprecatedAt) {
			c.header('Deprecation', `@${Math.floor(route.deprecatedAt.getTime() / 1000)}`);
			c.header('Sunset', route.sunsetAt.toUTCString());
		}
	});
	ws.get('/apps', async (c) => c.json({ items: await core.apps.list(c.get('principal')) }));
	// Platform subscription billing (owner/admin read, owner manage).
	mountWorkspaceBillingRoutes(ws, billing);
	// Sharing from inside an app (§11.6.3): what this person may give, then the same pipeline as the Studio's.
	ws.get('/shared-with-me', async (c) => c.json({ items: await core.sharing.sharedWithMe(c.get('principal')) }));

	ws.get('/apps/:app/v1/_share', async (c) =>
		c.json(await core.sharing.shareContext(c.get('principal'), c.req.param('app'))),
	);
	ws.post('/apps/:app/v1/_share', async (c) => {
		const body = await jsonBody(c);
		const p = c.get('principal');
		const u = c.get('user') as { name?: string; email?: string } | undefined;
		if (!u?.email) throw new ProblemError('unauthorized', 'Sign in to share.');
		const record =
			body.record && typeof body.record === 'object' ? (body.record as { type?: unknown; id?: unknown }) : undefined;
		return c.json(
			await core.sharing.share(
				p,
				c.req.param('app'),
				{
					people: Array.isArray(body.people) ? body.people.map(String) : [],
					...(typeof body.level === 'string' ? { level: body.level } : {}),
					...(typeof body.note === 'string' ? { note: body.note } : {}),
					...(typeof body.path === 'string' ? { path: body.path } : {}),
					...(typeof body.title === 'string' ? { title: body.title } : {}),
					...(record && typeof record.type === 'string' && typeof record.id === 'string'
						? { record: { type: record.type, id: record.id } }
						: {}),
					...(body.recordLevel === 'edit' ? { recordLevel: 'edit' as const } : {}),
				},
				urls.web,
				{ name: p.displayName || u.name || u.email, email: u.email },
			),
		);
	});
	ws.get('/apps/:app/v1/_runtime', async (c) => {
		const p = c.get('principal');
		const rt = await core.apps.runtime(p, c.req.param('app'));
		const showBadge = billing.enabled
			? (await getWorkspaceEntitlements(core.db, p.workspaceId, true)).showSharableBadge
			: false;
		return c.json({ ...rt, showBadge });
	});
	ws.get('/apps/:app/v1/openapi.json', async (c) => {
		const p = c.get('principal');
		const appSlug = c.req.param('app');
		const contract = c.get('contract');
		const [rt, extras] = await Promise.all([
			core.apps.runtime(p, appSlug, contract !== undefined ? { contract } : {}),
			core.apps.openApiExtras(p, appSlug, contract !== undefined ? { contract } : {}),
		]);
		// The public origin, not the request's: behind CloudFront and the load balancer the request URL is internal.
		const path = new URL(c.req.url).pathname.replace(/\/openapi\.json$/, '');
		return c.json(openApiFor(rt, `${urls.api}${path}`, { ...extras, apiOrigin: urls.api }));
	});
	// Proposals (§10.4): the person's own, confirmed here when their chat app can't show the confirmation card.
	const ownProposal = async (c: Context<Env>) => {
		if (c.get('principal').apiKey)
			throw new ProblemError('forbidden', 'Changes Claude proposes are confirmed by a person, not with a key.');
		const p = await core.proposals.get(c.get('principal'), c.req.param('id') ?? '');
		if (p.app !== c.req.param('app')) throw new ProblemError('notFound', 'There is no such change to confirm.');
		return p;
	};
	ws.get('/apps/:app/v1/_proposals/:id', async (c) => c.json(await ownProposal(c)));
	ws.post('/apps/:app/v1/_proposals/:id/confirm', async (c) => {
		const p = await ownProposal(c);
		return c.json(await core.proposals.confirm(c.get('principal'), p.id, { requireToken: false, channel: 'ui' }));
	});
	ws.post('/apps/:app/v1/_proposals/:id/dismiss', async (c) => {
		const p = await ownProposal(c);
		return c.json(await core.proposals.dismiss(c.get('principal'), p.id, { requireToken: false }));
	});
	// Public forms (§12.4): add one record through a form on a page shared on its own; nothing comes back.
	// Actions (§9.3): a button on records, run as the person who uses it. The draft's, through the preview.
	const runAction = (draft: boolean) => async (c: Context<Env>) => {
		const body = await jsonBody(c);
		const ids = Array.isArray(body.recordIds)
			? body.recordIds.map(String)
			: typeof body.recordId === 'string'
				? [body.recordId]
				: [];
		const run = await core.functions.runAction(
			c.get('principal'),
			c.req.param('app') ?? '',
			c.req.param('name') ?? '',
			{
				recordIds: ids,
				input: (body.input ?? {}) as Record<string, unknown>,
				...(body.steps && typeof body.steps === 'object' && !Array.isArray(body.steps)
					? { steps: body.steps as Record<string, unknown> }
					: {}),
				draft,
				channel: c.get('principal').apiKey ? 'api' : 'ui',
			},
		);
		return c.json(
			{
				status: run.status,
				...(run.output !== undefined ? { output: run.output } : {}),
				...(run.error ? { error: run.error } : {}),
				run: run.id,
			},
			run.status === 'succeeded' ? 200 : 422,
		);
	};
	const runActionScreen = (draft: boolean) => async (c: Context<Env>) => {
		const body = await jsonBody(c);
		const screenId = typeof body.screenId === 'string' ? body.screenId : '';
		if (!screenId) throw new ProblemError('validation', "Provide 'screenId' to run screen steps.");
		const ids = Array.isArray(body.recordIds)
			? body.recordIds.map(String)
			: typeof body.recordId === 'string'
				? [body.recordId]
				: [];
		const result = await core.functions.runActionScreen(
			c.get('principal'),
			c.req.param('app') ?? '',
			c.req.param('name') ?? '',
			{
				screenId,
				recordIds: ids,
				input: (body.input ?? {}) as Record<string, unknown>,
				...(body.steps && typeof body.steps === 'object' && !Array.isArray(body.steps)
					? { steps: body.steps as Record<string, unknown> }
					: {}),
				draft,
				channel: c.get('principal').apiKey ? 'api' : 'ui',
			},
		);
		return c.json(result);
	};
	ws.post('/apps/:app/v1/_actions/:name', runAction(false));
	ws.post('/apps/:app/v1/_actions/:name/_screen', runActionScreen(false));
	// Declarative email, Slack, and printable document templates (Phase 11c)
	const templateRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.get('/', async (c) =>
			c.json({ items: await core.messageTemplates.list(c.get('principal'), c.req.param('app') ?? '', { draft }) }),
		);
		r.post('/:name/render', async (c) => {
			const body = (await c.req.json().catch(() => ({}))) as { recordId?: string };
			if (!body.recordId) throw new ProblemError('validation', "Provide 'recordId' to render the template.");
			const { rendered } = await core.messageTemplates.render(
				c.get('principal'),
				c.req.param('app') ?? '',
				c.req.param('name') ?? '',
				body.recordId,
				{ draft },
			);
			return c.json(rendered);
		});
		r.post('/:name/send', async (c) => {
			const body = (await c.req.json().catch(() => ({}))) as { recordId?: string; to?: string };
			if (!body.recordId) throw new ProblemError('validation', "Provide 'recordId' to send the email.");
			return c.json(
				await core.messageTemplates.sendEmail(
					c.get('principal'),
					c.req.param('app') ?? '',
					c.req.param('name') ?? '',
					body.recordId,
					{ to: body.to, draft },
				),
				201,
			);
		});
		return r;
	};
	// Live app SSE stream (Phase 11b): pushes invalidation signals (`record.changed`, `comment.created`, …).
	const appEventsStream = (draft: boolean) => async (c: Context<Env>) => {
		const realtime = core.host.realtime;
		if (!realtime) throw new ProblemError('unavailable', 'Live streams are not enabled on this server.');
		const p = c.get('principal');
		const appParam = c.req.param('app') ?? '';
		// Verify caller can open the app (enforces audience & builder check for preview).
		const runtime = await core.apps.runtime(p, appParam, { draft });
		const topic = appRealtimeTopic(p.workspaceId, runtime.app.slug);
		return streamSSE(c, async (stream) => {
			await stream.writeSSE({ event: 'ready', data: JSON.stringify({ app: runtime.app.slug }) });
			let closed = false;
			const unsub = realtime.subscribe(topic, (ev) => {
				if (closed) return;
				void stream.writeSSE({ event: ev.type, data: JSON.stringify(ev.data) }).catch(() => {});
			});
			await new Promise<void>((resolve) => {
				const timer = setInterval(() => {
					if (closed) return;
					void stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => {});
				}, 25_000);
				stream.onAbort(() => {
					closed = true;
					clearInterval(timer);
					unsub();
					resolve();
				});
			});
		});
	};
	// Record comments & `@mentions` (Phase 11a)
	const commentRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.get('/', async (c) =>
			c.json({
				items: await core.comments.list(
					c.get('principal'),
					c.req.param('app') ?? '',
					c.req.param('dataType') ?? '',
					c.req.param('id') ?? '',
					{ draft },
				),
			}),
		);
		r.post('/', async (c) => {
			const body = (await c.req.json().catch(() => ({}))) as { body?: string; mentions?: string[] };
			return c.json(
				await core.comments.create(
					c.get('principal'),
					c.req.param('app') ?? '',
					c.req.param('dataType') ?? '',
					c.req.param('id') ?? '',
					{ body: String(body.body ?? ''), mentions: body.mentions, draft },
				),
				201,
			);
		});
		r.delete('/:commentId', async (c) => {
			await core.comments.remove(
				c.get('principal'),
				c.req.param('app') ?? '',
				c.req.param('dataType') ?? '',
				c.req.param('id') ?? '',
				c.req.param('commentId') ?? '',
				{ draft },
			);
			return c.body(null, 204);
		});
		return r;
	};
	// Record lifecycle approvals (Phase 10c): list, request, approve, reject, cancel.
	const approvalRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.get('/', async (c) =>
			c.json({
				items: await core.approvals.list(c.get('principal'), c.req.param('app') ?? '', {
					status: c.req.query('status'),
					recordType: c.req.query('recordType'),
					recordId: c.req.query('recordId'),
					draft,
				}),
			}),
		);
		r.post('/:id/approve', async (c) => {
			const body = (await c.req.json().catch(() => ({}))) as { note?: string };
			return c.json(
				await core.approvals.decide(c.get('principal'), c.req.param('app') ?? '', c.req.param('id') ?? '', {
					decision: 'approve',
					note: body.note,
					draft,
				}),
			);
		});
		r.post('/:id/reject', async (c) => {
			const body = (await c.req.json().catch(() => ({}))) as { note?: string };
			return c.json(
				await core.approvals.decide(c.get('principal'), c.req.param('app') ?? '', c.req.param('id') ?? '', {
					decision: 'reject',
					note: body.note,
					draft,
				}),
			);
		});
		r.post('/:id/cancel', async (c) =>
			c.json(
				await core.approvals.cancel(c.get('principal'), c.req.param('app') ?? '', c.req.param('id') ?? '', { draft }),
			),
		);
		return r;
	};
	const requestApproval = (draft: boolean) => async (c: Context<Env>) => {
		const body = (await c.req.json().catch(() => ({}))) as { to?: string; note?: string };
		if (!body.to) throw new ProblemError('validation', "Specify the target state in 'to'.");
		return c.json(
			await core.approvals.request(
				c.get('principal'),
				c.req.param('app') ?? '',
				c.req.param('dataType') ?? '',
				c.req.param('id') ?? '',
				{ to: body.to, note: body.note, draft },
			),
			201,
		);
	};
	// Record file attachments (`file` fields): governed upload & download per app.
	const recordFileRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.post('/', async (c) => {
			const maxBytes = 25 * 1024 * 1024;
			const len = Number(c.req.header('content-length') ?? 0);
			if (len > maxBytes + 1024 * 64) throw new ProblemError('badRequest', 'File exceeds the 25 MB upload limit.');
			const ct = (c.req.header('content-type') ?? '').toLowerCase();
			let bytes: Uint8Array;
			let name: string;
			let mime: string | undefined;
			if (ct.includes('multipart/form-data')) {
				const body = await c.req.parseBody();
				const file = body.file;
				if (!(file instanceof File))
					throw new ProblemError('badRequest', 'Send the file as a multipart field named "file".');
				if (file.size > maxBytes) throw new ProblemError('badRequest', 'File exceeds the 25 MB upload limit.');
				bytes = new Uint8Array(await file.arrayBuffer());
				name = file.name || 'file';
				mime = file.type || undefined;
			} else {
				bytes = new Uint8Array(await c.req.arrayBuffer());
				if (bytes.byteLength > maxBytes) throw new ProblemError('badRequest', 'File exceeds the 25 MB upload limit.');
				name = c.req.query('name') ?? 'file';
				mime = ct ? ct.split(';')[0]?.trim() : undefined;
			}
			const saved = await core.recordFiles.upload(c.get('principal'), c.req.param('app') ?? '', bytes, {
				name,
				mime,
				draft,
			});
			return c.json(saved, 201);
		});
		r.get('/:id', async (c) => {
			const f = await core.recordFiles.read(c.get('principal'), c.req.param('app') ?? '', c.req.param('id') ?? '', {
				draft,
			});
			if (!f) throw new ProblemError('notFound', 'File not found.');
			const forceDownload = c.req.query('download') === '1' || !f.inlineSafe;
			const disposition = forceDownload ? 'attachment' : 'inline';
			return c.body(f.bytes as never, 200, {
				'content-type': f.mime,
				'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
				'x-content-type-options': 'nosniff',
				'content-security-policy': "default-src 'none'; sandbox",
				'cache-control': 'private, max-age=3600',
			});
		});
		return r;
	};
	ws.route('/apps/:app/v1/_files', recordFileRoutes(false));
	ws.route('/apps/:app/v1/_templates', templateRoutes(false));
	ws.get('/apps/:app/v1/_events', appEventsStream(false));
	ws.route('/apps/:app/v1/:dataType/:id/_comments', commentRoutes(false));
	ws.route('/apps/:app/v1/_approvals', approvalRoutes(false));
	ws.post('/apps/:app/v1/:dataType/:id/_approvals', requestApproval(false));
	// Web endpoints (§9.3 http): a function's own address. Its audience decides who may call it.
	const runEndpoint = (draft: boolean) => async (c: Context<Env>) => {
		const method = c.req.method.toUpperCase();
		if (method !== 'GET' && method !== 'POST') throw new ProblemError('validation', 'Endpoints take GET and POST.');
		const headers = Object.fromEntries(
			[...c.req.raw.headers].filter(
				([k]) => !['cookie', 'authorization', 'x-api-key', 'proxy-authorization'].includes(k),
			),
		);
		const len = Number(c.req.header('content-length') ?? 0);
		if (len > MAX_FN_BODY_BYTES) throw new ProblemError('badRequest', 'Request body exceeds 1 MB.');
		const rawBody = method === 'POST' ? await c.req.text() : '';
		if (Buffer.byteLength(rawBody, 'utf8') > MAX_FN_BODY_BYTES)
			throw new ProblemError('badRequest', 'Request body exceeds 1 MB.');
		const body = rawBody;
		const p = c.get('principal');
		const run = await core.functions.runHttp(
			p,
			c.req.param('app') ?? '',
			c.req.param('name') ?? '',
			{ method, query: c.req.query(), headers, body },
			{ draft },
		);
		if (run.status !== 'succeeded')
			return c.json({ error: draft ? (run.error ?? 'The endpoint failed.') : 'The endpoint failed.' }, 502);
		const sandboxHeaders = {
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; sandbox",
		};
		const out = run.output as {
			__sharableResponse?: boolean;
			body?: unknown;
			status?: number;
			headers?: Record<string, string>;
		};
		if (out && typeof out === 'object' && out.__sharableResponse) {
			const keep: Record<string, string> = {};
			for (const [k, v] of Object.entries(out.headers ?? {})) {
				const lk = k.toLowerCase();
				if (lk === 'cache-control') keep[lk] = String(v);
				else if (lk === 'content-type') {
					const mime = String(v).split(';')[0]?.trim().toLowerCase() ?? '';
					if (SAFE_FN_CONTENT_TYPES.has(mime)) keep[lk] = mime;
				}
			}
			const status =
				Number.isInteger(out.status) && (out.status as number) >= 200 && (out.status as number) < 600
					? (out.status as number)
					: 200;
			if (typeof out.body === 'string')
				return new Response(out.body, {
					status,
					headers: { 'content-type': 'text/plain; charset=utf-8', ...keep, ...sandboxHeaders },
				});
			return new Response(JSON.stringify(out.body ?? null), {
				status,
				headers: { 'content-type': 'application/json; charset=utf-8', ...keep, ...sandboxHeaders },
			});
		}
		return new Response(JSON.stringify(run.output ?? null), {
			status: 200,
			headers: { 'content-type': 'application/json; charset=utf-8', ...sandboxHeaders },
		});
	};
	ws.on(['GET', 'POST'], '/apps/:app/v1/fn/:name', runEndpoint(false));
	ws.post('/apps/:app/v1/_forms/:page/:form', async (c) => {
		const ip = clientIp(c.req.raw.headers);
		formLimit(`${c.req.param('ws')}:${c.req.param('app')}:${ip}`);
		const body = await jsonBody(c);
		return c.json(
			await core.apps.submitForm(
				c.get('principal'),
				c.req.param('app'),
				c.req.param('page'),
				c.req.param('form'),
				(body.values ?? {}) as Record<string, unknown>,
			),
			201,
		);
	});
	// Exports (§13.4): a list or a summary as a CSV or Parquet file, made in the background, as the person.
	const exportRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.post('/', async (c) => {
			const body = await jsonBody(c);
			return c.json(
				await core.exports.start(c.get('principal'), {
					app: c.req.param('app') ?? '',
					format: body.format === 'parquet' ? 'parquet' : 'csv',
					...(typeof body.recordType === 'string' ? { recordType: body.recordType } : {}),
					...(typeof body.query === 'string' ? { query: body.query } : {}),
					...(body.filter && typeof body.filter === 'object' ? { filter: body.filter as Filter } : {}),
					...(Array.isArray(body.sort) ? { sort: body.sort as SortSpec[] } : {}),
					...(typeof body.search === 'string' && body.search ? { search: body.search } : {}),
					...(body.params && typeof body.params === 'object' ? { params: body.params as Record<string, unknown> } : {}),
					...(draft ? { draft: true } : {}),
				}),
				202,
			);
		});
		r.get('/:id', async (c) => c.json(await core.exports.get(c.get('principal'), c.req.param('id'))));
		r.get('/:id/file', async (c) => {
			const f = await core.exports.file(c.get('principal'), c.req.param('id'));
			return c.body(f.bytes as never, 200, {
				'content-type': f.contentType,
				'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
				'cache-control': 'private, no-store',
			});
		});
		return r;
	};
	const userConnectionRoutes = (draft: boolean) => {
		const r = new Hono<Env>();
		r.get('/', async (c) => {
			const p = c.get('principal');
			const appSlug = c.req.param('app') ?? '';
			const { connectors, syncedConnectors } = await core.apps.userConnectorSlugs(p, appSlug, { draft });
			const availableAll = await core.connections.availableFor(p);
			const mineAll = (await core.connections.list(p)).filter((item) => item.mine);
			const syncedSet = new Set(syncedConnectors);
			const preview = draft || p.environment !== 'production';
			const items = await Promise.all(
				connectors.map(async (slug) => {
					const meta = availableAll.find((a) => a.name === slug);
					const mine = mineAll.find((m) => m.connector === slug);
					const sync = mine && syncedSet.has(slug) ? await core.streams.statusForConnection(p, mine.name) : undefined;
					return {
						connector: slug,
						label: meta?.label ?? slug,
						auth: meta?.auth ?? 'oauth2',
						...(meta?.brand ? { brand: meta.brand } : {}),
						...(meta?.connectOptions ? { connectOptions: meta.connectOptions } : {}),
						...(meta?.site ? { site: meta.site } : {}),
						...(meta?.help ? { help: meta.help } : {}),
						synced: syncedSet.has(slug),
						status: mine ? (mine.status === 'active' ? 'connected' : 'needs_reconnect') : 'not_connected',
						...(mine ? { connectionId: mine.id, connectionName: mine.name, account: mine.account } : {}),
						...(sync ? { sync } : {}),
						...(preview ? { inPreviewUsingBuilderConnection: true } : {}),
					};
				}),
			);
			return c.json({ preview, items });
		});
		r.post('/start', async (c) => {
			const p = c.get('principal');
			if (!p.memberId) throw new ProblemError('forbidden', 'Sign in to connect your account.');
			const appSlug = c.req.param('app') ?? '';
			const body = await jsonBody(c);
			const connector = String(body.connector ?? '');
			const { connectors } = await core.apps.userConnectorSlugs(p, appSlug, { draft });
			if (connectors.length && !connectors.includes(connector)) {
				throw new ProblemError('forbidden', `This app does not expose '${connector}' for user connections.`);
			}
			await assertCanConnect(core.db, p.workspaceId, connector, billing.enabled);
			const options =
				body.options && typeof body.options === 'object' && !Array.isArray(body.options)
					? (body.options as Record<string, unknown>)
					: undefined;
			if (body.noAuth === true) {
				return c.json({ connection: await core.connections.connectWithoutAuth(p, connector) });
			}
			if (typeof body.apiKey === 'string') {
				const id = await core.connections.connectWithKey(
					p,
					connector,
					body.apiKey,
					typeof body.site === 'string' ? body.site : undefined,
					options,
				);
				return c.json({ connection: id });
			}
			const returnTo = typeof body.returnTo === 'string' && body.returnTo.startsWith('/') ? body.returnTo : '/';
			const url = await core.connections.start(p, connector, {
				redirectUri: connectionCallback,
				returnTo,
				...(typeof body.site === 'string' ? { site: body.site } : {}),
				...(options ? { options } : {}),
			});
			return c.json({ url });
		});
		r.delete('/:id', async (c) => {
			await core.connections.remove(c.get('principal'), c.req.param('id'));
			return c.body(null, 204);
		});
		r.post('/:id/sync', async (c) => {
			const p = c.get('principal');
			const id = c.req.param('id');
			const mine = (await core.connections.list(p)).find((m) => m.id === id && m.mine);
			if (!mine) throw new ProblemError('notFound', 'Connection not found.');
			const res = await core.streams.startedForConnection(p, mine.connector, mine.name);
			return c.json(res);
		});
		return r;
	};
	ws.route('/apps/:app/v1/_connections', userConnectionRoutes(false));
	ws.route('/apps/:app/v1/_exports', exportRoutes(false));
	ws.route(
		'/apps/:app/v1',
		recordRoutes(core, (appParam, c) => ({
			app: appParam,
			channel: 'api',
			...(c.get('contract') !== undefined ? { contract: c.get('contract') } : {}),
		})),
	);
	// The draft of an app, for its builders (§8.3 preview): same API, same rules, the draft's definitions.
	// "Preview as": the builder sees and works with the app as one of its roles or one person would.
	ws.use('/apps/:app/preview/*', async (c, next) => {
		// Previews run in the workspace's sandbox when it has one (§8.3, §8.5), unless the request names an environment.
		if (!c.req.header('sharable-environment') && !c.req.query('env')) {
			const p = c.get('principal');
			const env = await core.environments.previewEnvironment(p.workspaceId);
			if (env !== p.environment)
				c.set('principal', await core.workspaces.principalFor(c.get('user').id, p.workspaceId, env));
		}
		const as = c.req.header('sharable-preview-as');
		if (as) c.set('principal', await core.apps.previewAs(c.get('principal'), c.req.param('app') ?? '', as));
		await next();
	});
	ws.route('/apps/:app/preview/v1/_connections', userConnectionRoutes(true));
	ws.route('/apps/:app/preview/v1/_exports', exportRoutes(true));
	ws.route('/apps/:app/preview/v1/_files', recordFileRoutes(true));
	ws.post('/apps/:app/preview/v1/_actions/:name', runAction(true));
	ws.post('/apps/:app/preview/v1/_actions/:name/_screen', runActionScreen(true));
	ws.route('/apps/:app/preview/v1/_templates', templateRoutes(true));
	ws.get('/apps/:app/preview/v1/_events', appEventsStream(true));
	ws.route('/apps/:app/preview/v1/:dataType/:id/_comments', commentRoutes(true));
	ws.route('/apps/:app/preview/v1/_approvals', approvalRoutes(true));
	ws.post('/apps/:app/preview/v1/:dataType/:id/_approvals', requestApproval(true));
	ws.on(['GET', 'POST'], '/apps/:app/preview/v1/fn/:name', runEndpoint(true));
	ws.get('/apps/:app/preview/v1/_runtime', async (c) =>
		c.json(await core.apps.runtime(c.get('principal'), c.req.param('app'), { draft: true })),
	);
	ws.get('/apps/:app/preview/v1/openapi.json', async (c) => {
		const p = c.get('principal');
		const appSlug = c.req.param('app');
		const [rt, extras] = await Promise.all([
			core.apps.runtime(p, appSlug, { draft: true }),
			core.apps.openApiExtras(p, appSlug, { draft: true }),
		]);
		const path = new URL(c.req.url).pathname.replace(/\/openapi\.json$/, '');
		return c.json(openApiFor(rt, `${urls.api}${path}`, { ...extras, apiOrigin: urls.api }));
	});
	ws.route(
		'/apps/:app/preview/v1',
		recordRoutes(core, (appParam) => ({ app: appParam, channel: 'api', draft: true })),
	);
	app.route('/api/w/:ws', ws);
	// Functions reach data with their own token, never a session (§9.5).
	app.route('/api/fn/v1/records', functionRoutes(core));
	app.route('/api/fn/v1/fetch', functionFetchRoute(core));
	app.route('/api/fn/v1/ai', functionAiRoute(core));
	app.route('/api/fn/v1/files', functionFilesRoute(core));
	// Scanner → Sharable handoff inspection (works signed out before redirecting into the Migration Wizard).
	app.route('/api/migrate', publicMigrateRoutes());
	// Platform-operator session feedback triage (gated by SHARABLE_OPS_TOKEN or SHARABLE_OPERATOR_EMAILS).
	app.route('/api/ops/v1/feedback', opsFeedbackRoutes(core, auth, opts.ops));

	mountMcp(app, core, auth, urls);

	// Optional pluggable Slack extension: talks strictly to Sharable's HTTP APIs via `app.fetch` (extractable to its own service).
	if (opts.slack) {
		app.route(
			'/api/slack',
			createSlackExtension({
				...opts.slack,
				sharableApiUrl: urls.api,
				sharableWebUrl: urls.web,
				extensionBaseUrl: opts.slack.extensionBaseUrl ?? `${urls.api}/api/slack`,
				sharableFetch:
					opts.slack.sharableFetch ??
					((input, init) => Promise.resolve(app.fetch(input instanceof Request ? input : new Request(input, init)))),
			}),
		);
	}

	return app;
}
