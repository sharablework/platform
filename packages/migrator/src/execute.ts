/**
 * Executes an in-place Supabase migration into Sharable using Sharable's own Core services:
 * 1. Connects (or reuses) a Supabase connection (`connectors/supabase`, encrypted in KMS).
 * 2. Installs selected tables as `live` connected tables (zero data copying!), with uniform types,
 *    automatic PII classification, Record Types, and List/Detail/Form views.
 * 3. Enables safe App MCP defaults (`ai.expose: true`, `ai.confirmWrites: true`) and builds a clean
 *    Sharable App definition with navigation and workspace-safe audience.
 * 4. Runs `validateDraft` + `reviewDesign` and returns the live preview link + Supabase Lockdown SQL.
 */

import { type Core, type DesignReview, type RecordPrincipal, reviewDesign } from '@sharablework/core';
import {
	defaultRedirectUrisForOrigins,
	isValidAllowedOrigin,
	type NavItem,
	ProblemError,
	toApiName,
} from '@sharablework/metadata';
import { buildMigrationBlueprint, type MigrationBlueprint } from './blueprint.ts';
import type { MigrationHandoff, MigrationMode } from './handoff.ts';
import { generateSupabaseLockdownSql } from './lockdown.ts';

export interface ExecuteMigrationInput {
	/** Existing Supabase connection id/name in this workspace, OR provide `supabaseUrl` + `serviceRoleKey`. */
	connectionId?: string;
	supabaseUrl?: string;
	serviceRoleKey?: string;
	/** Optional display name & slug for the new Sharable app. */
	appName?: string;
	slug?: string;
	/** Specific native Supabase table names to bind in place (defaults to all tables in the Supabase schema). */
	tables?: string[];
	audience?: 'private' | 'members' | 'workspace';
	/** Dual-mode migration: `'backend'` keeps external frontend + locks down backend; `'blocks'` builds Sharable UI blocks. */
	mode?: MigrationMode;
	/** External frontend origin (e.g. `https://my-app.lovable.app`) for `'backend'` mode CORS & OAuth PKCE. */
	frontendOrigin?: string;
	/** Explicit allowed CORS origins for `'backend'` mode. */
	allowedOrigins?: string[];
	/** Explicit OAuth 2.1 PKCE redirect URIs for `'backend'` mode. */
	redirectUris?: string[];
	/** Optional verified handoff payload from `shareablework-scanner`. */
	handoff?: MigrationHandoff;
	revokeAuthenticatedOnLockdown?: boolean;
}

export interface InstalledMigrationTable {
	nativeName: string;
	tableName: string;
	recordType: string;
	created: boolean;
}

export interface ExecuteMigrationResult {
	appSlug: string;
	appName: string;
	mode: MigrationMode;
	allowedOrigins: string[];
	redirectUris: string[];
	connectionId: string;
	installedTables: InstalledMigrationTable[];
	validation: { ok: boolean; errors: { path?: string; message: string }[] };
	designReview: DesignReview;
	blueprint: MigrationBlueprint;
	lockdownSql: string;
	previewPath: string;
	buildPath: string;
}

function extractOriginCandidate(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (isValidAllowedOrigin(trimmed)) return trimmed;
	try {
		const u = new URL(trimmed);
		if (isValidAllowedOrigin(u.origin)) return u.origin;
	} catch {
		// not a URL
	}
	return undefined;
}

function makeSlug(raw: string): string {
	const s = raw
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
	return s && /^[a-z0-9]/.test(s) ? s : 'migrated-app';
}

