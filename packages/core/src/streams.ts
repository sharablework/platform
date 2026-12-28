/**
 * Synced tables (§5.3, §13.1): the vendor is the system of record, and Sharable keeps a copy in Postgres that lists,
 * search, dashboards and filters read like any native table. Each synced table has a stream per environment that has
 * its connection: a cursor, a schedule and a health state. A run reads what changed since the cursor through the
 * connector's `changes` route and reconciles it into the mirror:
 *
 * - **Ids.** A synced record's id is the vendor's id (and its external id), so links stay valid when a table moves
 *   between live and synced, and links between synced tables need no lookup.
 * - **Reconciler.** Idempotent and per record: a value overwrites, null clears, an absent key keeps the stored value.
 *   Stored calculations are worked out again. A record that can't be written is counted and listed, never dropped
 *   silently, and the rest of the page is still written.
 * - **Deletions.** The vendor's deleted ids, and after a full read every record the read didn't see, are archived,
 *   deleted or kept, as the table's `deletionStrategy` says.
 * - **Health.** Failures back off; five in a row pause the stream, and so does a sign-in that has ended. A paused
 *   stream resumes when the connection is connected again, or when someone runs it.
 * - **Schedule.** A platform job every minute queues the streams that are due, one run per stream at a time.
 */
import type { ChangesPage } from '@sharablework/connector-sdk';
import { isConnectorError } from '@sharablework/connector-sdk';
import type { Db } from '@sharablework/database';
import {
	canBuild,
	cronMatches,
	cronWords,
	newId,
	nextRun,
	type Principal,
	ProblemError,
	parseCron,
	type StreamSettings,
	sourcedFields,
	type TableDef,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import { audit } from './audit.ts';
import type { ConnectionCall, ConnectionsService } from './connections.ts';
import type { DefinitionsService } from './definitions.ts';
import { mirroredIds, reconcileMirror, recordCount, removeFromMirror } from './records/mirror.ts';

export const STREAMS_TICK_JOB = 'streams.tick';
export const STREAM_RUN_JOB = 'streams.run';

const PAGE = 500;
const MAX_PAGES = 10_000;
const PAUSE_AFTER_FAILURES = 5;
/** A run still marked running after this long was interrupted (the task stopped). */
const STALE_RUN_MS = 30 * 60_000;

export type RunStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed';
export type StreamStatus = 'healthy' | 'degraded' | 'failing' | 'auto_paused' | 'paused';

export interface RunCounts {
	received: number;
	created: number;
	updated: number;
	unchanged: number;
	deleted: number;
	failed: number;
	skipped: number;
}

export interface RunSummary {
	id: string;
	trigger: string;
	status: RunStatus;
	startedAt: string;
	finishedAt: string | null;
	full: boolean;
	counts: RunCounts;
	failures: { externalId?: string; error: string }[];
	error: { code: string; message: string; retryable: boolean } | null;
	startedBy: string;
}

export interface StreamSummary {
	table: string;
	label: string;
	connection: string;
	/** The connection's name for people (e.g. "Salesforce"). */
	source: string;
	status: StreamStatus;
	/** In words: what the stream is doing, for makers. */
	state: string;
	schedule: string;
	lastSuccessAt: string | null;
	lastFailureAt: string | null;
	lastFailureReason: string | null;
	nextRunAt: string | null;
	records: number;
	runs: RunSummary[];
}

const emptyCounts = (): RunCounts => ({
	received: 0,
	created: 0,
	updated: 0,
	unchanged: 0,
	deleted: 0,
	failed: 0,
	skipped: 0,
});

/** Who a sync acts as: the workspace's own sync, reading definitions and the table's shared connection. */
function syncPrincipal(workspaceId: string, environment: string): Principal {
	return {
		workspaceId,
		environment,
		workspaceRole: 'admin',
		appRoles: [],
		actor: 'automation',
		displayName: 'Sync',
	};
}

/** A schedule in words. */
export function scheduleWords(s: StreamSettings['schedule'] | undefined): string {
	if (!s) return 'Only when someone runs it';
	if ('everyMinutes' in s)
		return s.everyMinutes === 1
			? 'Every minute'
			: s.everyMinutes % 60 === 0
				? s.everyMinutes === 60
					? 'Every hour'
					: `Every ${s.everyMinutes / 60} hours`
				: `Every ${s.everyMinutes} minutes`;
	return cronWords(s.cron);
}

function nextRunAt(s: StreamSettings['schedule'] | undefined, after: Date, timeZone: string): Date | null {
	if (!s) return null;
	if ('everyMinutes' in s) return new Date(after.getTime() + s.everyMinutes * 60_000);
	try {
		return nextRun(parseCron(s.cron), after, timeZone);
	} catch {
		return null;
	}
}

class RunFailure extends Error {
	constructor(
		readonly code: 'AUTH_EXPIRED' | 'NO_CREDENTIAL' | 'CONNECTOR_ERROR' | 'RATE_LIMITED' | 'WORKER_INTERRUPTED',
		message: string,
		readonly retryable: boolean,
	) {
		super(message);
	}
}

export class StreamsService {
	/** Told when a sync changes a table's records, so the pipelines reading it run. Set by core. */
	onTableChanged?: (workspaceId: string, environment: string, table: string) => Promise<void>;
	/** Told the ids of the changes a sync made, for after-hooks. Set by core. */
	onChanges?: (workspaceId: string, environment: string, table: string, changes: string[]) => Promise<void>;

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly definitions: DefinitionsService,
		private readonly connections: ConnectionsService,
	) {
		host.jobs.handle(STREAMS_TICK_JOB, async () => {
			await this.tick(this.now());
		});
		host.jobs.handle(STREAM_RUN_JOB, async (payload) => {
			const p = payload as {
				workspaceId: string;
				environment: string;
				tableId: string;
				connection?: string;
				trigger: string;
				by: string;
			};
			await this.run(p.workspaceId, p.environment, p.tableId, {
				trigger: p.trigger,
				startedBy: p.by,
				...(p.connection ? { connection: p.connection } : {}),
			});
		});
	}

	private now(): Date {
		return this.host.clock?.now() ?? new Date();
	}

	/** Start the per-minute schedule tick. */
	async start(): Promise<void> {
		await this.host.jobs.schedule(STREAMS_TICK_JOB, '* * * * *');
	}

	// ---------------------------------------------------------------------------------------------
	// Schedule
	// ---------------------------------------------------------------------------------------------

	/**
	 * Every minute: make a stream for each synced table in each environment that has its connection, resume streams
	 * whose connection is connected again, and queue the ones that are due.
	 */
	async tick(now: Date): Promise<number> {
		const due = await this.db.systemWrite('streams-tick').run(async (tx) => {
			const tables = await tx
				.selectFrom('definitions')
				.innerJoin('workspaces', 'workspaces.id', 'definitions.workspace_id')
				.select(['definitions.workspace_id as ws', 'definitions.body as body', 'workspaces.time_zone as tz'])
				.where('definitions.kind', '=', 'table')
				.where('definitions.archived_at', 'is', null)
				.where(sql<boolean>`definitions.body ->> 'storage' = 'synced'`)
				.execute();
			if (!tables.length) return [];
			const conns = await tx
				.selectFrom('connections')
				.select(['workspace_id', 'environment', 'name', 'connector', 'status'])
				.where('status', '<>', 'retired')
				.where(
					'workspace_id',
					'in',
					tables.map((t) => t.ws),
				)
				.execute();
			const streams = await tx
				.selectFrom('streams')
				.selectAll()
				.where(
					'workspace_id',
					'in',
					tables.map((t) => t.ws),
				)
				.execute();
			const key = (ws: string, env: string, id: string, connName: string) => `${ws}|${env}|${id}|${connName}`;
			const byKey = new Map(streams.map((s) => [key(s.workspace_id, s.environment, s.table_id, s.connection), s]));
			const out: { workspaceId: string; environment: string; tableId: string; connection: string }[] = [];
			for (const t of tables) {
				const table = t.body as unknown as TableDef;
				const connName = table.connection?.connection;
				if (!connName) continue;
				const isPerUser = table.connection?.userConnection === 'perUser';
				const connectorSlug =
					conns.find((x) => x.workspace_id === t.ws && x.name === connName)?.connector ?? connName.replace(/_\d+$/, '');
				const matchingConns = conns.filter((x) => {
					if (x.workspace_id !== t.ws) return false;
					if (isPerUser && x.environment === 'production') return x.connector === connectorSlug;
					return x.name === connName;
				});
				for (const c of matchingConns) {
					const k = key(t.ws, c.environment, table.id, c.name);
					const s = byKey.get(k);
					const schedule = table.sync?.schedule;
					if (!s) {
						await tx
							.insertInto('streams')
							.values({
								workspace_id: t.ws,
								environment: c.environment,
								table_id: table.id,
								connection: c.name,
								cursor: null,
								paused_for: null,
								next_run_at: now,
							})
							.onConflict((oc) => oc.doNothing())
							.execute();
						out.push({ workspaceId: t.ws, environment: c.environment, tableId: table.id, connection: c.name });
						continue;
					}
					if (s.status === 'paused') continue;
					if (s.status === 'auto_paused') {
						if (s.paused_for !== 'connection' || c.status !== 'active') continue;
						await tx
							.updateTable('streams')
							.set({ status: 'healthy', paused_for: null, consecutive_failures: 0, updated_at: now })
							.where('workspace_id', '=', s.workspace_id)
							.where('environment', '=', s.environment)
							.where('table_id', '=', s.table_id)
							.where('connection', '=', s.connection)
							.execute();
						out.push({ workspaceId: t.ws, environment: c.environment, tableId: table.id, connection: c.name });
						continue;
					}
					if (c.status !== 'active') continue;
					const cronDue =
						schedule && 'cron' in schedule
							? (() => {
									try {
										return cronMatches(parseCron(schedule.cron), now, t.tz);
									} catch {
										return false;
									}
								})()
							: false;
					const timeDue = schedule && s.next_run_at && new Date(s.next_run_at).getTime() <= now.getTime();
					if (cronDue || timeDue)
						out.push({ workspaceId: t.ws, environment: c.environment, tableId: table.id, connection: c.name });
				}
			}
			return out;
		});
		for (const d of due)
			await this.dispatch(d.workspaceId, d.environment, d.tableId, 'scheduled', 'Schedule', d.connection);
		return due.length;
	}

	private dispatch(
		workspaceId: string,
		environment: string,
		tableId: string,
		trigger: string,
		by: string,
		connection?: string,
	) {
		return this.host.jobs.dispatch(
			STREAM_RUN_JOB,
			{ workspaceId, environment, tableId, ...(connection ? { connection } : {}), trigger, by },
			{ singletonKey: `stream:${workspaceId}:${environment}:${tableId}:${connection ?? 'default'}` },
		);
	}

	// ---------------------------------------------------------------------------------------------
	// For people
	// ---------------------------------------------------------------------------------------------

	private async syncedTable(p: Principal, name: string): Promise<TableDef> {
		const snap = await this.definitions.snapshot(p);
		const table = snap.table(name);
		if (!table) throw new ProblemError('notFound', `There is no table '${name}'.`);
		if (table.storage !== 'synced' || !table.connection)
			throw new ProblemError(
				'validation',
				`${table.pluralLabel} aren't copied from a connection, so there's nothing to sync.`,
			);
		return table;
	}

	/** Queue a sync of one table now (builders). A paused stream resumes. */
	async runNow(p: Principal, name: string): Promise<{ queued: boolean }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can sync a table.');
		const table = await this.syncedTable(p, name);
		await this.ensure(p.workspaceId, p.environment, table, { resume: true });
		const id = await this.dispatch(p.workspaceId, p.environment, table.id, 'manual', p.displayName ?? 'Someone');
		return { queued: id !== null };
	}

	/** The stream of a synced table: health, schedule and recent runs. */
	async status(p: Principal, name: string, limit = 10): Promise<StreamSummary> {
		const table = await this.syncedTable(p, name);
		return this.db.asMember(p).run(async (tx) => {
			const s = await tx.selectFrom('streams').selectAll().where('table_id', '=', table.id).executeTakeFirst();
			const runs = await tx
				.selectFrom('runs')
				.selectAll()
				.where('kind', '=', 'stream')
				.where('target', '=', table.id)
				.orderBy('started_at', 'desc')
				.limit(limit)
				.execute();
			const records = await recordCount(tx, table.id);
			const conn = await tx
				.selectFrom('connections')
				.select('label')
				.where('name', '=', table.connection?.connection as string)
				.where('status', '<>', 'retired')
				.executeTakeFirst();
			const status = (s?.status ?? 'healthy') as StreamStatus;
			const running = runs.find((r) => r.status === 'running');
			return {
				table: table.name,
				label: table.pluralLabel,
				connection: table.connection?.connection as string,
				source: conn?.label ?? (table.connection?.connection as string),
				status,
				state: running
					? 'Syncing now'
					: !s
						? 'Waiting for its first sync'
						: status === 'auto_paused'
							? s.paused_for === 'connection'
								? 'Paused until the connection is connected again'
								: 'Paused after failing several times in a row. Sync it to try again'
							: status === 'paused'
								? 'Paused'
								: status === 'failing'
									? 'The last sync failed. It will try again'
									: status === 'degraded'
										? 'Some records could not be copied'
										: 'Up to date',
				schedule: scheduleWords(table.sync?.schedule),
				lastSuccessAt: s?.last_success_at ? new Date(s.last_success_at).toISOString() : null,
				lastFailureAt: s?.last_failure_at ? new Date(s.last_failure_at).toISOString() : null,
				lastFailureReason: s?.last_failure_reason ?? null,
				nextRunAt: s?.next_run_at && table.sync?.schedule ? new Date(s.next_run_at).toISOString() : null,
				records,
				runs: runs.map(runSummary),
			};
		});
	}

	/** Make the stream if it isn't there yet; optionally take it out of a pause. */
	private async ensure(
		workspaceId: string,
		environment: string,
		table: TableDef,
		opts: { resume?: boolean; connection?: string } = {},
	) {
		const connName = opts.connection ?? (table.connection?.connection as string);
		await this.db.systemWrite('stream-ensure').run(async (tx) => {
			await tx
				.insertInto('streams')
				.values({
					workspace_id: workspaceId,
					environment,
					table_id: table.id,
					connection: connName,
					cursor: null,
					paused_for: null,
					next_run_at: this.now(),
				})
				.onConflict((oc) => oc.doNothing())
				.execute();
			if (opts.resume)
				await tx
					.updateTable('streams')
					.set({ status: 'healthy', paused_for: null, consecutive_failures: 0, updated_at: this.now() })
					.where('workspace_id', '=', workspaceId)
					.where('environment', '=', environment)
					.where('table_id', '=', table.id)
					.where('connection', '=', connName)
					.where('status', 'in', ['auto_paused', 'paused'])
					.execute();
		});
	}

	/** Start syncing a table that has just become synced: its stream, and a first full read in the background. */
	async started(p: Principal, tableName: string): Promise<void> {
		const table = await this.syncedTable(p, tableName);
		const connName = table.connection?.connection as string;
		await this.ensure(p.workspaceId, p.environment, table, { resume: true, connection: connName });
		await this.dispatch(p.workspaceId, p.environment, table.id, 'manual', p.displayName ?? 'Someone', connName);
	}

	/** Start syncing every `perUser` synced table matching `connector` for a newly connected user connection. */
	async startedForConnection(p: Principal, connector: string, connectionName: string): Promise<{ queued: string[] }> {
		const snap = await this.definitions.snapshot(p);
		const conns = await this.connections.list(p);
		const queued: string[] = [];
		for (const name of snap.tableNames()) {
			const table = snap.table(name);
			if (table?.storage !== 'synced' || !table.connection) continue;
			const tableConn = conns.find((c) => c.name === table.connection?.connection);
			const tableConnector = tableConn?.connector ?? table.connection.connection.replace(/_\d+$/, '');
			if (tableConnector !== connector) continue;
			if (table.connection.userConnection !== 'perUser' && table.connection.connection !== connectionName) continue;
			await this.ensure(p.workspaceId, p.environment, table, { resume: true, connection: connectionName });
			await this.dispatch(p.workspaceId, p.environment, table.id, 'manual', p.displayName ?? 'Someone', connectionName);
			queued.push(table.name);
		}
		return { queued };
	}

	/** Compact stream status for one user's connection (used by published-app `/_connections`). */
	async statusForConnection(
		p: Principal,
		connectionName: string,
	): Promise<{ status: StreamStatus; state: string; lastSuccessAt: string | null; tables: number }> {
		return this.db.asMember(p).run(async (tx) => {
			const rows = await tx.selectFrom('streams').selectAll().where('connection', '=', connectionName).execute();
			if (!rows.length) {
				return { status: 'healthy', state: 'Waiting for first sync', lastSuccessAt: null, tables: 0 };
			}
			const failing = rows.find((r) => r.status === 'auto_paused' || r.status === 'failing');
			const degraded = rows.find((r) => r.status === 'degraded');
			const status = (failing?.status ?? degraded?.status ?? 'healthy') as StreamStatus;
			const latest = rows
				.map((r) => (r.last_success_at ? new Date(r.last_success_at).toISOString() : null))
				.filter((x): x is string => Boolean(x))
				.sort()
				.pop();
			const state =
				status === 'auto_paused'
					? 'Paused — reconnect to resume'
					: status === 'failing'
						? 'Last sync failed — retrying soon'
						: status === 'degraded'
							? 'Synced with some warnings'
							: latest
								? 'Up to date'
								: 'Syncing soon';
			return { status, state, lastSuccessAt: latest ?? null, tables: rows.length };
		});
	}

	// ---------------------------------------------------------------------------------------------
	// Running
	// ---------------------------------------------------------------------------------------------

	/** One run of a stream: read changes page by page and reconcile them into the mirror. */
	async run(
		workspaceId: string,
		environment: string,
		tableId: string,
		opts: { trigger: string; startedBy: string; full?: boolean; connection?: string },
	): Promise<RunSummary | null> {
		const p = syncPrincipal(workspaceId, environment);
		const snap = await this.definitions.snapshot(p);
		const table = snap
			.tableNames()
			.map((n) => snap.table(n))
			.find((t): t is TableDef => t?.id === tableId);
		if (table?.storage !== 'synced' || !table.connection) return null;
		const connName = opts.connection ?? table.connection.connection;
		const startedAt = this.now();
		const setup = await this.db.writeAs(p).run(async (tx) => {
			const stream = await tx
				.selectFrom('streams')
				.selectAll()
				.where('table_id', '=', tableId)
				.where('connection', '=', connName)
				.executeTakeFirst();
			const busy = await tx
				.selectFrom('runs')
				.select(['id', 'started_at'])
				.where('kind', '=', 'stream')
				.where('target', '=', tableId)
				.where('status', '=', 'running')
				.execute();
			for (const b of busy) {
				if (startedAt.getTime() - new Date(b.started_at).getTime() < STALE_RUN_MS) return null;
				await tx
					.updateTable('runs')
					.set({
						status: 'failed',
						finished_at: startedAt,
						error: JSON.stringify({
							code: 'WORKER_INTERRUPTED',
							message: 'The sync stopped before it finished.',
							retryable: true,
						}) as never,
					})
					.where('id', '=', b.id)
					.execute();
			}
			const ws = await tx.selectFrom('workspaces').select('time_zone').where('id', '=', workspaceId).executeTakeFirst();
			const id = newId('run');
			const cursor = opts.full ? null : (stream?.cursor ?? null);
			await tx
				.insertInto('runs')
				.values({
					workspace_id: workspaceId,
					environment,
					id,
					kind: 'stream',
					target: tableId,
					trigger: opts.trigger,
					status: 'running',
					cursor_start: cursor,
					cursor_end: null,
					started_at: startedAt,
					counts: JSON.stringify(emptyCounts()) as never,
					failures: '[]' as never,
					error: null,
					started_by: opts.startedBy,
				})
				.execute();
			if (!stream)
				await tx
					.insertInto('streams')
					.values({
						workspace_id: workspaceId,
						environment,
						table_id: tableId,
						connection: connName,
						cursor: null,
						paused_for: null,
						next_run_at: startedAt,
					})
					.onConflict((oc) => oc.doNothing())
					.execute();
			return { id, cursor, timeZone: ws?.time_zone ?? 'UTC' };
		});
		if (!setup) return null;
		const counts = emptyCounts();
		const changeIds: string[] = [];
		const failures: { externalId?: string; error: string }[] = [];
		let full = !setup.cursor;
		let cursor = setup.cursor ?? undefined;
		let error: RunFailure | undefined;
		try {
			const conn = await this.connection(p, connName);
			const changes = conn.handle.connector.records.changes;
			if (!changes)
				throw new RunFailure('CONNECTOR_ERROR', `${conn.handle.connector.manifest.label} can't be synced.`, false);
			const fields = sourcedFields(table.fields).map((f) => f.source?.nativeName as string);
			const seen = new Set<string>();
			for (let i = 0; i < MAX_PAGES; i++) {
				const page = await this.read(p, conn, () =>
					changes(conn.ctx, { object: table.connection?.object as string, fields, pageSize: PAGE, cursor }),
				);
				if (page.expired) {
					if (full)
						throw new RunFailure('CONNECTOR_ERROR', 'The connection asked to read everything again twice.', true);
					full = true;
					cursor = undefined;
					seen.clear();
					continue;
				}
				for (const r of page.items) seen.add(r.id);
				await this.db.writeAs(p).run(async (tx) => {
					await reconcileMirror(tx, p, table, page.items, setup.timeZone, counts, failures, this.now(), changeIds);
					counts.deleted += await removeFromMirror(tx, p, table, page.deletedIds, this.now(), changeIds);
					// Incremental runs keep their place page by page; a full read only once it has seen everything.
					if (!full)
						await tx
							.updateTable('streams')
							.set({ cursor: page.cursor, updated_at: this.now() })
							.where('table_id', '=', tableId)
							.where('connection', '=', connName)
							.execute();
				});
				cursor = page.cursor;
				if (!page.hasMore) break;
			}
			if (full)
				await this.db.writeAs(p).run(async (tx) => {
					// Records the full read didn't see were deleted at the vendor (skipped for append-only `deletionStrategy: 'none'`).
					if ((table.sync?.deletionStrategy ?? 'archive') !== 'none') {
						const unseen = (await mirroredIds(tx, tableId)).filter((id) => !seen.has(id));
						counts.deleted += await removeFromMirror(tx, p, table, unseen, this.now(), changeIds);
					}
					await tx
						.updateTable('streams')
						.set({ cursor: cursor ?? null, updated_at: this.now() })
						.where('table_id', '=', tableId)
						.where('connection', '=', connName)
						.execute();
				});
		} catch (e) {
			error = e instanceof RunFailure ? e : new RunFailure('CONNECTOR_ERROR', (e as Error).message, true);
		}
		const finishedAt = this.now();
		const status: RunStatus = error ? 'failed' : failures.length ? 'partial' : 'completed';
		// What the sync changed may feed pipelines (§13.3), and runs after-hooks (§9.3, origin `sync`).
		if (counts.created + counts.updated + counts.deleted > 0)
			await this.onTableChanged?.(workspaceId, environment, table.name);
		if (changeIds.length) await this.onChanges?.(workspaceId, environment, table.name, changeIds);
		return this.db.writeAs(p).run(async (tx) => {
			await tx
				.updateTable('runs')
				.set({
					status,
					finished_at: finishedAt,
					cursor_end: cursor ?? null,
					counts: JSON.stringify(counts) as never,
					failures: JSON.stringify(failures.slice(0, 100)) as never,
					error: error
						? (JSON.stringify({ code: error.code, message: error.message, retryable: error.retryable }) as never)
						: null,
				})
				.where('id', '=', setup.id)
				.execute();
			const stream = await tx
				.selectFrom('streams')
				.select(['consecutive_failures', 'auto_pause_count'])
				.where('table_id', '=', tableId)
				.where('connection', '=', connName)
				.executeTakeFirstOrThrow();
			const schedule = table.sync?.schedule;
			if (error) {
				const failuresInRow = stream.consecutive_failures + 1;
				const pauseFor =
					error.code === 'AUTH_EXPIRED' || error.code === 'NO_CREDENTIAL'
						? ('connection' as const)
						: failuresInRow >= PAUSE_AFTER_FAILURES
							? ('failures' as const)
							: null;
				const backoff = Math.min(2 ** failuresInRow, 60) * 60_000;
				await tx
					.updateTable('streams')
					.set({
						status: pauseFor ? 'auto_paused' : 'failing',
						paused_for: pauseFor,
						consecutive_failures: failuresInRow,
						...(pauseFor ? { auto_pause_count: stream.auto_pause_count + 1 } : {}),
						last_failure_at: finishedAt,
						last_failure_reason: error.message,
						next_run_at: schedule ? new Date(finishedAt.getTime() + backoff) : null,
						updated_at: finishedAt,
					})
					.where('table_id', '=', tableId)
					.where('connection', '=', connName)
					.execute();
			} else
				await tx
					.updateTable('streams')
					.set({
						status: failures.length ? 'degraded' : 'healthy',
						paused_for: null,
						consecutive_failures: 0,
						last_success_at: finishedAt,
						...(failures.length ? { last_failure_reason: failures[0].error } : {}),
						next_run_at: nextRunAt(schedule, finishedAt, setup.timeZone),
						updated_at: finishedAt,
					})
					.where('table_id', '=', tableId)
					.where('connection', '=', connName)
					.execute();
			await audit(tx, p, {
				action: 'stream.run',
				targetKind: table.name,
				targetId: setup.id,
				channel: 'pipeline',
				detail: { status, full, connection: connName, ...counts, ...(error ? { error: error.message } : {}) },
			});
			const row = await tx.selectFrom('runs').selectAll().where('id', '=', setup.id).executeTakeFirstOrThrow();
			return { ...runSummary(row), full };
		});
	}

	private async connection(p: Principal, connName: string): Promise<ConnectionCall> {
		try {
			return await this.connections.byName(p, connName);
		} catch (e) {
			const message = (e as Error).message;
			throw /again/.test(message)
				? new RunFailure('AUTH_EXPIRED', message, false)
				: new RunFailure('NO_CREDENTIAL', message, false);
		}
	}

	/** One connector call, its problem kept for the run's error code. */
	private async read(p: Principal, conn: ConnectionCall, call: () => Promise<ChangesPage>): Promise<ChangesPage> {
		let original: unknown;
		try {
			return await this.connections.call(p, conn, async () => {
				try {
					return await call();
				} catch (e) {
					original = e;
					throw e;
				}
			});
		} catch (e) {
			const problem = isConnectorError(original) ? original.problem : undefined;
			const message = (e as Error).message;
			if (problem === 'credentials_expired') throw new RunFailure('AUTH_EXPIRED', message, false);
			if (problem === 'rate_limited') throw new RunFailure('RATE_LIMITED', message, true);
			throw new RunFailure('CONNECTOR_ERROR', message, problem !== 'bad_request' && problem !== 'not_found');
		}
	}
}

function runSummary(r: {
	id: string;
	trigger: string;
	status: string;
	started_at: Date | string;
	finished_at: Date | string | null;
	counts: unknown;
	failures: unknown;
	error: unknown;
	started_by: string;
	cursor_start: string | null;
}): RunSummary {
	return {
		id: r.id,
		trigger: r.trigger,
		status: r.status as RunStatus,
		startedAt: new Date(r.started_at).toISOString(),
		finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
		full: r.cursor_start === null,
		counts: { ...emptyCounts(), ...(r.counts as Partial<RunCounts>) },
		failures: (r.failures as RunSummary['failures']) ?? [],
		error: (r.error as RunSummary['error']) ?? null,
		startedBy: r.started_by,
	};
}
