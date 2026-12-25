/**
 * Complete app deletion: read-only preflight dependency analysis (`planDelete`) and three-phase permanent deletion
 * (`deleteApp`) that protects shared Library assets, cross-app references (draft and live), reverse references from
 * other tables/pipelines, cross-workspace table shares, and legally held records.
 */
import type { Db, Tx } from '@sharablework/database';
import {
	type AppDef,
	type DefinitionKind,
	type FieldDef,
	type Principal,
	ProblemError,
	type TableDef,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import { audit } from './audit.ts';
import { appRealtimeTopic } from './comments.ts';
import { KIND_WORDS } from './definitions.ts';
import { ownsFunction } from './functions/actions.ts';
import { deploymentName } from './functions/service.ts';
import { type AssetKey, appGraph, assetKey, dependenciesOf, KIND_ORDER } from './graph.ts';
import { isAppBuilder } from './records/access.ts';
import { countTableRecordsAllEnvs, purgeTablesRecords } from './records/counts.ts';
import { findSubject } from './records/privacy.ts';
import { Snapshot } from './snapshot.ts';

export interface AppDeleteBlocker {
	code: 'legal_hold';
	message: string;
	tables?: string[];
}

export interface AppDeleteTableItem {
	id: string;
	name: string;
	label: string;
	storage: TableDef['storage'];
	recordCount: number;
	environmentCounts: Record<string, number>;
}

export interface AppDeleteAssetItem {
	id: string;
	kind: DefinitionKind;
	name: string;
	label: string;
}

export interface AppDeleteKeptItem {
	kind: DefinitionKind;
	name: string;
	label: string;
	reasons: string[];
}

export interface AppDeletePlan {
	app: { id: string; slug: string; name: string; published: boolean };
	canDelete: boolean;
	blockers: AppDeleteBlocker[];
	willDelete: {
		tables: AppDeleteTableItem[];
		assets: AppDeleteAssetItem[];
		versions: number;
		peopleWithAccess: number;
		recordGrants: number;
		apiKeys: number;
		webhooks: number;
		customDomains: string[];
		githubRepo?: string;
		conversations: number;
		runningLongTasks: number;
	};
	willKeep: AppDeleteKeptItem[];
}

export interface AppDeleteResult {
	deleted: true;
	app: { id: string; slug: string; name: string };
	deletedAssets: { kind: DefinitionKind; name: string }[];
	keptAssets: { kind: DefinitionKind; name: string; reasons: string[] }[];
	recordCounts: Record<string, number>;
	detachedDomains: string[];
}

export interface AppDeleteOptions {
	keepTables?: string[];
}

export interface AppDeleteConfirmOptions extends AppDeleteOptions {
	/** Must match the app's slug to prevent accidental deletion. */
	confirm: string;
}

export interface AppDeleteHooks {
	evictVersions?: (versionIds: string[]) => void;
	onDeleted?: (workspaceId: string) => void;
}

/** Whether a principal may permanently delete an app: any builder of the app (owner, co-builder, admin), never API keys. */
export function canDeleteApp(p: Principal, app: AppDef): boolean {
	return !p.apiKey && isAppBuilder(p, app);
}

const ALL_KINDS_ORDER: DefinitionKind[] = [...KIND_ORDER, 'pipeline', 'connector'];

function splitAssetKey(key: AssetKey): { kind: DefinitionKind; name: string } {
	const i = key.indexOf(':');
	return { kind: key.slice(0, i) as DefinitionKind, name: key.slice(i + 1) };
}

function labelOf(snap: Snapshot, kind: DefinitionKind, name: string): string {
	const def = snap.authored(kind, name) as { pluralLabel?: string; label?: string; name?: string } | undefined;
	return def?.pluralLabel ?? def?.label ?? name;
}

/** Fields on a table carrying PII classification (same filter as `PrivacyService`). */
function piiFields(table: TableDef): FieldDef[] {
	return table.fields.filter(
		(f) => !f.computed && !f.formula && !f.lookup && !f.rollup && Boolean(f.classification?.labels.includes('pii')),
	);
}

interface ComputedPlan {
	plan: AppDeletePlan;
	app: AppDef;
	toDeleteKeys: AssetKey[];
	toDeleteIds: string[];
	toDeleteTables: TableDef[];
	toDeleteRecordTypeNames: string[];
	toDeletePipelineIds: string[];
	toDeletePipelineNames: string[];
	toDeleteFunctionNames: string[];
	toKeepKeys: AssetKey[];
	keptReasons: Map<AssetKey, string[]>;
}

export class AppDeleteService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly hooks: AppDeleteHooks = {},
	) {}

	/** Read-only preflight analysis: what will be deleted, what is protected and why, and any blockers. */
	async plan(p: Principal, appRef: string, opts: AppDeleteOptions = {}): Promise<AppDeletePlan> {
		const computed = await this.compute(p, appRef, opts);
		return computed.plan;
	}

	/** Permanently delete an app, its exclusive definitions and data, and all app-scoped integrations. */
	async remove(p: Principal, appRef: string, opts: AppDeleteConfirmOptions): Promise<AppDeleteResult> {
		const computed = await this.compute(p, appRef, { keepTables: opts.keepTables });
		const { plan, app } = computed;
		if (!plan.canDelete) {
			throw new ProblemError('forbidden', "Only this app's builders can delete it.");
		}
		if (opts.confirm.trim() !== app.slug) {
			throw new ProblemError('validation', `Type '${app.slug}' to confirm deleting this app.`, [
				{ path: 'confirm', code: 'mismatch', message: `Expected '${app.slug}'.` },
			]);
		}
		if (plan.blockers.length > 0) {
			throw new ProblemError(
				'conflict',
				plan.blockers.map((b) => b.message).join(' '),
				plan.blockers.map((b) => ({ path: 'app', code: b.code, message: b.message })),
			);
		}

		// Phase 1: External detach & stop running tasks BEFORE mutating the database.
		const domainRows = await this.db
			.systemRead('app-delete-domains')
			.run((tx) =>
				tx
					.selectFrom('site_domains')
					.select(['domain', 'ref'])
					.where('workspace_id', '=', p.workspaceId)
					.where('app_id', '=', app.id)
					.execute(),
			);
		const detachedDomains: string[] = [];
		for (const row of domainRows) {
			if (this.host.domains) {
				await this.host.domains.detach(row.ref);
			}
			detachedDomains.push(row.domain);
		}

		const longRuns = await this.db
			.systemRead('app-delete-long-runs')
			.run((tx) =>
				tx
					.selectFrom('function_runs')
					.select(['id', 'long_ref'])
					.where('workspace_id', '=', p.workspaceId)
					.where('app_id', '=', app.id)
					.where('status', '=', 'running')
					.where('long_ref', 'is not', null)
					.execute(),
			);
		for (const r of longRuns) {
			if (r.long_ref && this.host.longRuns) {
				await this.host.longRuns
					.stop(r.long_ref)
					.catch((e) => console.error('Failed to stop long run on app delete', e));
			}
		}

		// Phase 2: Atomic database cleanup across all environments in this workspace.
		const wsId = p.workspaceId;
		const recordCounts: Record<string, number> = Object.fromEntries(
			plan.willDelete.tables.map((t) => [t.name, t.recordCount]),
		);
		const deletedAssetsSummary = [
			...plan.willDelete.tables.map((t) => ({ kind: 'table' as DefinitionKind, name: t.name })),
			...plan.willDelete.assets.map((a) => ({ kind: a.kind, name: a.name })),
		];
		const keptAssetsSummary = plan.willKeep.map((k) => ({ kind: k.kind, name: k.name, reasons: k.reasons }));

		const postCleanup = await this.db.systemWrite('app-delete').run(async (tx) => {
			// Gather all environments and published function names so every function deployment is cleaned up.
			const envs = await tx.selectFrom('environments').select('name').where('workspace_id', '=', wsId).execute();
			const envNames = envs.length ? envs.map((e) => e.name) : ['production'];

			const versions = await tx
				.selectFrom('app_versions')
				.select(['id', 'local'])
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', app.id)
				.execute();
			const versionIds = versions.map((v) => v.id);

			const fnNames = new Set(computed.toDeleteFunctionNames);
			for (const v of versions) {
				for (const item of v.local as { kind: string; name: string }[]) {
					if (item.kind === 'function' && !computed.keptReasons.has(assetKey('function', item.name))) {
						fnNames.add(item.name);
					}
				}
			}
			const depNames: string[] = [];
			for (const env of envNames) {
				for (const fn of fnNames) depNames.push(deploymentName(wsId, env, app.slug, fn));
			}

			const removedDeployments = depNames.length
				? await tx
						.selectFrom('function_deployments')
						.select(['name', 'hash', 'ref'])
						.where('workspace_id', '=', wsId)
						.where('name', 'in', depNames)
						.execute()
				: [];

			// 1. Clear scope on any kept definitions previously stamped to this app so they don't dangle.
			const allDeletedDefIds = [...computed.toDeleteIds, app.id];
			await tx
				.updateTable('definitions')
				.set({ scope: null })
				.where('workspace_id', '=', wsId)
				.where('scope', '=', app.id)
				.where('id', 'not in', allDeletedDefIds)
				.execute();

			// 2. Delete app-scoped rows.
			await tx.deleteFrom('app_live').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();
			await tx.deleteFrom('app_versions').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();
			await tx
				.deleteFrom('app_contract_sunsets')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', app.id)
				.execute();
			await tx
				.deleteFrom('upgrade_notices')
				.where('workspace_id', '=', wsId)
				.where('consumer_app', '=', app.id)
				.execute();
			await tx.deleteFrom('app_access').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();

			const delRecordGrants = tx.deleteFrom('record_grants').where('workspace_id', '=', wsId);
			if (computed.toDeleteRecordTypeNames.length) {
				await delRecordGrants
					.where((eb) => eb.or([eb('app_id', '=', app.id), eb('record_type', 'in', computed.toDeleteRecordTypeNames)]))
					.execute();
			} else {
				await delRecordGrants.where('app_id', '=', app.id).execute();
			}

			await tx.deleteFrom('invitations').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();

			const accessRequests = await tx
				.deleteFrom('access_requests')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', app.id)
				.returning('id')
				.execute();
			const accessReqIds = accessRequests.map((r) => r.id);

			await tx.deleteFrom('link_tokens').where('workspace_id', '=', wsId).where('app_slug', '=', app.slug).execute();
			await tx.deleteFrom('api_keys').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();

			const webhookRows = await tx
				.selectFrom('webhooks')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', app.id)
				.execute();
			const webhookIds = webhookRows.map((w) => w.id);
			if (webhookIds.length) {
				await tx
					.deleteFrom('webhook_deliveries')
					.where('workspace_id', '=', wsId)
					.where('webhook_id', 'in', webhookIds)
					.execute();
				await tx.deleteFrom('webhooks').where('workspace_id', '=', wsId).where('id', 'in', webhookIds).execute();
			}

			await tx.deleteFrom('site_domains').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();
			await tx.deleteFrom('github_links').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();
			await tx.deleteFrom('record_files').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();

			const delApprovals = tx.deleteFrom('record_approvals').where('workspace_id', '=', wsId);
			if (computed.toDeleteRecordTypeNames.length) {
				await delApprovals
					.where((eb) => eb.or([eb('app_id', '=', app.id), eb('record_type', 'in', computed.toDeleteRecordTypeNames)]))
					.execute();
			} else {
				await delApprovals.where('app_id', '=', app.id).execute();
			}

			await tx
				.deleteFrom('proposals')
				.where('workspace_id', '=', wsId)
				.where((eb) => eb.or([eb('app', '=', app.slug), eb('app', '=', app.id)]))
				.execute();

			await tx.deleteFrom('function_runs').where('workspace_id', '=', wsId).where('app_id', '=', app.id).execute();
			if (depNames.length) {
				await tx
					.deleteFrom('function_deployments')
					.where('workspace_id', '=', wsId)
					.where('name', 'in', depNames)
					.execute();
			}

			await tx
				.deleteFrom('assistant_conversations')
				.where('workspace_id', '=', wsId)
				.where('app_slug', '=', app.slug)
				.execute();

			// Clean up notifications for deleted access requests or direct links into this app.
			const wsRow = await tx.selectFrom('workspaces').select('slug').where('id', '=', wsId).executeTakeFirst();
			const appLinkPrefix = wsRow ? `/w/${wsRow.slug}/a/${app.slug}` : null;
			const buildLinkQuery = `app=${encodeURIComponent(app.slug)}`;
			await tx
				.deleteFrom('notifications')
				.where('workspace_id', '=', wsId)
				.where((eb) => {
					const conds = [];
					if (accessReqIds.length) conds.push(eb('ref', 'in', accessReqIds));
					if (appLinkPrefix) {
						conds.push(eb('link', '=', appLinkPrefix));
						conds.push(eb('link', 'like', `${appLinkPrefix}/%`));
						conds.push(eb('link', 'like', `${appLinkPrefix}?%`));
					}
					conds.push(eb('link', 'like', `%?${buildLinkQuery}`));
					conds.push(eb('link', 'like', `%?${buildLinkQuery}&%`));
					conds.push(eb('link', 'like', `%&${buildLinkQuery}`));
					conds.push(eb('link', 'like', `%&${buildLinkQuery}&%`));
					return eb.or(conds);
				})
				.execute();

			await tx.deleteFrom('record_trail_counts').where('workspace_id', '=', wsId).where('app', '=', app.slug).execute();

			// 3. Delete data for exclusively deleted tables across all environments.
			const tableIds = computed.toDeleteTables.map((t) => t.id);
			const tableNames = computed.toDeleteTables.map((t) => t.name);
			if (tableIds.length) {
				await purgeTablesRecords(tx, wsId, tableIds);
				await tx
					.deleteFrom('record_comments')
					.where('workspace_id', '=', wsId)
					.where('table_id', 'in', tableIds)
					.execute();
				await tx.deleteFrom('streams').where('workspace_id', '=', wsId).where('table_id', 'in', tableIds).execute();
				await tx
					.deleteFrom('runs')
					.where('workspace_id', '=', wsId)
					.where('kind', '=', 'stream')
					.where('target', 'in', tableIds)
					.execute();
			}
			const pipelineTargets = [...computed.toDeletePipelineIds, ...computed.toDeletePipelineNames];
			if (pipelineTargets.length) {
				await tx
					.deleteFrom('runs')
					.where('workspace_id', '=', wsId)
					.where('kind', '=', 'pipeline')
					.where('target', 'in', pipelineTargets)
					.execute();
			}
			await sql`delete from runs where workspace_id = ${wsId} and kind = 'export' and result->>'app' = ${app.slug}`.execute(
				tx,
			);
			if (tableNames.length) {
				await tx.deleteFrom('imports').where('workspace_id', '=', wsId).where('table_name', 'in', tableNames).execute();
			}

			// 4. Hard-delete definitions, their change requests, and their change log (avoiding broken undo entries).
			await tx
				.deleteFrom('change_requests')
				.where('workspace_id', '=', wsId)
				.where('definition_id', 'in', allDeletedDefIds)
				.execute();
			await tx
				.deleteFrom('definition_changes')
				.where('workspace_id', '=', wsId)
				.where('definition_id', 'in', allDeletedDefIds)
				.execute();
			await tx.deleteFrom('definitions').where('workspace_id', '=', wsId).where('id', 'in', allDeletedDefIds).execute();

			// Check which deployment hashes are still referenced anywhere before unlinking local files.
			const uniqueHashes = [...new Set(removedDeployments.map((d) => d.hash))];
			const stillUsedHashes = uniqueHashes.length
				? new Set(
						(
							await tx.selectFrom('function_deployments').select('hash').where('hash', 'in', uniqueHashes).execute()
						).map((r) => r.hash),
					)
				: new Set<string>();

			// 5. Write permanent audit log entry.
			await audit(tx, p, {
				action: 'app.delete',
				targetKind: 'app',
				targetId: app.id,
				detail: {
					slug: app.slug,
					name: app.name,
					deletedAssets: deletedAssetsSummary,
					keptAssets: keptAssetsSummary,
					recordCounts,
					detachedDomains,
				},
			});

			return { versionIds, removedDeployments, stillUsedHashes };
		});

		// Phase 3: Evict caches, best-effort undeploy function artifacts, and publish realtime event.
		this.hooks.evictVersions?.(postCleanup.versionIds);
		this.hooks.onDeleted?.(wsId);

		const removeFn = this.host.functions?.remove;
		if (removeFn && postCleanup.removedDeployments.length) {
			const seenRefs = new Set<string>();
			for (const dep of postCleanup.removedDeployments) {
				if (seenRefs.has(dep.ref)) continue;
				seenRefs.add(dep.ref);
				// For content-addressed local files, skip unlinking if another deployment shares the same bundle hash.
				if (postCleanup.stillUsedHashes.has(dep.hash) && !dep.ref.includes(':')) continue;
				await removeFn(dep.ref, dep.name).catch((e) =>
					console.error('Failed to remove function deployment on app delete', e),
				);
			}
		}

		await this.host.realtime
			?.publish({
				topic: appRealtimeTopic(wsId, app.slug),
				type: 'app.deleted',
				data: { appId: app.id, slug: app.slug },
				at: new Date().toISOString(),
			})
			.catch(() => undefined);

		return {
			deleted: true,
			app: { id: app.id, slug: app.slug, name: app.name },
			deletedAssets: deletedAssetsSummary,
			keptAssets: keptAssetsSummary,
			recordCounts,
			detachedDomains,
		};
	}

	// -------------------------------------------------------------------------------------------
	// Preflight computation
	// -------------------------------------------------------------------------------------------

	private async compute(p: Principal, appRef: string, opts: AppDeleteOptions): Promise<ComputedPlan> {
		const wsId = p.workspaceId;
		return this.db.systemRead('app-delete-plan').run(async (tx) => {
			// Load active definitions of this workspace via Snapshot.load-equivalent scoped query.
			const draft = await this.loadWorkspaceSnapshot(tx, wsId);
			const app = draft.requireApp(appRef);
			const allowed = canDeleteApp(p, app);
			if (!allowed) {
				throw new ProblemError('forbidden', "Only this app's builders can delete it.");
			}

			const defById = new Map([...draft.meta.values()].map((m) => [m.id, assetKey(m.kind, m.name)]));
			const appNameById = new Map([...draft.apps.values()].map((a) => [a.id, a.name]));

			// Step 1: Collect candidate assets owned by or local to this app.
			const graph = appGraph(draft, app);
			const candidates = new Set<AssetKey>(graph.local);

			// Include orphaned local definitions previously stamped to this app.
			for (const [key, m] of draft.meta) {
				if (m.kind === 'app') continue;
				if (m.scope === app.id) candidates.add(key as AssetKey);
			}
			// Include functions owned by this app that aren't workspace-shared or foreign.
			for (const fn of draft.functions.values()) {
				const key = assetKey('function', fn.name);
				const m = draft.meta.get(key);
				if (m && ownsFunction(draft, app, fn.name) && m.scope !== 'workspace' && (!m.scope || m.scope === app.id)) {
					candidates.add(key);
				}
			}
			// Expand local views/queries of candidate recordTypes (in case an orphaned RT had unscoped/local views).
			for (const [key, m] of draft.meta) {
				if (m.kind !== 'view' && m.kind !== 'query') continue;
				if (m.scope && m.scope !== app.id) continue;
				const rtName =
					m.kind === 'view' ? draft.storedViews.get(m.name)?.recordType : draft.storedQueries.get(m.name)?.recordType;
				if (rtName && candidates.has(assetKey('recordType', rtName))) {
					candidates.add(key as AssetKey);
				}
			}
			// Include pipelines whose output table is a candidate table (and not workspace-shared / foreign).
			for (const pl of draft.pipelines.values()) {
				const key = assetKey('pipeline', pl.name);
				const m = draft.meta.get(key);
				if (
					m &&
					m.scope !== 'workspace' &&
					(!m.scope || m.scope === app.id) &&
					candidates.has(assetKey('table', pl.output))
				) {
					candidates.add(key);
				}
			}

			// Step 2: Seed protected ("must keep") assets with human-readable reasons.
			const reasons = new Map<AssetKey, Set<string>>();
			const protect = (key: AssetKey, reason: string) => {
				const set = reasons.get(key) ?? new Set<string>();
				set.add(reason);
				reasons.set(key, set);
			};

			// 2a. Workspace Library shared assets and foreign assets directly in the app's graph.
			for (const k of graph.shared) protect(k, 'Shared in the workspace Library');
			for (const f of graph.foreign) {
				const otherName = appNameById.get(f.app) ?? f.app;
				protect(f.key, `Owned by app '${otherName}'`);
			}
			// Defensive: any candidate whose scope is workspace or another app.
			for (const k of candidates) {
				const m = draft.meta.get(k);
				if (m?.scope === 'workspace') protect(k, 'Shared in the workspace Library');
				else if (m?.scope && m.scope !== app.id) {
					protect(k, `Owned by app '${appNameById.get(m.scope) ?? m.scope}'`);
				}
			}

			// 2b. Organisation Library publications / imports.
			const [orgPublished, orgImported] = await Promise.all([
				tx.selectFrom('org_assets').select('definition_id').where('workspace_id', '=', wsId).execute(),
				tx.selectFrom('org_imports').select('definition_id').where('workspace_id', '=', wsId).execute(),
			]);
			for (const row of [...orgPublished, ...orgImported]) {
				const k = defById.get(row.definition_id);
				if (k && (candidates.has(k) || reasons.has(k))) protect(k, 'Part of your organisation library');
			}

			// 2c. Every OTHER unarchived app's draft closure.
			for (const other of draft.apps.values()) {
				if (other.id === app.id) continue;
				const og = appGraph(draft, other);
				const otherKeys = new Set<AssetKey>([...og.local, ...og.shared, ...og.foreign.map((f) => f.key)]);
				for (const k of otherKeys) {
					if (candidates.has(k) || reasons.has(k)) protect(k, `Used by ${other.name}`);
				}
			}

			// 2d. Every OTHER app's live published version (`app_live` JOIN `app_versions`).
			const otherLive = await tx
				.selectFrom('app_live')
				.innerJoin('app_versions', (j) =>
					j
						.onRef('app_versions.workspace_id', '=', 'app_live.workspace_id')
						.onRef('app_versions.id', '=', 'app_live.version_id'),
				)
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'app_live.workspace_id')
						.onRef('definitions.id', '=', 'app_live.app_id'),
				)
				.select(['app_live.app_id', 'app_versions.app', 'app_versions.local', 'app_versions.lock'])
				.where('app_live.workspace_id', '=', wsId)
				.where('app_live.app_id', '<>', app.id)
				.where('definitions.archived_at', 'is', null)
				.execute();
			for (const row of otherLive) {
				const otherApp = row.app as unknown as AppDef;
				const otherName = otherApp.name || otherApp.slug;
				for (const item of row.local as { kind: string; name: string; id: string }[]) {
					const k = defById.get(item.id) ?? assetKey(item.kind as DefinitionKind, item.name);
					if (candidates.has(k) || reasons.has(k)) protect(k, `Used by published app ${otherName}`);
				}
				for (const [k, locked] of Object.entries(row.lock as Record<string, { id: string }>)) {
					const resolved = defById.get(locked.id) ?? (k as AssetKey);
					if (candidates.has(resolved) || reasons.has(resolved))
						protect(resolved, `Used by published app ${otherName}`);
				}
			}

			// 2e. Active cross-workspace table shares (`table_shares` where `revoked_at is null`).
			const activeShares = await tx
				.selectFrom('table_shares')
				.select(['record_type', 'target_workspace_id'])
				.where('workspace_id', '=', wsId)
				.where('revoked_at', 'is', null)
				.execute();
			if (activeShares.length) {
				const targetIds = [...new Set(activeShares.map((s) => s.target_workspace_id))];
				const targetWs = await tx
					.selectFrom('workspaces')
					.select(['id', 'name'])
					.where('id', 'in', targetIds)
					.execute();
				const targetNameById = new Map(targetWs.map((w) => [w.id, w.name]));
				for (const share of activeShares) {
					const rtKey = assetKey('recordType', share.record_type);
					if (candidates.has(rtKey) || reasons.has(rtKey)) {
						const wsName = targetNameById.get(share.target_workspace_id) ?? 'another workspace';
						protect(rtKey, `Shared with workspace ${wsName}`);
					}
				}
			}

			// 2f. Builder-requested kept tables (`keepTables`).
			const keepSet = new Set((opts.keepTables ?? []).map((t) => t.trim()).filter(Boolean));
			for (const tName of keepSet) {
				const tKey = assetKey('table', tName);
				if (candidates.has(tKey) || reasons.has(tKey)) {
					protect(tKey, 'Kept in workspace by your choice');
				}
			}

			// Step 3: Fixed-point closure so kept assets protect all their dependencies and reverse-referenced candidates.
			let changed = true;
			while (changed) {
				changed = false;
				const willDeleteNow = new Set([...candidates].filter((k) => !reasons.has(k)));

				// Any non-deleted workspace definition that depends on a candidate protects it.
				for (const [key, m] of draft.meta) {
					if (m.kind === 'app') continue;
					if (willDeleteNow.has(key as AssetKey)) continue;
					for (const dep of dependenciesOf(draft, m.kind, m.name)) {
						if (willDeleteNow.has(dep)) {
							protect(dep, `Referenced by ${KIND_WORDS[m.kind]} '${m.name}'`);
							changed = true;
						}
					}
				}

				// Any protected asset transitively protects all of its dependencies (and a table's producing pipeline).
				for (const key of [...reasons.keys()]) {
					const m = draft.meta.get(key);
					if (!m || m.kind === 'app') continue;
					for (const dep of dependenciesOf(draft, m.kind, m.name)) {
						if (candidates.has(dep) && !reasons.has(dep)) {
							protect(dep, `Needed by kept ${KIND_WORDS[m.kind]} '${m.name}'`);
							changed = true;
						}
					}
					if (m.kind === 'table') {
						const t = draft.table(m.name);
						if (t?.pipeline) {
							const plKey = assetKey('pipeline', t.pipeline);
							if (candidates.has(plKey) && !reasons.has(plKey)) {
								protect(plKey, `Produces kept table '${m.name}'`);
								changed = true;
							}
						}
					}
				}

				// Any kept table that would otherwise lose all its recordTypes keeps its default recordType.
				for (const key of [...reasons.keys()]) {
					if (!key.startsWith('table:')) continue;
					const tName = key.slice(6);
					const hasKeptRt = [...draft.storedRecordTypes.entries()].some(
						([rtName, rt]) => rt.table === tName && !willDeleteNow.has(assetKey('recordType', rtName)),
					);
					if (!hasKeptRt) {
						const defaultRt = draft.storedRecordTypes.has(tName)
							? tName
							: [...draft.storedRecordTypes.entries()].find(([, rt]) => rt.table === tName)?.[0];
						if (defaultRt) {
							const rtKey = assetKey('recordType', defaultRt);
							if (willDeleteNow.has(rtKey)) {
								protect(rtKey, `Default data type for kept table '${tName}'`);
								changed = true;
							}
						}
					}
				}
			}

			// Partition candidates into delete vs keep.
			const toDeleteKeys = [...candidates].filter((k) => !reasons.has(k));
			const toDeleteTables: TableDef[] = [];
			const toDeleteOther: AppDeleteAssetItem[] = [];
			const toDeleteIds: string[] = [];
			const toDeleteRecordTypeNames: string[] = [];
			const toDeletePipelineIds: string[] = [];
			const toDeletePipelineNames: string[] = [];
			const toDeleteFunctionNames: string[] = [];

			for (const key of toDeleteKeys) {
				const m = draft.meta.get(key);
				if (!m) continue;
				toDeleteIds.push(m.id);
				if (m.kind === 'table') {
					const t = draft.table(m.name);
					if (t) toDeleteTables.push(t);
				} else {
					toDeleteOther.push({ id: m.id, kind: m.kind, name: m.name, label: labelOf(draft, m.kind, m.name) });
					if (m.kind === 'recordType') toDeleteRecordTypeNames.push(m.name);
					if (m.kind === 'pipeline') {
						toDeletePipelineIds.push(m.id);
						toDeletePipelineNames.push(m.name);
					}
					if (m.kind === 'function') toDeleteFunctionNames.push(m.name);
				}
			}

			// Count records across all environments for tables slated for deletion.
			const countedIds = toDeleteTables.filter((t) => t.storage !== 'live').map((t) => t.id);
			const countsByTable = await countTableRecordsAllEnvs(tx, wsId, countedIds);

			const deleteTableItems: AppDeleteTableItem[] = toDeleteTables
				.map((t) => {
					const envCounts = countsByTable.get(t.id) ?? {};
					const total = Object.values(envCounts).reduce((a, b) => a + b, 0);
					return {
						id: t.id,
						name: t.name,
						label: t.pluralLabel,
						storage: t.storage,
						recordCount: total,
						environmentCounts: envCounts,
					};
				})
				.sort((a, b) => a.name.localeCompare(b.name));

			toDeleteOther.sort((a, b) => {
				const ka = ALL_KINDS_ORDER.indexOf(a.kind);
				const kb = ALL_KINDS_ORDER.indexOf(b.kind);
				return ka - kb || a.name.localeCompare(b.name);
			});

			// Build willKeep list (tables first, then other kinds).
			const keptReasons = new Map<AssetKey, string[]>();
			const willKeep: AppDeleteKeptItem[] = [];
			for (const [key, rset] of reasons) {
				const { kind, name } = splitAssetKey(key);
				if (!draft.meta.has(key)) continue;
				const rlist = [...rset];
				keptReasons.set(key, rlist);
				willKeep.push({ kind, name, label: labelOf(draft, kind, name), reasons: rlist });
			}
			willKeep.sort((a, b) => {
				if (a.kind === 'table' && b.kind !== 'table') return -1;
				if (b.kind === 'table' && a.kind !== 'table') return 1;
				const ka = ALL_KINDS_ORDER.indexOf(a.kind);
				const kb = ALL_KINDS_ORDER.indexOf(b.kind);
				return ka - kb || a.name.localeCompare(b.name);
			});

			// Step 4: Hard blockers — check active legal holds against PII fields in tables slated for deletion.
			const blockers: AppDeleteBlocker[] = [];
			const nonLiveDeleteTables = toDeleteTables.filter((t) => t.storage !== 'live');
			if (nonLiveDeleteTables.length) {
				const holds = await tx
					.selectFrom('legal_holds')
					.select(['id', 'subject'])
					.where('workspace_id', '=', wsId)
					.where('released_at', 'is', null)
					.execute();
				if (holds.length) {
					const envs = await tx.selectFrom('environments').select('name').where('workspace_id', '=', wsId).execute();
					const envNames = envs.length ? envs.map((e) => e.name) : ['production'];
					const heldTables: string[] = [];
					for (const table of nonLiveDeleteTables) {
						const fields = piiFields(table);
						if (!fields.length) continue;
						let hit = false;
						for (const env of envNames) {
							for (const hold of holds) {
								const matches = await findSubject(
									tx,
									{ workspaceId: wsId, environment: env },
									table,
									fields,
									hold.subject,
								);
								if (matches.length > 0) {
									hit = true;
									break;
								}
							}
							if (hit) break;
						}
						if (hit) heldTables.push(table.name);
					}
					if (heldTables.length) {
						blockers.push({
							code: 'legal_hold',
							tables: heldTables,
							message: `Cannot delete ${heldTables.map((t) => `'${t}'`).join(', ')} because records match an active legal hold. Release the hold in Privacy or keep ${heldTables.length === 1 ? 'that table' : 'those tables'}.`,
						});
					}
				}
			}

			// Step 5: Operational counts for the confirmation summary.
			const [
				liveRow,
				versionsCount,
				accessCount,
				inviteCount,
				grantCount,
				apiKeyCount,
				webhookCount,
				domains,
				githubLink,
				convCount,
				runningLongCount,
			] = await Promise.all([
				tx
					.selectFrom('app_live')
					.select('version_id')
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
				tx
					.selectFrom('app_versions')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
				tx
					.selectFrom('app_access')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
				tx
					.selectFrom('invitations')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.where('accepted_at', 'is', null)
					.where('revoked_at', 'is', null)
					.executeTakeFirst(),
				tx
					.selectFrom('record_grants')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
				tx
					.selectFrom('api_keys')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.where('revoked_at', 'is', null)
					.executeTakeFirst(),
				tx
					.selectFrom('webhooks')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.where('deleted_at', 'is', null)
					.executeTakeFirst(),
				tx
					.selectFrom('site_domains')
					.select('domain')
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.orderBy('created_at')
					.execute(),
				tx
					.selectFrom('github_links')
					.select('repo')
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
				tx
					.selectFrom('assistant_conversations')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_slug', '=', app.slug)
					.executeTakeFirst(),
				tx
					.selectFrom('function_runs')
					.select((eb) => eb.fn.countAll<number>().as('n'))
					.where('workspace_id', '=', wsId)
					.where('app_id', '=', app.id)
					.where('status', '=', 'running')
					.where('long_ref', 'is not', null)
					.executeTakeFirst(),
			]);

			const plan: AppDeletePlan = {
				app: { id: app.id, slug: app.slug, name: app.name, published: Boolean(liveRow) },
				canDelete: allowed,
				blockers,
				willDelete: {
					tables: deleteTableItems,
					assets: toDeleteOther,
					versions: Number(versionsCount?.n ?? 0),
					peopleWithAccess: Number(accessCount?.n ?? 0) + Number(inviteCount?.n ?? 0),
					recordGrants: Number(grantCount?.n ?? 0),
					apiKeys: Number(apiKeyCount?.n ?? 0),
					webhooks: Number(webhookCount?.n ?? 0),
					customDomains: domains.map((d) => d.domain),
					...(githubLink ? { githubRepo: githubLink.repo } : {}),
					conversations: Number(convCount?.n ?? 0),
					runningLongTasks: Number(runningLongCount?.n ?? 0),
				},
				willKeep,
			};

			return {
				plan,
				app,
				toDeleteKeys,
				toDeleteIds,
				toDeleteTables,
				toDeleteRecordTypeNames,
				toDeletePipelineIds,
				toDeletePipelineNames,
				toDeleteFunctionNames,
				toKeepKeys: [...keptReasons.keys()],
				keptReasons,
			};
		});
	}

	/** Load active definitions for one workspace inside a systemRead transaction. */
	private async loadWorkspaceSnapshot(tx: Tx, workspaceId: string): Promise<Snapshot> {
		const rows = await tx
			.selectFrom('definitions')
			.select([
				'id',
				'kind',
				'name',
				'body',
				'revision',
				'updated_at',
				'updated_by',
				'scope',
				'owner',
				'editors',
				'latest',
			])
			.where('workspace_id', '=', workspaceId)
			.where('archived_at', 'is', null)
			.execute();
		return new Snapshot(
			rows.map((r) => ({
				id: r.id,
				kind: r.kind as DefinitionKind,
				name: r.name,
				body: r.body,
				revision: r.revision,
				updatedAt: new Date(r.updated_at),
				updatedBy: r.updated_by,
				scope: r.scope,
				owner: r.owner,
				editors: r.editors as unknown[],
				latest: r.latest,
			})),
		);
	}
}
