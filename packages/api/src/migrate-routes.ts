/**
 * In-place Supabase migration routes:
 * - `GET /api/migrate/handoff?token=…` (public, verifies HMAC handoff from `shareablework-scanner`)
 * - `POST /api/admin/v1/w/:ws/migrations/analyze` (pre-flight Blueprint, Gap Report & Lockdown SQL preview)
 * - `POST /api/admin/v1/w/:ws/migrations/execute` (binds Supabase tables in place, creates validated Sharable app,
 *   and in `backend` mode auto-provisions an external SPA OAuth 2.1 PKCE client + CORS allowed origins)
 */
import type { Core } from '@sharablework/core';
import { canBuild, ProblemError } from '@sharablework/metadata';
import {
	buildMigrationBlueprint,
	executeSupabaseMigration,
	type MigrationHandoff,
	MigrationModeSchema,
	verifyScannerHandoffToken,
} from '@sharablework/migrator';
import { Hono } from 'hono';
import { z } from 'zod';
import { type Auth, authUrls, ensureAppSpaOAuthClient } from './auth.ts';
import type { Env } from './context.ts';

const AnalyzeInput = z.object({
	handoffToken: z.string().min(10).optional(),
	connectionId: z.string().min(1).optional(),
	supabaseUrl: z.string().min(3).optional(),
	serviceRoleKey: z.string().min(1).optional(),
	appName: z.string().min(1).max(120).optional(),
	slug: z.string().min(1).max(60).optional(),
	revokeAuthenticatedOnLockdown: z.boolean().optional(),
});

const ExecuteInput = z.object({
	handoffToken: z.string().min(10).optional(),
	connectionId: z.string().min(1).optional(),
	supabaseUrl: z.string().min(3).optional(),
	serviceRoleKey: z.string().min(1).optional(),
	appName: z.string().min(1).max(120).optional(),
	slug: z.string().min(1).max(60).optional(),
	tables: z.array(z.string().min(1)).optional(),
	audience: z.enum(['private', 'members', 'workspace']).optional(),
	mode: MigrationModeSchema.optional(),
	frontendOrigin: z.string().min(1).optional(),
	allowedOrigins: z.array(z.string().min(1)).optional(),
	redirectUris: z.array(z.string().url()).optional(),
	revokeAuthenticatedOnLockdown: z.boolean().optional(),
});

/** Public route to inspect a signed scanner handoff before or after sign-in. */
export function publicMigrateRoutes(): Hono<Env> {
	const r = new Hono<Env>();
	r.get('/handoff', (c) => {
		const token = c.req.query('token')?.trim();
		if (!token) throw new ProblemError('validation', 'Missing scanner handoff token.');
		const handoff = verifyScannerHandoffToken(token);
		if (!handoff) throw new ProblemError('validation', 'That scanner handoff link is invalid or expired.');
		const blueprint = buildMigrationBlueprint({ handoff });
		return c.json({ handoff, blueprint });
	});
	return r;
}

