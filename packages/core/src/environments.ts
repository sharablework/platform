/**
 * Environments (§8.5): `production`, and sandboxes for previews. Definitions and code are shared; connections,
 * streams and records are each environment's own. A sandbox gets its data from its own connections (a vendor's
 * sandbox org) or from masked samples of production.
 */
import type { Db } from '@sharablework/database';
import { isAdmin, type Principal, ProblemError, type TableDef } from '@sharablework/metadata';
import { sql } from 'kysely';
import { audit } from './audit.ts';
import type { DefinitionsService } from './definitions.ts';
import { appRecordTypes, isAppBuilder } from './records/access.ts';
import { clearEnvironmentRecords, copyMaskedSamples } from './records/samples.ts';
import type { PublishResult, VersionsService } from './versions.ts';

export interface PromotionDiff {
	app: string;
	fromEnvironment: string;
	targetEnvironment: string;
	liveVersion: number | null;
	changes: { kind: string; name: string; status: 'added' | 'changed' | 'removed' }[];
	missingConnections: string[];
	ready: boolean;
}

export interface EnvironmentSummary {
	name: string;
	kind: 'production' | 'sandbox';
	createdAt: string;
	/** The sandbox previews use (the first one made), when there is one. */
	previews: boolean;
	/** Connections made in this environment, by name. */
	connections: string[];
}

/** Tables that hold each environment's own rows, removed with a sandbox (records go through `core/records`). */
const ENVIRONMENT_TABLES = [
	'runs',
	'streams',
	'proposals',
	'mcp_taint',
	'function_runs',
	'function_deployments',
	'connection_states',
	'connections',
] as const;

const NAME = /^[a-z][a-z0-9_-]{1,30}$/;

function requireAdmin(p: Principal): void {
	if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace owners and admins can change environments.');
}

export class EnvironmentsService {
	constructor(
		private readonly db: Db,
		private readonly definitions: DefinitionsService,
		private readonly versions?: VersionsService,
	) {}

	async list(p: Principal): Promise<EnvironmentSummary[]> {
		const { envs, conns } = await this.db.systemRead('environments').run(async (tx) => ({
			envs: await tx
				.selectFrom('environments')
				.selectAll()
				.where('workspace_id', '=', p.workspaceId)
				.orderBy('created_at')
				.execute(),
			conns: await tx
				.selectFrom('connections')
				.select(['environment', 'name'])
				.where('workspace_id', '=', p.workspaceId)
				.where('status', '<>', 'retired')
				.execute(),
		}));
		const previews = envs.find((e) => e.kind === 'sandbox')?.name;
		return envs.map((e) => ({
			name: e.name,
			kind: e.kind as EnvironmentSummary['kind'],
			createdAt: new Date(e.created_at).toISOString(),
			previews: e.name === previews,
			connections: conns.filter((c) => c.environment === e.name).map((c) => c.name),
		}));
	}

	/** Where a workspace's previews run: its first sandbox, or production when it has none (§8.3). */
	async previewEnvironment(workspaceId: string): Promise<string> {
		const row = await this.db
			.systemRead('preview-environment')
			.run((tx) =>
				tx
					.selectFrom('environments')
					.select('name')
					.where('workspace_id', '=', workspaceId)
					.where('kind', '=', 'sandbox')
					.orderBy('created_at')
					.executeTakeFirst(),
			);
		return row?.name ?? 'production';
	}

	async create(p: Principal, name = 'sandbox'): Promise<EnvironmentSummary> {
		requireAdmin(p);
		if (!NAME.test(name) || name === 'production')
			throw new ProblemError(
				'validation',
				'Name the sandbox with lowercase letters, numbers, - or _, starting with a letter (not "production").',
			);
		await this.db.systemWrite('environment-create').run(async (tx) => {
			const taken = await tx
				.selectFrom('environments')
				.select('name')
				.where('workspace_id', '=', p.workspaceId)
				.where('name', '=', name)
				.executeTakeFirst();
			if (taken) throw new ProblemError('conflict', `There is already an environment called '${name}'.`);
			await tx.insertInto('environments').values({ workspace_id: p.workspaceId, name, kind: 'sandbox' }).execute();
			await audit(tx, p, { action: 'environment.create', targetKind: 'environment', targetId: name });
		});
		return (await this.list(p)).find((e) => e.name === name) as EnvironmentSummary;
	}

