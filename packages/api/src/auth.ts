/**
 * Sign-in (§11.1): Better Auth with email and password, cookie sessions for the web app and bearer tokens for the
 * API and CLI. Every new user gets a personal workspace, so they can start building straight away.
 *
 * MCP (§10.7): Better Auth is also the OAuth 2.1 authorization server for MCP clients (Claude Code, Claude Desktop,
 * claude.ai…). Tokens are JWTs bound to the MCP resource (`<api>/mcp`); clients register dynamically (RFC 7591),
 * discover the server through RFC 9728 / RFC 8414 metadata, and send people to the web app's sign-in and consent
 * pages.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { mcp, requireMcpAuth } from '@better-auth/mcp';
import { sso } from '@better-auth/sso';
import { signInCodeMail, signInLinkMail } from '@sharablework/core';
import { isValidRedirectUri, ProblemError } from '@sharablework/metadata';
import type { MailPort } from '@sharablework/platform';
import { type BetterAuthOptions, betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { bearer, emailOTP, jwt, magicLink } from 'better-auth/plugins';
import type pg from 'pg';

export interface AuthOptions {
	secret?: string;
	/** Where the API is reached, e.g. http://localhost:4000. Issuer and MCP resource derive from it. */
	baseURL?: string;
	/** Where the web app is reached, for the OAuth sign-in and consent pages. */
	webURL?: string;
	trustedOrigins?: string[];
	/** Called once per new user, after the user row is written. */
	onUserCreated?: (user: { id: string; name: string; email: string }) => Promise<void>;
	/** Someone signed in through a workspace's identity provider (SSO): make them a member there. */
	onSsoSignIn?: (user: { id: string; name: string; email: string }, providerId: string) => Promise<void>;
	/** Where sign-in links and codes are emailed (§11.6.4). Without it, they can't be sent. */
	mail?: MailPort;
}

/** Minutes a sign-in link or code works for. */
export const SIGN_IN_LINK_MINUTES = 5;

/**
 * Sign-in links made for an invitation (§11.6.4) aren't emailed: the person is on the invitation page already, so
 * the link is handed straight back to it. Only code running inside `captureSignInLink` can do this; nothing a
 * request sends can.
 */
const capture = new AsyncLocalStorage<{ url?: string }>();

export async function captureSignInLink(make: () => Promise<unknown>): Promise<string | undefined> {
	const box: { url?: string } = {};
	await capture.run(box, make);
	return box.url;
}

/**
 * Better Auth's own routes for managing SSO providers stay closed: workspace admins set up their provider through the
 * admin API, which registers it server-side after checking who they are and which workspace it is for.
 */
export const SSO_MANAGEMENT_PATHS = [
	'/sso/register',
	'/sso/update-provider',
	'/sso/delete-provider',
	'/sso/providers',
	'/sso/get-provider',
	'/sso/request-domain-verification',
	'/sso/verify-domain',
];

/** The scopes MCP clients may request. `sharable` is the access to build and use apps as the person. */
export const MCP_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'sharable'];

