/**
 * Single sign-on and SCIM over HTTP (§11.1).
 *
 * - Admin API (`/api/admin/v1/w/:ws/sso`, `/scim-tokens`): workspace admins set up their identity provider. The
 *   provider is registered with Better Auth's SSO plugin from here, server-side; its own management routes are
 *   closed (`SSO_MANAGEMENT_PATHS`). Sign-ins start working once the domain's TXT record proves the workspace owns it.
 * - SCIM 2.0 (`/api/scim/v2`): the identity provider's calls, with a workspace's SCIM token.
 */
import { type Core, IdentityService, ScimError, validatePublicHttpsUrl } from '@sharablework/core';
import { ProblemError } from '@sharablework/metadata';
import { type Context, Hono } from 'hono';
import type { Auth } from './auth.ts';
import { assertFeatureAllowed } from './billing/entitlements.ts';
import { type Env, jsonBody } from './context.ts';

interface Urls {
	api: string;
	web: string;
}

/** Better Auth's SSO endpoints and adapter, which the plugin adds without types on `auth.api`. */
interface SsoApi {
	registerSSOProvider(a: { body: Record<string, unknown>; headers: Headers }): Promise<unknown>;
}
interface Adapter {
	findOne(a: { model: string; where: { field: string; value: unknown }[] }): Promise<Record<string, unknown> | null>;
	create(a: { model: string; data: Record<string, unknown> }): Promise<unknown>;
	delete(a: { model: string; where: { field: string; value: unknown }[] }): Promise<void>;
	update(a: {
		model: string;
		where: { field: string; value: unknown }[];
		update: Record<string, unknown>;
	}): Promise<unknown>;
}

async function adapter(auth: Auth): Promise<Adapter> {
	return (await auth.$context).adapter as unknown as Adapter;
}

function urlsFor(urls: Urls, providerId: string | null) {
	return {
		signIn: `${urls.web}/sign-in`,
		scimBase: `${urls.api}/api/scim/v2`,
		...(providerId
			? {
					oidcRedirect: `${urls.api}/api/auth/sso/callback/${providerId}`,
					samlAcs: `${urls.api}/api/auth/sso/saml2/sp/acs/${providerId}`,
					samlMetadata: `${urls.api}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`,
					samlEntityId: `${urls.api}/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`,
				}
			: {}),
	};
}