	/** Remove a sandbox and everything in it: its records, connections, syncs and runs. Production stays. */
	async remove(p: Principal, name: string): Promise<void> {
		requireAdmin(p);
		const env = await this.sandbox(p, name);
		await this.db.systemWrite('environment-remove').run(async (tx) => {
			await clearEnvironmentRecords(tx, p.workspaceId, env);
			for (const t of ENVIRONMENT_TABLES)
				await sql`delete from ${sql.table(t)} where workspace_id = ${p.workspaceId} and environment = ${env}`.execute(
					tx,
				);
			await tx.deleteFrom('environments').where('workspace_id', '=', p.workspaceId).where('name', '=', env).execute();
			await audit(tx, p, { action: 'environment.remove', targetKind: 'environment', targetId: env });
		});
	}

	/**
	 * Fill a sandbox with masked samples of production: the most recent records of each table that keeps its rows in
	 * Sharable. A copied table the sandbox has its own connection for is left to that connection's sync.
	 */
	async fill(
		p: Principal,
		name: string,
		opts: { perTable?: number } = {},
	): Promise<{ environment: string; records: number; masked: number; tables: Record<string, number> }> {
		requireAdmin(p);
		const env = await this.sandbox(p, name);
		const perTable = Math.min(Math.max(opts.perTable ?? 50, 1), 500);
		const snap = await this.definitions.snapshot({ ...p, environment: 'production' });
		const result = await this.db.systemWrite('environment-fill').run(async (tx) => {
			const own = new Set(
				(
					await tx
						.selectFrom('connections')
						.select('name')
						.where('workspace_id', '=', p.workspaceId)
						.where('environment', '=', env)
						.where('status', '<>', 'retired')
						.execute()
				).map((c) => c.name),
			);
			const ws = await tx
				.selectFrom('workspaces')
				.select('time_zone')
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			const tables = snap
				.tableNames()
				.map((n) => snap.table(n))
				.filter(
					(t): t is TableDef =>
						t !== undefined &&
						(t.storage === 'native' || (t.storage === 'synced' && !own.has(t.connection?.connection ?? ''))),
				);
			const r = await copyMaskedSamples(tx, {
				workspaceId: p.workspaceId,
				from: 'production',
				to: env,
				tables,
				perTable,
				timeZone: ws.time_zone,
			});
			await audit(tx, p, {
				action: 'environment.fill',
				targetKind: 'environment',
				targetId: env,
				detail: { records: r.records, masked: r.masked },
			});
			return r;
		});
		return { environment: env, records: result.records, masked: result.masked, tables: result.byTable };
	}