/** Workspace builder routes for pre-flight analysis and executing in-place Supabase migrations. */
export function adminMigrateRoutes(core: Core, auth?: Auth, urls = authUrls()): Hono<Env> {
	const r = new Hono<Env>();

	r.post('/analyze', async (c) => {
		const p = c.get('principal');
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can run migrations.');
		const raw = await c.req.json().catch(() => null);
		const parsed = AnalyzeInput.safeParse(raw);
		if (!parsed.success) throw new ProblemError('validation', 'Invalid migration analysis request.');
		const a = parsed.data;

		let handoff: MigrationHandoff | undefined;
		if (a.handoffToken) {
			const verified = verifyScannerHandoffToken(a.handoffToken);
			if (!verified) throw new ProblemError('validation', 'That scanner handoff link is invalid or expired.');
			handoff = verified;
		}

		// Optionally connect/browse Supabase live so the blueprint reflects exact real tables & columns
		let connectionId = a.connectionId;
		let catalogTables:
			| {
					name: string;
					label: string;
					fields: { name: string; nativeName: string; type: string; labels?: string[]; hasOptions?: boolean }[];
			  }[]
			| undefined;

		if (!connectionId && a.supabaseUrl && a.serviceRoleKey) {
			connectionId = await core.connections.connectWithKey(p, 'supabase', a.serviceRoleKey, a.supabaseUrl);
		}

		if (connectionId) {
			const listed = await core.catalog.browse(p, connectionId);
			catalogTables = [];
			for (const obj of listed.slice(0, 40)) {
				const [described] = await core.catalog.browse(p, connectionId, obj.name);
				if (!described?.fields?.length) continue;
				catalogTables.push({
					name: described.name,
					label: described.label,
					fields: described.fields.map((f) => ({
						name: f.name,
						nativeName: f.source.nativeName,
						type: f.type,
						labels: f.classification?.labels,
						hasOptions: Boolean(f.options?.length),
					})),
				});
			}
		}

		const blueprint = buildMigrationBlueprint({
			appName: a.appName,
			slug: a.slug,
			supabaseUrl: a.supabaseUrl,
			handoff,
			catalogTables,
			revokeAuthenticatedOnLockdown: a.revokeAuthenticatedOnLockdown,
		});

		return c.json({ connectionId, blueprint });
	});

	r.post('/execute', async (c) => {
		const p = c.get('principal');
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can run migrations.');
		const raw = await c.req.json().catch(() => null);
		const parsed = ExecuteInput.safeParse(raw);
		if (!parsed.success) throw new ProblemError('validation', 'Invalid migration execution request.');
		const a = parsed.data;

		let handoff: MigrationHandoff | undefined;
		if (a.handoffToken) {
			const verified = verifyScannerHandoffToken(a.handoffToken);
			if (!verified) throw new ProblemError('validation', 'That scanner handoff link is invalid or expired.');
			handoff = verified;
		}

		const result = await executeSupabaseMigration(core, p, {
			connectionId: a.connectionId,
			supabaseUrl: a.supabaseUrl,
			serviceRoleKey: a.serviceRoleKey,
			appName: a.appName,
			slug: a.slug,
			tables: a.tables,
			audience: a.audience,
			mode: a.mode,
			frontendOrigin: a.frontendOrigin,
			allowedOrigins: a.allowedOrigins,
			redirectUris: a.redirectUris,
			handoff,
			revokeAuthenticatedOnLockdown: a.revokeAuthenticatedOnLockdown,
		});

		let externalFrontend:
			| {
					oauthClientId?: string;
					allowedOrigins: string[];
					redirectUris: string[];
					resource: string;
					apiBaseUrl: string;
					openApiUrl: string;
					mcpUrl: string;
			  }
			| undefined;

		if (result.mode === 'backend' || result.allowedOrigins.length > 0) {
			const wsSlug = p.workspaceSlug;
			const apiBaseUrl = `${urls.api}/api/w/${encodeURIComponent(wsSlug)}/apps/${encodeURIComponent(result.appSlug)}/v1`;
			const openApiUrl = `${apiBaseUrl}/openapi.json`;
			const mcpUrl = `${urls.api}/mcp/w/${encodeURIComponent(wsSlug)}/apps/${encodeURIComponent(result.appSlug)}`;
			let oauthClientId: string | undefined;
			let redirectUris = result.redirectUris;
			if (auth && redirectUris.length > 0) {
				const spa = await ensureAppSpaOAuthClient(auth, {
					appName: result.appName,
					workspaceSlug: wsSlug,
					appSlug: result.appSlug,
					redirectUris,
					apiBaseUrl: urls.api,
					userId: c.get('user').id,
				});
				oauthClientId = spa.clientId;
				redirectUris = spa.redirectUris;
				await core.definitions.put(
					p,
					'app',
					result.appSlug,
					{
						api: {
							enabled: true,
							allowedOrigins: result.allowedOrigins,
							oauthClientId: spa.clientId,
							redirectUris: spa.redirectUris,
						},
					},
					{ origin: 'assistant', summary: 'Auto-configured external frontend OAuth PKCE client' },
				);
			}
			externalFrontend = {
				...(oauthClientId ? { oauthClientId } : {}),
				allowedOrigins: result.allowedOrigins,
				redirectUris,
				resource: apiBaseUrl,
				apiBaseUrl,
				openApiUrl,
				mcpUrl,
			};
		}

		return c.json({ ...result, ...(externalFrontend ? { externalFrontend } : {}) }, 201);
	});

	return r;
}