export function authUrls(opts: Pick<AuthOptions, 'baseURL' | 'webURL'> = {}) {
	const api = (opts.baseURL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:4000').replace(/\/$/, '');
	const web = (opts.webURL ?? process.env.SHARABLE_WEB_URL ?? 'http://localhost:5173').replace(/\/$/, '');
	return {
		api,
		web,
		mcpResource: `${api}/mcp`,
		mcpBuilderResource: `${api}/mcp/builder`,
		dataApiResource: `${api}/api/w`,
		issuer: `${api}/api/auth`,
	};
}

/** Canonical RFC 8707 protected-resource URI for one app's Data API. */
export function appDataApiResource(apiBaseUrl: string, workspaceSlug: string, appSlug: string): string {
	return `${apiBaseUrl.replace(/\/$/, '')}/api/w/${encodeURIComponent(workspaceSlug)}/apps/${encodeURIComponent(appSlug)}/v1`;
}

function authConfig(pool: pg.Pool, opts: AuthOptions = {}): BetterAuthOptions {
	const secret = opts.secret ?? process.env.BETTER_AUTH_SECRET;
	if (!secret && process.env.NODE_ENV === 'production') throw new Error('BETTER_AUTH_SECRET is required in production');
	const urls = authUrls(opts);
	return {
		database: pool,
		basePath: '/api/auth',
		baseURL: urls.api,
		secret: secret ?? 'sharable-local-development-secret-change-me',
		trustedOrigins: opts.trustedOrigins ?? [urls.web, urls.api],
		emailAndPassword: { enabled: true, minPasswordLength: 8 },
		disabledPaths: SSO_MANAGEMENT_PATHS,
		// In Postgres, so every API task counts against the same limits (on in production only, Better Auth's default).
		rateLimit: { storage: 'database' },
		// Behind CloudFront, a viewer-request function overwrites this header with the viewer's address, so rate limits
		// key on the real client and a client can't choose its own.
		...(process.env.SHARABLE_CLIENT_IP_HEADER
			? { advanced: { ipAddress: { ipAddressHeaders: [process.env.SHARABLE_CLIENT_IP_HEADER] } } }
			: {}),
		plugins: [
			bearer(),
			jwt(),
			// No passwords for invited people (D49): a link or a 6-digit code by email.
			magicLink({
				expiresIn: SIGN_IN_LINK_MINUTES * 60,
				storeToken: 'hashed',
				sendMagicLink: async ({ email, url }) => {
					const box = capture.getStore();
					if (box) {
						box.url = url;
						return;
					}
					if (!opts.mail) throw new Error('Email is not available on this server.');
					await opts.mail.send(signInLinkMail({ to: email, url, minutes: SIGN_IN_LINK_MINUTES }));
				},
			}),
			emailOTP({
				expiresIn: SIGN_IN_LINK_MINUTES * 60,
				sendVerificationOTP: async ({ email, otp, type }) => {
					if (type !== 'sign-in') return;
					if (!opts.mail) throw new Error('Email is not available on this server.');
					await opts.mail.send(signInCodeMail({ to: email, code: otp, minutes: SIGN_IN_LINK_MINUTES }));
				},
			}),
			// Enterprise sign-in (§11.1): OIDC and SAML through each workspace's identity provider, once the workspace has
			// proved it owns the email domain (the provider's `domainVerified`, set by the admin API after a DNS check).
			sso({
				domainVerification: { enabled: true },
				organizationProvisioning: { disabled: true },
				provisionUserOnEveryLogin: true,
				provisionUser: async ({ user, provider }) => {
					await opts.onSsoSignIn?.({ id: user.id, name: user.name, email: user.email }, provider.providerId);
				},
			}),
			mcp({
				resource: urls.mcpResource,
				resources: [urls.mcpResource, urls.mcpBuilderResource, urls.dataApiResource],
				clientRegistrationDefaultResources: [urls.mcpResource, urls.mcpBuilderResource, urls.dataApiResource],
				loginPage: `${urls.web}/oauth/sign-in`,
				consentPage: `${urls.web}/oauth/consent`,
				scopes: MCP_SCOPES,
				// MCP hosts register themselves (RFC 7591). Client ID Metadata Documents (CIMD) are not enabled yet.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				// MCP hosts on people's machines (Claude Code, Claude Desktop) and local dev SPAs
				// receive the code on a loopback callback. RFC 8252 allows http there, and only there.
				allowInsecureRedirectUri: (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
			}),
		],
		databaseHooks: {
			user: {
				create: {
					after: async (user) => {
						await opts.onUserCreated?.({ id: user.id, name: user.name, email: user.email });
					},
				},
			},
		},
	};
}

export function createAuth(pool: pg.Pool, opts: AuthOptions = {}) {
	return betterAuth(authConfig(pool, opts));
}

export type Auth = ReturnType<typeof createAuth>;

export interface VerifiedOAuthToken {
	user: { id: string; name: string; email: string };
	claims: Record<string, unknown> & { sub: string; azp?: string; aud?: string | string[] };
	resource: string;
}

/**
 * Verify an OAuth 2.1 PKCE JWT access token against an explicit ordered list of acceptable resource audiences.
 * Cryptographically checks signature (local JWKS), issuer, expiry, `azp`, and strict audience match.
 * Returns `null` when the token fails verification for every expected resource.
 */
export async function verifyOAuthAccessToken(
	auth: Auth,
	req: Request,
	expectedResources: readonly string[],
): Promise<VerifiedOAuthToken | null> {
	if (!expectedResources.length) return null;
	for (const resource of expectedResources) {
		let matchedClaims: (Record<string, unknown> & { sub?: string; azp?: string; aud?: string | string[] }) | null =
			null;
		const res = await requireMcpAuth(
			auth,
			async (_r, claims) => {
				matchedClaims = claims as Record<string, unknown> & { sub?: string; azp?: string; aud?: string | string[] };
				return new Response(null, { status: 200 });
			},
			{ resource },
		)(req);
		if (res.status === 200 && matchedClaims) {
			const claims = matchedClaims as Record<string, unknown> & {
				sub?: string;
				azp?: string;
				aud?: string | string[];
			};
			if (!claims.sub) return null;
			const ctx = await auth.$context;
			const u = await ctx.internalAdapter.findUserById(claims.sub);
			if (!u) return null;
			return {
				user: { id: u.id, name: u.name, email: u.email },
				claims: { ...claims, sub: claims.sub },
				resource,
			};
		}
	}
	return null;
}

export interface EnsureSpaClientInput {
	clientId?: string;
	appName: string;
	workspaceSlug: string;
	appSlug: string;
	redirectUris: string[];
	apiBaseUrl: string;
	userId?: string;
}

export interface EnsureSpaClientResult {
	clientId: string;
	resource: string;
	redirectUris: string[];
}

/**
 * Create or update a public PKCE SPA OAuth 2.1 client bound exclusively to one app's Data API resource
 * (`<api>/api/w/:ws/apps/:app/v1`). Tokens issued to this client can never be replayed against `/mcp` or another app.
 */
export async function ensureAppSpaOAuthClient(auth: Auth, input: EnsureSpaClientInput): Promise<EnsureSpaClientResult> {
	const redirectUris = [...new Set(input.redirectUris.map((u) => u.trim()).filter(Boolean))];
	if (redirectUris.length === 0) {
		throw new ProblemError('validation', 'Provide at least one redirect URI for the external frontend.');
	}
	for (const uri of redirectUris) {
		if (!isValidRedirectUri(uri)) {
			throw new ProblemError(
				'validation',
				`'${uri}' is not a valid OAuth redirect URI (must be https:// or loopback http://, with no fragment).`,
			);
		}
	}

	const resource = appDataApiResource(input.apiBaseUrl, input.workspaceSlug, input.appSlug);
	const ctx = await auth.$context;
	const adapter = ctx.adapter;
	const now = new Date();

	// 1. Ensure the per-app protected resource exists in `oauthResource`.
	const existingResource = await adapter.findOne<{ identifier: string }>({
		model: 'oauthResource',
		where: [{ field: 'identifier', value: resource }],
	});
	if (!existingResource) {
		await adapter.create({
			model: 'oauthResource',
			data: {
				identifier: resource,
				name: `${input.appName} Data API`,
				dpopBoundAccessTokensRequired: false,
				disabled: false,
				policyVersion: 1,
				createdAt: now,
				updatedAt: now,
			},
		});
	}

	// 2. Create or update the public PKCE client.
	let clientId = input.clientId?.trim();
	const existingClient = clientId
		? await adapter.findOne<{ clientId: string }>({
				model: 'oauthClient',
				where: [{ field: 'clientId', value: clientId }],
			})
		: null;

	if (existingClient && clientId) {
		await adapter.update({
			model: 'oauthClient',
			where: [{ field: 'clientId', value: clientId }],
			update: {
				name: input.appName,
				redirectUris,
				tokenEndpointAuthMethod: 'none',
				applicationType: 'web',
				grantTypes: ['authorization_code', 'refresh_token'],
				responseTypes: ['code'],
				requirePKCE: true,
				scopes: MCP_SCOPES,
				disabled: false,
				updatedAt: now,
			},
		});
	} else {
		clientId = clientId || `spa_${randomBytes(12).toString('hex')}`;
		await adapter.create({
			model: 'oauthClient',
			data: {
				clientId,
				name: input.appName,
				redirectUris,
				tokenEndpointAuthMethod: 'none',
				applicationType: 'web',
				grantTypes: ['authorization_code', 'refresh_token'],
				responseTypes: ['code'],
				requirePKCE: true,
				scopes: MCP_SCOPES,
				disabled: false,
				skipConsent: false,
				dpopBoundAccessTokens: false,
				...(input.userId ? { userId: input.userId } : {}),
				createdAt: now,
				updatedAt: now,
			},
		});
	}

	// 3. Link the client exclusively to this app's Data API resource.
	const existingLinks = await adapter.findMany<{ id: string; clientId: string; resourceId: string }>({
		model: 'oauthClientResource',
		where: [{ field: 'clientId', value: clientId }],
	});
	const alreadyLinked = existingLinks.some((l) => l.resourceId === resource);
	if (!alreadyLinked) {
		await adapter.create({
			model: 'oauthClientResource',
			data: {
				clientId,
				resourceId: resource,
				createdAt: now,
			},
		});
	}

	return { clientId, resource, redirectUris };
}

/** Create or update Better Auth's tables (run as the owner), and let the app role use them. */
export async function migrateAuth(pool: pg.Pool, appRole: string): Promise<void> {
	if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error(`Invalid app role name '${appRole}'`);
	// The tables don't depend on the signing secret, so the migration task isn't given it.
	const { runMigrations } = await getMigrations(authConfig(pool, { secret: 'schema-migration-only' }));
	await runMigrations();
	// Auth tables have no row-level security: they are keyed by user, not workspace.
	await pool.query(`grant select, insert, update, delete on all tables in schema public to ${appRole}`);
}