	/**
	 * Compare an app's draft (tested in sandbox) against its live production version and verify all required
	 * production connections exist before promoting (Phase 12c).
	 */
	async promotionDiff(p: Principal, appSlug: string, opts: { from?: string } = {}): Promise<PromotionDiff> {
		const fromEnv = opts.from ?? (await this.previewEnvironment(p.workspaceId));
		const draftSnap = await this.definitions.snapshot({ ...p, environment: 'production' });
		const app = draftSnap.requireApp(appSlug);
		if (!isAppBuilder(p, app)) {
			throw new ProblemError('forbidden', 'Only app builders can inspect promotion diffs.');
		}
		const live = await this.db
			.forWorkspace({ workspaceId: p.workspaceId, environment: 'production' }, 'promo-diff')
			.run(async (tx) => {
				const liveRow = this.versions ? await this.versions.liveRow(tx, app.id) : undefined;
				const liveSnap =
					liveRow && this.versions ? await this.versions.snapshotFor(tx, p, { app: app.slug }) : undefined;
				const activeConns = await tx
					.selectFrom('connections')
					.select('name')
					.where('workspace_id', '=', p.workspaceId)
					.where('environment', '=', 'production')
					.where('status', '=', 'active')
					.execute();
				return { liveRow, liveSnap, activeConns: new Set(activeConns.map((c) => c.name)) };
			});

		const changes: PromotionDiff['changes'] = [];
		const liveApp = live.liveSnap?.apps.get(app.slug);
		const checkDef = (kind: string, name: string, def: unknown, prev: unknown) => {
			if (!live.liveRow) {
				changes.push({ kind, name, status: 'added' });
				return;
			}
			if (!prev) changes.push({ kind, name, status: 'added' });
			else if (JSON.stringify(prev) !== JSON.stringify(def)) changes.push({ kind, name, status: 'changed' });
		};
		checkDef('app', app.slug, app, liveApp);
		const rtNames = [...appRecordTypes(app)];
		const currentRtSet = new Set(rtNames);
		const currentTableSet = new Set<string>();
		const requiredConns = new Set<string>();
		for (const rtName of rtNames) {
			const rt = draftSnap.recordType(rtName);
			if (!rt) continue;
			checkDef('recordType', rt.name, rt, live.liveSnap?.recordType(rt.name));
			const t = draftSnap.table(rt.table);
			if (t) {
				currentTableSet.add(t.name);
				checkDef('table', t.name, t, live.liveSnap?.table(t.name));
				if (t.connection?.connection) requiredConns.add(t.connection.connection);
			}
		}
		if (liveApp && live.liveSnap) {
			for (const prevRtName of appRecordTypes(liveApp)) {
				if (!currentRtSet.has(prevRtName)) {
					changes.push({ kind: 'recordType', name: prevRtName, status: 'removed' });
				}
				const prevRt = live.liveSnap.recordType(prevRtName);
				if (prevRt && !currentTableSet.has(prevRt.table)) {
					changes.push({ kind: 'table', name: prevRt.table, status: 'removed' });
				}
			}
		}
		const missingConnections = [...requiredConns].filter((c) => !live.activeConns.has(c));
		return {
			app: app.slug,
			fromEnvironment: fromEnv,
			targetEnvironment: 'production',
			liveVersion: live.liveRow?.number ?? null,
			changes,
			missingConnections,
			ready: missingConnections.length === 0,
		};
	}

	/**
	 * Promote a tested app from a sandbox/staging environment to production (Phase 12c): verifies production
	 * connections exist, publishes an immutable version via `VersionsService`, and records an `environment.promote`
	 * audit entry.
	 */
	async promote(
		p: Principal,
		appSlug: string,
		opts: { from?: string; note?: string } = {},
	): Promise<{ diff: PromotionDiff; published: PublishResult }> {
		if (!this.versions) throw new ProblemError('unavailable', 'Promotion is not configured.');
		const diff = await this.promotionDiff(p, appSlug, { from: opts.from });
		if (diff.missingConnections.length) {
			throw new ProblemError(
				'validation',
				`Connect ${diff.missingConnections.join(', ')} in production before promoting '${appSlug}'.`,
			);
		}
		const note = opts.note?.trim() || `Promoted from ${diff.fromEnvironment}`;
		const published = await this.versions.publish({ ...p, environment: 'production' }, appSlug, { note });
		await this.db.writeAs({ ...p, environment: 'production' }).run((tx) =>
			audit(tx, p, {
				action: 'environment.promote',
				targetKind: 'app',
				targetId: appSlug,
				detail: {
					from: diff.fromEnvironment,
					to: 'production',
					version: published.version.number,
					changes: diff.changes.length,
				},
			}),
		);
		return { diff, published };
	}

	private async sandbox(p: Principal, name: string): Promise<string> {
		const row = await this.db
			.systemRead('environment')
			.run((tx) =>
				tx
					.selectFrom('environments')
					.select(['name', 'kind'])
					.where('workspace_id', '=', p.workspaceId)
					.where('name', '=', name)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('notFound', `There is no environment '${name}'.`);
		if (row.kind !== 'sandbox') throw new ProblemError('validation', 'Production is never filled or removed.');
		return row.name;
	}
}
