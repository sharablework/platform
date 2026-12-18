/**
 * Reading record trails (§12.9) for the machine's replay (§7.11.3) and the builder tools: an app's trails in a
 * window, one trail with its steps, and what passed through each block. Only builders read trails, and values in
 * them show as the viewer would see them in the app: hidden or masked by the data rules (§12.5).
 */
import type { Db } from '@sharablework/database';
import {
	canBuild,
	type Principal,
	ProblemError,
	type TrailDetail,
	type TrailSummary,
	type TrailWindow,
} from '@sharablework/metadata';
import { sql } from 'kysely';
import { isAppBuilder } from '../records/access.ts';
import type { RecordPrincipal, RecordsService } from '../records/service.ts';
import { Snapshot } from '../snapshot.ts';
import { TRAIL_DAYS } from './store.ts';

export type { TrailDetail, TrailSummary, TrailWindow };

const WINDOW_MS: Record<TrailWindow, number> = { hour: 3_600_000, day: 86_400_000, week: TRAIL_DAYS * 86_400_000 };

export interface TrailFilter {
	window?: TrailWindow;
	outcome?: 'ok' | 'stopped';
	surface?: string;
	block?: string;
	recordId?: string;
	/** Words from the record's title. */
	q?: string;
	/** Only reads and writes, or only writes (the timeline's default: reads are many and say little). */
	writes?: boolean;
	limit?: number;
}

function requireBuilder(p: Principal): void {
	if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can see how records moved through an app.');
}

export class TrailsService {
	constructor(
		private readonly db: Db,
		private readonly records: RecordsService,
		private readonly now: () => Date = () => new Date(),
	) {}

	private async requireAppBuilder(p: Principal, appSlug: string): Promise<void> {
		requireBuilder(p);
		if (!appSlug) return;
		const app = await this.db
			.asMember(p)
			.run(async (tx) =>
				[...(await Snapshot.load(tx)).apps.values()].find((a) => a.slug === appSlug || a.id === appSlug),
			);
		if (app && !isAppBuilder(p, app))
			throw new ProblemError('forbidden', 'Only builders of this app can view its record trails.');
	}

