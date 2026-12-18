/**
 * The live connector monitor (§4.5, §4.8): once a day, every active connection is checked with read-only probes
 * derived from its connector's manifest and the tables made from it, so a vendor change shows here before the people
 * using the app notice it.
 *
 * Probes: the sign-in still works (when the connector can tell); the catalog lists objects; and for up to five tables
 * made from the connection, the object is still described with the fields the table uses, one record can be read, a
 * count can be taken (when the connector summarises), and changes can be read (for copied tables). Nothing is written.
 */

import type { Db } from '@sharablework/database';
import {
	canBuild,
	newId,
	type Principal,
	ProblemError,
	sourcedFields,
	type WorkspaceRole,
} from '@sharablework/metadata';
import type { ConnectorHandle, Host } from '@sharablework/platform';
import { connectedTables } from './catalog.ts';
import type { ConnectionsService } from './connections.ts';
import { Snapshot } from './snapshot.ts';

export const MONITOR_JOB = 'connectors.monitor';
const MAX_TABLES = 5;

export interface ProbeResult {
	probe: string;
	ok: boolean;
	ms: number;
	error?: string;
}

export interface ConnectionHealth {
	connection: string;
	at: string;
	ok: boolean;
	results: ProbeResult[];
}

export class MonitorService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly connections: ConnectionsService,
	) {
		host.jobs.handle(MONITOR_JOB, async (payload) => {
			const p = payload as { workspaceId?: string; environment?: string; connection?: string };
			if (p.workspaceId && p.environment && p.connection) await this.check(p.workspaceId, p.environment, p.connection);
			else await this.checkAll();
		});
	}

	async start(): Promise<void> {
		await this.host.jobs.schedule(MONITOR_JOB, '41 5 * * *');
	}

	/** Every active connection, one job each. */
	async checkAll(): Promise<number> {
		const rows = await this.db
			.systemRead('monitor-connections')
			.run((tx) =>
				tx
					.selectFrom('connections')
					.select(['workspace_id', 'environment', 'id'])
					.where('status', '=', 'active')
					.execute(),
			);
		for (const r of rows)
			await this.host.jobs.dispatch(
				MONITOR_JOB,
				{ workspaceId: r.workspace_id, environment: r.environment, connection: r.id },
				{ singletonKey: `monitor:${r.id}` },
			);
		return rows.length;
	}

	/** Check one connection now ("Check now" in the Studio): builders of the workspace. */
	async checkNow(p: Principal, connectionId: string): Promise<ConnectionHealth> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can run connection checks.');
		const row = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('connections').select('id').where('id', '=', connectionId).executeTakeFirst());
		if (!row) throw new ProblemError('notFound', 'There is no such connection.');
		return this.check(p.workspaceId, p.environment, connectionId);
	}

	/** The latest check of each connection here. */
	async health(p: Principal): Promise<Record<string, ConnectionHealth>> {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('connector_probes')
					.selectAll()
					.distinctOn('connection_id')
					.orderBy('connection_id')
					.orderBy('at', 'desc')
					.execute(),
			);
		return Object.fromEntries(
			rows.map((r) => [
				r.connection_id,
				{ connection: r.connection_id, at: r.at.toISOString(), ok: r.ok, results: r.results },
			]),
		);
	}

	/** As whom: the person who made the connection (their access to the system is what it uses). */
	private async owner(workspaceId: string, environment: string, connectionId: string): Promise<Principal | undefined> {
		const m = await this.db
			.systemRead('monitor-owner')
			.run((tx) =>
				tx
					.selectFrom('connections')
					.innerJoin('members', 'members.id', 'connections.member_id')
					.select(['members.id', 'members.role'])
					.where('connections.workspace_id', '=', workspaceId)
					.where('connections.id', '=', connectionId)
					.executeTakeFirst(),
			);
		return m
			? {
					workspaceId,
					environment,
					memberId: m.id,
					workspaceRole: m.role as WorkspaceRole,
					appRoles: [],
					actor: 'automation',
					displayName: 'Connection check',
				}
			: undefined;
	}

	private async check(workspaceId: string, environment: string, connectionId: string): Promise<ConnectionHealth> {
		const results: ProbeResult[] = [];
		const probe = async (name: string, run: () => Promise<void>) => {
			const t = Date.now();
			try {
				await run();
				results.push({ probe: name, ok: true, ms: Date.now() - t });
			} catch (e) {
				results.push({ probe: name, ok: false, ms: Date.now() - t, error: e instanceof Error ? e.message : String(e) });
			}
		};
		const p = await this.owner(workspaceId, environment, connectionId);
		let conn: Awaited<ReturnType<ConnectionsService['byId']>> | undefined;
		if (!p) results.push({ probe: 'connection', ok: false, ms: 0, error: 'Whoever made it is no longer here.' });
		else
			await probe('connection', async () => {
				conn = await this.connections.byId(p, connectionId);
			});
		if (p && conn) {
			const c = conn;
			const h: ConnectorHandle = c.handle;
			const call = <T>(run: () => Promise<T>) => this.connections.call(p, c, run);
			const auth = h.connector.auth;
			if (auth)
				await probe('sign-in', async () => {
					const r = await call(() => auth.check(c.ctx));
					if (r.status !== 'ok') throw new Error(r.message);
				});
			await probe('catalog', async () => {
				const r = await call(() => h.connector.catalog(c.ctx, {}));
				if (!r.objects.length) throw new Error('It lists no objects.');
			});
			const name = await this.db
				.systemRead('monitor-connection-name')
				.run((tx) => tx.selectFrom('connections').select('name').where('id', '=', connectionId).executeTakeFirst());
			const snap = await this.db
				.forWorkspace({ workspaceId, environment }, 'monitor-tables')
				.run((tx) => Snapshot.load(tx));
			const tables = name ? connectedTables(snap, name.name).slice(0, MAX_TABLES) : [];
			const caps = h.connector.manifest.capabilities;
			for (const t of tables) {
				const object = t.connection?.object as string;
				const used = sourcedFields(t.fields).filter((f) => !f.source?.unavailable);
				const natives = used.map((f) => f.source?.nativeName as string);
				await probe(`describe ${object}`, async () => {
					const [obj] = (await call(() => h.connector.catalog(c.ctx, { object }))).objects;
					if (!obj) throw new Error(`${object} is gone.`);
					const have = new Set((obj.fields ?? []).map((f) => f.source.nativeName));
					const missing = used.filter((f) => !have.has(f.source?.nativeName as string)).map((f) => f.label);
					if (missing.length) throw new Error(`Fields gone: ${missing.join(', ')}.`);
				});
				const query = h.connector.records.query;
				if (caps.query && query)
					await probe(`read ${object}`, async () => {
						const page = await call(() => query(c.ctx, { object, fields: natives.slice(0, 5), pageSize: 1 }));
						if (page.items.some((r) => !r.id)) throw new Error('A record came back without an id.');
					});
				const aggregate = h.connector.records.aggregate;
				if (caps.aggregate && aggregate && t.capabilities.aggregate)
					await probe(`count ${object}`, async () => {
						const rows = await call(() =>
							aggregate(c.ctx, { object, groupBy: [], measures: [{ name: 'n', fn: 'count' }] }),
						);
						if (!rows.length || typeof Number(rows[0]?.n) !== 'number') throw new Error('No count came back.');
					});
				const changes = h.connector.records.changes;
				if (t.storage === 'synced' && caps.changes === 'cursor' && changes)
					await probe(`changes ${object}`, async () => {
						await call(() => changes(c.ctx, { object, fields: natives.slice(0, 5), pageSize: 1 }));
					});
			}
		}
		const ok = results.every((r) => r.ok);
		const at = this.host.clock.now();
		await this.db.systemWrite('monitor-result').run(async (tx) => {
			await tx
				.insertInto('connector_probes')
				.values({
					workspace_id: workspaceId,
					environment,
					id: newId('run'),
					connection_id: connectionId,
					at,
					ok,
					results: JSON.stringify(results),
				})
				.execute();
			// Thirty days of checks are plenty.
			await tx
				.deleteFrom('connector_probes')
				.where('workspace_id', '=', workspaceId)
				.where('connection_id', '=', connectionId)
				.where('at', '<', new Date(at.getTime() - 30 * 24 * 3600_000))
				.execute();
		});
		return { connection: connectionId, at: at.toISOString(), ok, results };
	}
}
