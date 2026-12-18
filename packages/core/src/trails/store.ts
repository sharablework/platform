/**
 * Where record trails are kept (§12.9). Trails arrive from finished calls and are written in batches, after the
 * response, by a timer: a call never waits for its trail, and a trail that can't be written is dropped and counted.
 * Day partitions are made ahead and old days dropped by a daily job.
 */
import type { Db } from '@sharablework/database';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import type { Trail, TrailSink } from './trail.ts';

export const TRAIL_DAYS = 7;
const PRUNE_JOB = 'record-trails.prune';
const MAX_QUEUE = 20_000;

export class TrailStore implements TrailSink {
	private queue: Trail[] = [];
	private timer?: ReturnType<typeof setInterval>;
	private flushing?: Promise<void>;
	/** Trails dropped because they couldn't be written (or the queue was full). */
	dropped = 0;
	/** Trails written. */
	written = 0;
	/** Before old days are dropped: keep what legal holds need (§12.7). Set by core. */
	beforePrune?: () => Promise<void>;

	constructor(
		private readonly db: Db,
		private readonly host?: Host,
		private readonly intervalMs = 1000,
	) {
		host?.jobs.handle(PRUNE_JOB, async () => {
			await this.prune();
		});
	}

	async start(): Promise<void> {
		await this.prune().catch(() => undefined);
		await this.host?.jobs.schedule(PRUNE_JOB, '7 0 * * *');
		this.timer ??= setInterval(() => void this.flush(), this.intervalMs);
		this.timer.unref?.();
	}

	async stop(): Promise<void> {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		await this.flush();
	}

	add(trail: Trail): void {
		if (this.queue.length >= MAX_QUEUE) {
			this.dropped++;
			return;
		}
		this.queue.push(trail);
		if (this.queue.length >= 200 && !this.flushing) void this.flush();
	}

	/** Write what is waiting. Tests call it to see their trails at once. */
	async flush(): Promise<void> {
		if (this.flushing) await this.flushing;
		if (!this.queue.length) return;
		const batch = this.queue.splice(0, this.queue.length);
		this.flushing = this.write(batch)
			.then(() => {
				this.written += batch.length;
			})
			.catch(() => {
				this.dropped += batch.length;
			})
			.finally(() => {
				this.flushing = undefined;
			});
		await this.flushing;
	}

	/** Make today's partitions and the next two; drop days past the window (and their counts). */
	async prune(): Promise<void> {
		await this.beforePrune?.().catch(() => undefined);
		await this.db.systemWrite('record-trails-prune').run(async (tx) => {
			await sql`select sharable_trail_partitions(${TRAIL_DAYS})`.execute(tx);
		});
	}

	private async write(batch: Trail[]): Promise<void> {
		await this.db.systemWrite('record-trails').run(async (tx) => {
			await tx
				.insertInto('record_trails')
				.values(
					batch.map((t) => ({
						workspace_id: t.init.workspaceId,
						environment: t.init.environment,
						id: t.id,
						started_at: t.startedAt,
						app: t.init.app ?? '',
						surface: t.init.surface,
						channel: t.init.channel,
						principal: t.init.principal,
						principal_kind: t.init.principalKind,
						record_type: t.init.recordType ?? null,
						record_id: t.recordId ?? null,
						record_title: t.recordTitle?.slice(0, 200) ?? null,
						operation: t.init.operation,
						outcome: t.outcome,
						stopped_at: t.stoppedAt ?? null,
						duration_ms: Math.round(t.durationMs * 100) / 100,
						summary: t.summary.slice(0, 500),
						record_count: t.recordCount ?? null,
					})),
				)
				.execute();
			const steps = batch.flatMap((t) =>
				t.steps.map((s) => ({
					workspace_id: t.init.workspaceId,
					trail_id: t.id,
					trail_started_at: t.startedAt,
					seq: s.seq,
					at: s.at,
					duration_ms: s.ms === undefined ? null : Math.round(s.ms * 100) / 100,
					block: s.block,
					layer: s.layer,
					kind: s.kind,
					outcome: s.outcome,
					title: s.title.slice(0, 300),
					detail: (s.detail ? JSON.stringify(s.detail) : null) as never,
				})),
			);
			for (let i = 0; i < steps.length; i += 1000)
				await tx
					.insertInto('record_trail_steps')
					.values(steps.slice(i, i + 1000))
					.execute();
			// What passed through each block this hour, and what stopped there (§7.11.1 health, §12.9 counts).
			const counts = new Map<
				string,
				{ ws: string; env: string; app: string; hour: Date; block: string; passed: number; stopped: number }
			>();
			for (const t of batch) {
				const hour = new Date(t.startedAt);
				hour.setUTCMinutes(0, 0, 0);
				const blocks = new Set([t.init.surface, ...t.steps.map((s) => s.block)]);
				for (const block of blocks) {
					const key = `${t.init.workspaceId}|${t.init.environment}|${t.init.app ?? ''}|${hour.toISOString()}|${block}`;
					const c = counts.get(key) ?? {
						ws: t.init.workspaceId,
						env: t.init.environment,
						app: t.init.app ?? '',
						hour,
						block,
						passed: 0,
						stopped: 0,
					};
					if (t.stoppedAt === block) c.stopped++;
					else c.passed++;
					counts.set(key, c);
				}
			}
			const rows = [...counts.values()];
			for (let i = 0; i < rows.length; i += 1000)
				await tx
					.insertInto('record_trail_counts')
					.values(
						rows.slice(i, i + 1000).map((c) => ({
							workspace_id: c.ws,
							environment: c.env,
							app: c.app,
							hour: c.hour,
							block: c.block,
							passed: c.passed,
							stopped: c.stopped,
						})),
					)
					.onConflict((oc) =>
						oc.columns(['workspace_id', 'environment', 'app', 'hour', 'block']).doUpdateSet({
							passed: sql`record_trail_counts.passed + excluded.passed`,
							stopped: sql`record_trail_counts.stopped + excluded.stopped`,
						}),
					)
					.execute();
		});
	}
}