export async function executeSupabaseMigration(
	core: Core,
	principal: RecordPrincipal & { workspaceSlug: string },
	input: ExecuteMigrationInput,
): Promise<ExecuteMigrationResult> {
	if (
		principal.workspaceRole !== 'owner' &&
		principal.workspaceRole !== 'admin' &&
		principal.workspaceRole !== 'builder'
	)
		throw new ProblemError('forbidden', 'Only builders can execute migrations.');
	// 1. Resolve or create the Supabase connection
	let connectionId = input.connectionId;
	if (!connectionId) {
		if (!input.supabaseUrl || !input.serviceRoleKey) {
			throw new ProblemError(
				'validation',
				'Provide either an existing Supabase connection or your Supabase project URL and service_role key.',
			);
		}
		connectionId = await core.connections.connectWithKey(
			principal,
			'supabase',
			input.serviceRoleKey,
			input.supabaseUrl,
		);
	}

	// 2. Browse live Supabase catalog and select tables to bind in place
	const listed = await core.catalog.browse(principal, connectionId);
	if (listed.length === 0) {
		throw new ProblemError('validation', 'No tables were found in this Supabase project’s exposed schema.');
	}

	const wanted = input.tables?.length ? new Set(input.tables) : null;
	const chosenObjects = wanted ? listed.filter((o) => wanted.has(o.name)) : listed;
	if (chosenObjects.length === 0) {
		throw new ProblemError('validation', 'None of the selected tables exist in this Supabase project.');
	}

	// Describe each chosen table so the Blueprint has full field + classification info
	const catalogTables = [];
	for (const obj of chosenObjects) {
		const [described] = await core.catalog.browse(principal, connectionId, obj.name);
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

	// 3. Install each table as a live connected table (keeps all data in place in Supabase!)
	const installedTables: InstalledMigrationTable[] = [];
	for (const ct of catalogTables) {
		const res = await core.catalog.install(
			principal,
			{ connection: connectionId, object: ct.name, storage: 'live' },
			{ origin: 'assistant', summary: `Connected Supabase table ${ct.name} in place` },
		);
		installedTables.push({
			nativeName: ct.name,
			tableName: res.table,
			recordType: res.table,
			created: res.created,
		});

		// Enable safe App MCP defaults (expose with write confirmation proposals)
		const snap = await core.definitions.snapshot(principal);
		const rt = snap.recordType(res.table);
		if (rt) {
			await core.definitions.put(
				principal,
				'recordType',
				res.table,
				{
					...rt,
					ai: {
						...rt.ai,
						expose: true,
						confirmWrites: { create: true, update: true, delete: true },
					},
				},
				{ origin: 'assistant', summary: `Enabled governed AI access on ${rt.pluralLabel}` },
			);
		}
	}

	// 4. Create a unique slug & build the Sharable App definition
	const baseAppName = input.appName?.trim() || input.handoff?.appName?.trim() || 'Migrated Supabase App';
	const snap = await core.definitions.snapshot(principal);
	const baseSlug = makeSlug(input.slug?.trim() || baseAppName);
	let appSlug = baseSlug;
	for (let n = 2; snap.apps.has(appSlug); n++) appSlug = `${baseSlug}-${n}`;

	const dataTypes = installedTables.map((t) => t.recordType);
	const navigation: NavItem[] = installedTables.map((t) => ({
		kind: 'view',
		view: `${t.recordType}_list`,
	}));
	const audienceKind = input.audience ?? 'workspace';
	const mode: MigrationMode = input.mode ?? input.handoff?.mode ?? 'blocks';

	const originCandidates = [
		...(input.allowedOrigins ?? []),
		...(input.frontendOrigin ? [input.frontendOrigin] : []),
		...(mode === 'backend' && input.handoff?.target ? [input.handoff.target] : []),
	]
		.map((x) => extractOriginCandidate(x))
		.filter((x): x is string => Boolean(x));
	const allowedOrigins = [...new Set(originCandidates)];
	const redirectUris =
		input.redirectUris && input.redirectUris.length > 0
			? [...new Set(input.redirectUris.map((u) => u.trim()).filter(Boolean))]
			: defaultRedirectUrisForOrigins(allowedOrigins);

	await core.definitions.put(
		principal,
		'app',
		appSlug,
		{
			name: baseAppName,
			description: `Migrated in place on Supabase${input.handoff ? ` (from ${input.handoff.platform})` : ''}.`,
			assets: dataTypes,
			navigation,
			audience: { kind: audienceKind },
			...(mode === 'backend' || allowedOrigins.length > 0
				? {
						api: {
							enabled: true,
							...(allowedOrigins.length ? { allowedOrigins } : {}),
							...(redirectUris.length ? { redirectUris } : {}),
						},
					}
				: {}),
		},
		{ origin: 'assistant', summary: `Created Sharable app ${baseAppName} over connected Supabase tables` },
	);

	// 5. Validate draft & run Sharable's Design Review
	const validationRaw = await core.versions.validateDraft(principal, appSlug);
	const runtime = await core.apps.runtime(principal, appSlug, { draft: true });
	const designReview = reviewDesign(runtime);

	const blueprint = buildMigrationBlueprint({
		appName: baseAppName,
		slug: appSlug,
		supabaseUrl: input.supabaseUrl ?? input.handoff?.supabaseUrl,
		handoff: input.handoff,
		catalogTables,
		revokeAuthenticatedOnLockdown: input.revokeAuthenticatedOnLockdown ?? true,
	});

	const lockdownSql = generateSupabaseLockdownSql({
		tables: installedTables.map((t) => t.nativeName),
		revokeAuthenticated: input.revokeAuthenticatedOnLockdown ?? true,
	});

	return {
		appSlug,
		appName: baseAppName,
		mode,
		allowedOrigins,
		redirectUris,
		connectionId,
		installedTables,
		validation: {
			ok: validationRaw.ok,
			errors: validationRaw.errors.map((e) => ({ path: e.path, message: e.message })),
		},
		designReview,
		blueprint,
		lockdownSql,
		previewPath: `/w/${principal.workspaceSlug}/p/${appSlug}`,
		buildPath: `/w/${principal.workspaceSlug}/build?app=${encodeURIComponent(appSlug)}`,
	};
}

export { toApiName };
