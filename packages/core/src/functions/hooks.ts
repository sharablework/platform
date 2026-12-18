/**
 * Hooks (§9.3): functions a data type binds to its writes.
 *
 * - `before*` run inside the write, in order, as the person writing (within the function's capabilities). Each gets
 *   the values about to be saved and the record as it was, and may return values to change or refuse the write with a
 *   `ValidationError`, which the person sees like any rule. Only writes made in Sharable run them; previews of a
 *   write (Proposals) don't.
 * - `after*` run shortly after the change is saved, as the app, at least once per change (the change id is the
 *   idempotency key), for every change, including those a sync brings in.
 *
 * A hook's own writes don't run that same hook again.
 */

import type { Db } from '@sharablework/database';
import {
	type AppDef,
	type FunctionDef,
	type HookEvent,
	matchesFilter,
	type Principal,
	type RecordTypeDef,
	type TableDef,
	validationProblem,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { changeById } from '../records/changes.ts';
import type { RecordContext, RecordPrincipal } from '../records/service.ts';
import { Snapshot } from '../snapshot.ts';
import { currentTrail } from '../trails/trail.ts';
import { ownsFunction } from './actions.ts';
import type { FunctionsService } from './service.ts';

export const HOOKS_AFTER_JOB = 'hooks.after';

const AFTER: Record<string, HookEvent> = {
	create: 'afterCreate',
	update: 'afterUpdate',
	restore: 'afterUpdate',
	delete: 'afterDelete',
};

/** The app a hook function belongs to: the one in hand when it owns it, else the first that does. */
function ownerApp(snap: Snapshot, fn: FunctionDef, prefer?: AppDef): AppDef | undefined {
	if (prefer && ownsFunction(snap, prefer, fn.name)) return prefer;
	return [...snap.apps.values()].find((a) => ownsFunction(snap, a, fn.name));
}

const byNameOf = (table: TableDef, values: Record<string, unknown> | null) =>
	values ? Object.fromEntries(table.fields.map((f) => [f.name, values[f.id] ?? null])) : null;

export class HooksService {
	/** Per workspace: tables that have after-hooks, kept for a short while so writes don't each look them up. */
	private afterTables = new Map<string, { at: number; tables: Set<string> }>();

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly functions: FunctionsService,
	) {
		host.jobs.handle(HOOKS_AFTER_JOB, async (payload) => {
			const p = payload as { workspaceId: string; environment: string; change: string };
			await this.runAfter(p.workspaceId, p.environment, p.change);
		});
	}

	/**
	 * Run the data type's `before*` hooks for one write. Returns the values to change (by field name), or throws the
	 * refusal as a validation problem.
	 */
	async before(
		p: RecordPrincipal,
		ctx: RecordContext,
		event: 'beforeCreate' | 'beforeUpdate' | 'beforeDelete',
		values: Record<string, unknown>,
		previous: Record<string, unknown> | null,
		opts: { draft: boolean },
	): Promise<Record<string, unknown>> {
		const bound = (ctx.recordType.hooks ?? []).filter((h) => h.event === event);
		if (!bound.length) return {};
		const patch: Record<string, unknown> = {};
		const known = new Set(ctx.table.fields.map((f) => f.name));
		for (const h of bound) {
			const fn = ctx.snap.functions.get(h.function);
			const app = fn ? ownerApp(ctx.snap, fn, ctx.app) : undefined;
			if (!fn || !app) continue;
			if (p.functionId === `${app.slug}/${fn.name}`) continue; // its own write
			const t0 = performance.now();
			const run = await this.functions.runHook(
				p,
				app,
				fn,
				{ event, recordType: ctx.recordType.name, values: { ...values, ...patch }, previous },
				{ draft: opts.draft, version: null },
			);
			currentTrail()?.step({
				block: `function:${fn.name}`,
				layer: 'logic',
				kind: 'hook',
				outcome: run.status === 'succeeded' ? 'ok' : 'stopped',
				ms: performance.now() - t0,
				title:
					run.status === 'succeeded'
						? `${fn.label} ran before saving`
						: (run.error ?? `${fn.label} refused this change`),
				detail: {
					event,
					...(run.output && typeof run.output === 'object' && !Array.isArray(run.output)
						? { changed: Object.keys(run.output as object) }
						: {}),
				},
			});
			if (run.status !== 'succeeded') {
				const field = run.validation?.field && known.has(run.validation.field) ? run.validation.field : '(root)';
				throw validationProblem([
					{ path: field, code: 'hook', message: run.error ?? `${fn.label} refused this change.` },
				]);
			}
			const out = run.output;
			if (out && typeof out === 'object' && !Array.isArray(out))
				for (const [k, v] of Object.entries(out as Record<string, unknown>)) if (known.has(k)) patch[k] = v;
		}
		return patch;
	}

	private async tablesWithAfterHooks(workspaceId: string): Promise<Set<string>> {
		const hit = this.afterTables.get(workspaceId);
		if (hit && Date.now() - hit.at < 30_000) return hit.tables;
		const rows = await this.db
			.systemRead('after-hooks')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select('body')
					.where('workspace_id', '=', workspaceId)
					.where('kind', '=', 'recordType')
					.where('archived_at', 'is', null)
					.execute(),
			);
		const tables = new Set(
			rows
				.map((r) => r.body as unknown as RecordTypeDef)
				.filter((rt) => (rt.hooks ?? []).some((h) => h.event.startsWith('after')))
				.map((rt) => rt.table),
		);
		this.afterTables.set(workspaceId, { at: Date.now(), tables });
		return tables;
	}

	/** Changes saved to a table: queue its after-hooks, a moment after the write commits. */
	async changed(workspaceId: string, environment: string, table: string, changes: string[]): Promise<void> {
		if (!changes.length || !(await this.tablesWithAfterHooks(workspaceId)).has(table)) return;
		for (const change of changes)
			await this.host.jobs.dispatch(
				HOOKS_AFTER_JOB,
				{ workspaceId, environment, change },
				{ singletonKey: `hook:${change}`, startAfterSeconds: 2 },
			);
	}

	/** Forget what was cached about a workspace's hooks (its data types changed). */
	forget(workspaceId: string): void {
		this.afterTables.delete(workspaceId);
	}

	/** One saved change: every matching after-hook of the data types on its table, as the app. */
	private async runAfter(workspaceId: string, environment: string, changeId: string): Promise<void> {
		const loaded = await this.db.systemRead('after-hook').run(async (tx) => {
			const change = await changeById(tx, workspaceId, environment, changeId);
			// Gone: the write was rolled back.
			if (!change) return undefined;
			const snap = await Snapshot.load(tx);
			const tz = await tx.selectFrom('workspaces').select('time_zone').where('id', '=', workspaceId).executeTakeFirst();
			return { change, snap, timeZone: tz?.time_zone ?? 'UTC' };
		});
		if (!loaded) return;
		const { change, snap, timeZone } = loaded;
		const table = [...snap.tables.values()].find((t) => t.id === change.table_id);
		const event = AFTER[change.operation];
		if (!table || !event) return;
		const before = byNameOf(table, change.before as Record<string, unknown> | null);
		const after = byNameOf(table, change.after as Record<string, unknown> | null);
		const p: Principal & { timeZone: string } = {
			workspaceId,
			environment,
			workspaceRole: 'admin',
			appRoles: [],
			actor: 'automation',
			displayName: 'A change',
			timeZone,
		};
		for (const name of snap.storedRecordTypes.keys()) {
			const rt = snap.recordType(name);
			if (rt?.table !== table.name) continue;
			// The record belongs to this data type when it is inside its scope, before or after the change.
			if (rt.scope && !matchesFilter(after ?? {}, rt.scope) && !matchesFilter(before ?? {}, rt.scope)) continue;
			for (const h of (rt.hooks ?? []).filter((x) => x.event === event)) {
				const fn = snap.functions.get(h.function);
				const app = fn ? ownerApp(snap, fn) : undefined;
				if (!fn || !app) continue;
				if (change.principal === `function:${app.slug}/${fn.name}`) continue; // its own write
				await this.functions.runHook(
					p,
					app,
					fn,
					{
						event,
						recordType: rt.name,
						change: { id: change.id, recordId: change.record_id, before, after, origin: change.origin ?? null },
					},
					{ draft: false, version: null },
				);
			}
		}
	}
}