export function identityAdminRoutes(
	admin: Hono<Env>,
	core: Core,
	auth: Auth,
	urls: Urls,
	billingEnabled = false,
): void {
	const view = async (c: Context<Env>) => {
		const p = c.get('principal');
		const sso = await core.identity.sso(p);
		return {
			sso,
			urls: urlsFor(urls, sso?.providerId ?? IdentityService.providerIdFor(p.workspaceSlug)),
			scimTokens: await core.identity.scimTokens(p),
		};
	};
	admin.get('/sso', async (c) => c.json(await view(c)));
	admin.put('/sso', async (c) => {
		const p = c.get('principal');
		// Admins only, before anything reaches Better Auth.
		await core.identity.scimTokens(p);
		await assertFeatureAllowed(core.db, p.workspaceId, 'ssoScim', billingEnabled);
		const b = await jsonBody(c);
		const kind = b.kind === 'saml' ? 'saml' : 'oidc';
		const domain = String(b.domain ?? '');
		const providerId = IdentityService.providerIdFor(p.workspaceSlug);
		const str = (k: string) =>
			typeof b[k] === 'string' && (b[k] as string).trim() ? (b[k] as string).trim() : undefined;
		let config: Record<string, unknown>;
		let issuer: string | undefined;
		if (kind === 'oidc') {
			issuer = str('issuer');
			const clientId = str('clientId');
			const clientSecret = str('clientSecret');
			if (!issuer || !clientId || !clientSecret)
				throw new ProblemError(
					'validation',
					'Give the issuer address, client ID and client secret from the identity provider.',
				);
			const discoveryEndpoint =
				str('discoveryEndpoint') ?? `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
			await validatePublicHttpsUrl(issuer, 'Issuer URL');
			await validatePublicHttpsUrl(discoveryEndpoint, 'Discovery endpoint URL');
			config = {
				oidcConfig: {
					clientId,
					clientSecret,
					discoveryEndpoint,
					pkce: true,
				},
			};
		} else {
			const metadata = str('metadataXml');
			const entryPoint = str('entryPoint');
			const cert = str('cert');
			issuer = str('issuer');
			if (!entryPoint || !issuer || (!metadata && !cert))
				throw new ProblemError(
					'validation',
					"Give the identity provider's sign-in URL, its entity ID, and its certificate or metadata XML.",
				);
			await validatePublicHttpsUrl(entryPoint, 'SAML sign-in URL');
			if (/^https?:\/\//i.test(issuer)) await validatePublicHttpsUrl(issuer, 'SAML issuer URL');
			const sp = urlsFor(urls, providerId);
			config = {
				samlConfig: {
					entryPoint,
					...(cert ? { cert } : {}),
					callbackUrl: sp.samlAcs,
					audience: sp.samlEntityId,
					idpMetadata: metadata ? { metadata } : { entityID: issuer, ...(cert ? { cert } : {}) },
					spMetadata: { entityID: sp.samlEntityId },
					wantAssertionsSigned: true,
				},
			};
		}
		// Replace the workspace's provider: keep previous record so we restore it if registration fails.
		const a = await adapter(auth);
		const prev = await a
			.findOne({ model: 'ssoProvider', where: [{ field: 'providerId', value: providerId }] })
			.catch(() => null);
		await a.delete({ model: 'ssoProvider', where: [{ field: 'providerId', value: providerId }] });
		try {
			await (auth.api as unknown as SsoApi).registerSSOProvider({
				body: { providerId, issuer, domain, ...config },
				headers: c.req.raw.headers,
			});
		} catch (e) {
			if (prev) await a.create({ model: 'ssoProvider', data: prev }).catch(() => undefined);
			const message = (e as { body?: { message?: string }; message?: string }).body?.message ?? (e as Error).message;
			throw new ProblemError('validation', `The identity provider's settings didn't work: ${message}`);
		}
		const saved = await core.identity.saveSso(p, {
			providerId,
			kind,
			domain,
			...(typeof b.defaultRole === 'string' ? { defaultRole: b.defaultRole } : {}),
		});
		await a.update({
			model: 'ssoProvider',
			where: [{ field: 'providerId', value: providerId }],
			update: { domainVerified: saved.verified },
		});
		return c.json(await view(c));
	});
	admin.post('/sso/verify', async (c) => {
		const s = await core.identity.verifyDomain(c.get('principal'));
		await (await adapter(auth)).update({
			model: 'ssoProvider',
			where: [{ field: 'providerId', value: s.providerId }],
			update: { domainVerified: true },
		});
		return c.json(await view(c));
	});
	admin.delete('/sso', async (c) => {
		const providerId = await core.identity.removeSso(c.get('principal'));
		if (providerId)
			await (await adapter(auth)).delete({ model: 'ssoProvider', where: [{ field: 'providerId', value: providerId }] });
		return c.body(null, 204);
	});
	admin.post('/scim-tokens', async (c) => {
		const p = c.get('principal');
		await assertFeatureAllowed(core.db, p.workspaceId, 'ssoScim', billingEnabled);
		const b = await jsonBody(c);
		return c.json(await core.identity.createScimToken(p, String(b.label ?? '')), 201);
	});
	admin.delete('/scim-tokens/:id', async (c) => {
		await core.identity.revokeScimToken(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
}

const SCIM_JSON = 'application/scim+json';

/** SCIM 2.0 for identity providers (Okta, Entra ID, Google…): the Users resource, with a workspace's SCIM token. */
export function scimRoutes(core: Core, urls: Urls): Hono {
	const r = new Hono<{ Variables: { workspaceId: string } }>();
	const base = `${urls.api}/api/scim/v2`;
	const send = (c: Context, body: unknown, status = 200) =>
		c.body(JSON.stringify(body), status as never, { 'content-type': SCIM_JSON });
	r.onError((e, c) => {
		const err =
			e instanceof ScimError
				? e
				: new ScimError(
						e instanceof SyntaxError ? 400 : 500,
						e instanceof SyntaxError ? 'The body is not JSON.' : 'Something went wrong.',
					);
		if (!(e instanceof ScimError) && !(e instanceof SyntaxError)) console.error('SCIM', e);
		return send(c, err.body(), err.status);
	});
	r.use('*', async (c, next) => {
		const token = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
		c.set('workspaceId', await core.identity.scimWorkspace(token));
		await next();
	});
	const body = async (c: Context) => {
		const text = await c.req.text();
		const v = text ? JSON.parse(text) : {};
		if (!v || typeof v !== 'object' || Array.isArray(v))
			throw new ScimError(400, 'Send a JSON object.', 'invalidSyntax');
		return v as Record<string, unknown>;
	};
	r.get('/ServiceProviderConfig', (c) =>
		send(c, {
			schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
			patch: { supported: true },
			bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
			filter: { supported: true, maxResults: 200 },
			changePassword: { supported: false },
			sort: { supported: false },
			etag: { supported: false },
			authenticationSchemes: [
				{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A SCIM token from the workspace’s settings' },
			],
		}),
	);
	r.get('/ResourceTypes', (c) =>
		send(c, {
			schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
			totalResults: 2,
			Resources: [
				{
					schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
					id: 'User',
					name: 'User',
					endpoint: '/Users',
					schema: 'urn:ietf:params:scim:schemas:core:2.0:User',
				},
				{
					schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
					id: 'Group',
					name: 'Group',
					endpoint: '/Groups',
					schema: 'urn:ietf:params:scim:schemas:core:2.0:Group',
				},
			],
		}),
	);
	// SCIM 2.0 /Groups provisioning (Phase 12a)
	r.get('/Groups', async (c) =>
		send(
			c,
			await core.groups.listScimGroups(c.get('workspaceId'), base, {
				...(c.req.query('filter') ? { filter: c.req.query('filter') } : {}),
			}),
		),
	);
	r.post('/Groups', async (c) =>
		send(c, await core.groups.createScimGroup(c.get('workspaceId'), base, await body(c)), 201),
	);
	r.get('/Groups/:id', async (c) =>
		send(c, await core.groups.getScimGroup(c.get('workspaceId'), base, c.req.param('id'))),
	);
	r.put('/Groups/:id', async (c) =>
		send(c, await core.groups.replaceScimGroup(c.get('workspaceId'), base, c.req.param('id'), await body(c))),
	);
	r.patch('/Groups/:id', async (c) =>
		send(c, await core.groups.patchScimGroup(c.get('workspaceId'), base, c.req.param('id'), await body(c))),
	);
	r.delete('/Groups/:id', async (c) => {
		await core.groups.deleteScimGroup(c.get('workspaceId'), c.req.param('id'));
		return c.body(null, 204);
	});
	r.get('/Users', async (c) =>
		send(
			c,
			await core.identity.listUsers(c.get('workspaceId'), base, {
				...(c.req.query('filter') ? { filter: c.req.query('filter') } : {}),
				...(c.req.query('startIndex') ? { startIndex: Number(c.req.query('startIndex')) } : {}),
				...(c.req.query('count') ? { count: Number(c.req.query('count')) } : {}),
			}),
		),
	);
	r.post('/Users', async (c) =>
		send(c, await core.identity.createUser(c.get('workspaceId'), base, await body(c)), 201),
	);
	r.get('/Users/:id', async (c) => send(c, await core.identity.getUser(c.get('workspaceId'), base, c.req.param('id'))));
	r.put('/Users/:id', async (c) =>
		send(c, await core.identity.replaceUser(c.get('workspaceId'), base, c.req.param('id'), await body(c))),
	);
	r.patch('/Users/:id', async (c) =>
		send(c, await core.identity.patchUser(c.get('workspaceId'), base, c.req.param('id'), await body(c))),
	);
	r.delete('/Users/:id', async (c) => {
		await core.identity.deleteUser(c.get('workspaceId'), c.req.param('id'));
		return c.body(null, 204);
	});
	return r as unknown as Hono;
}