	async list(p: Principal, app: string, f: TrailFilter = {}): Promise<{ items: TrailSummary[]; window: TrailWindow }> {
		await this.requireAppBuilder(p, app);
		const window = f.window ?? 'hour';
		const since = new Date(this.now().getTime() - WINDOW_MS[window]);
		const rows = await this.db.asMember(p).run((tx) => {
			let q = tx
				.selectFrom('record_trails')
				.selectAll()
				.where('app', '=', app)
				.where('started_at', '>=', since)
				.orderBy('started_at', 'desc')
				.limit(Math.min(Math.max(f.limit ?? 300, 1), 1000));
			if (f.outcome === 'ok') q = q.where('outcome', '=', 'ok');
			if (f.outcome === 'stopped') q = q.where('outcome', '!=', 'ok');
			if (f.surface) q = q.where('surface', '=', f.surface);
			if (f.recordId) q = q.where('record_id', '=', f.recordId);
			if (f.q) q = q.where('record_title', 'ilike', `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
			if (f.writes !== false) q = q.where('operation', 'in', ['create', 'update', 'delete', 'restore', 'action']);
			if (f.block)
				q = q.where((eb) =>
					eb.or([
						eb('surface', '=', f.block as string),
						eb.exists(
							eb
								.selectFrom('record_trail_steps as s')
								.select(sql`1`.as('one'))
								.whereRef('s.trail_id', '=', 'record_trails.id')
								.whereRef('s.trail_started_at', '=', 'record_trails.started_at')
								.where('s.block', '=', f.block as string),
						),
					]),
				);
			return q.execute();
		});
		return { items: rows.map(summaryOf), window };
	}

	/** One trail, with its steps; values shown as the viewer would see them. */
	async get(p: RecordPrincipal, id: string): Promise<TrailDetail> {
		requireBuilder(p);
		const found = await this.db.asMember(p).run(async (tx) => {
			const t = await tx.selectFrom('record_trails').selectAll().where('id', '=', id).executeTakeFirst();
			if (!t) return undefined;
			const steps = await tx
				.selectFrom('record_trail_steps')
				.selectAll()
				.where('trail_id', '=', id)
				.where('trail_started_at', '=', t.started_at)
				.orderBy('seq')
				.execute();
			return { t, steps };
		});
		if (!found) {
			// A trail kept for a legal hold (§12.7) must still pass app builder and visibility checks.
			const held = await this.db
				.asMember(p)
				.run((tx) => tx.selectFrom('record_trails_held').select('trail').where('id', '=', id).executeTakeFirst());
			if (held) {
				const detail = held.trail as unknown as TrailDetail;
				await this.requireAppBuilder(p, detail.app ?? '');
				const shown = await this.visibility(p, detail.recordType ?? null, detail.app ?? '');
				return {
					...detail,
					steps: (detail.steps ?? []).map((s) => ({
						...s,
						detail: s.detail ? shown(s.detail as Record<string, unknown>) : null,
					})),
				};
			}
			throw new ProblemError('notFound', 'That trail is no longer kept (trails are kept 7 days).');
		}
		const { t, steps } = found;
		await this.requireAppBuilder(p, t.app);
		const shown = await this.visibility(p, t.record_type, t.app);
		return {
			...summaryOf(t),
			app: t.app,
			steps: steps.map((s) => ({
				seq: s.seq,
				at: new Date(s.at).toISOString(),
				ms: s.duration_ms,
				block: s.block,
				layer: s.layer,
				kind: s.kind,
				outcome: s.outcome,
				title: s.title,
				detail: s.detail ? shown(s.detail as Record<string, unknown>) : null,
			})),
		};
	}

	/** What passed through each block in the window, and what stopped there (§7.11.1 health). */
	async activity(
		p: Principal,
		app: string,
		window: TrailWindow = 'hour',
	): Promise<{ window: TrailWindow; blocks: Record<string, { passed: number; stopped: number }> }> {
		await this.requireAppBuilder(p, app);
		const since = new Date(this.now().getTime() - WINDOW_MS[window]);
		since.setUTCMinutes(0, 0, 0);
		const rows = await this.db.asMember(p).run((tx) =>
			tx
				.selectFrom('record_trail_counts')
				.select(['block', sql<number>`sum(passed)::int`.as('passed'), sql<number>`sum(stopped)::int`.as('stopped')])
				.where('app', '=', app)
				.where('hour', '>=', since)
				.groupBy('block')
				.execute(),
		);
		return {
			window,
			blocks: Object.fromEntries(rows.map((r) => [r.block, { passed: Number(r.passed), stopped: Number(r.stopped) }])),
		};
	}

	/**
	 * How a value in a step shows to this viewer: fields they can't see in the app read "Hidden", masked ones arrive
	 * masked. The check uses the data type as the viewer sees it in the app's preview, on the app's own channel.
	 */
	private async visibility(
		p: RecordPrincipal,
		recordType: string | null,
		app: string,
	): Promise<(d: Record<string, unknown>) => Record<string, unknown>> {
		if (!recordType) return (d) => d;
		let fields: Map<string, { mask?: string }>;
		try {
			const rt = await this.records.resolvedType(p, recordType, {
				...(app ? { app, draft: true } : {}),
				channel: 'ui',
			});
			fields = new Map(rt.fields.map((f) => [f.name, { mask: f.mask }]));
		} catch {
			fields = new Map();
		}
		return (d) => {
			const field = typeof d.field === 'string' ? d.field : undefined;
			if (!field || !('value' in d)) return d;
			const f = fields.get(field);
			if (!f) return { ...d, value: 'Hidden', hidden: true };
			if (f.mask) return { ...d, value: '••••', masked: true };
			return d;
		};
	}
}

function summaryOf(t: {
	id: string;
	started_at: Date;
	surface: string;
	channel: string;
	principal: string;
	record_type: string | null;
	record_id: string | null;
	record_title: string | null;
	operation: string;
	outcome: string;
	stopped_at: string | null;
	duration_ms: number;
	summary: string;
	record_count: number | null;
}): TrailSummary {
	return {
		id: t.id,
		at: new Date(t.started_at).toISOString(),
		surface: t.surface,
		channel: t.channel,
		principal: t.principal,
		recordType: t.record_type,
		recordId: t.record_id,
		recordTitle: t.record_title,
		operation: t.operation,
		outcome: t.outcome,
		stoppedAt: t.stopped_at,
		durationMs: t.duration_ms,
		summary: t.summary,
		recordCount: t.record_count,
	};
}
