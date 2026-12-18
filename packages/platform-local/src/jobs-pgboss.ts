/**
 * The `jobs` port on Postgres, with pg-boss (spec §3.1, D3). Every API task works the same queues, so jobs survive
 * restarts and deploys, and a schedule fires once per occurrence however many tasks run.
 *
 * pg-boss keeps its tables in the `pgboss` schema. `installJobs` creates and upgrades them as the database owner
 * (the migrate step); the API connects as the app role, which may only read and write them.
 */
import type { JobsPort } from '@sharablework/platform';
import { PgBoss } from 'pg-boss';

export const JOBS_SCHEMA = 'pgboss';

export interface PgBossJobsOptions {
	/** The app role's connection string. */
	connectionString: string;
	/** Connections for the queue's own pool. */
	max?: number;
	/** Seconds a running job may take to finish when the task stops. */
	stopTimeoutSeconds?: number;
	/** First retry delay; later retries back off up to 10 minutes. */
	retryDelaySeconds?: number;
	/** Tries to reach the database at start, backing off from 1 second. */
	startAttempts?: number;
}

export function createPgBossJobs(opts: PgBossJobsOptions): JobsPort {
	const boss = new PgBoss({
		connectionString: opts.connectionString,
		max: opts.max ?? 4,
		application_name: 'sharable:jobs',
		schema: JOBS_SCHEMA,
		migrate: false,
		createSchema: false,
	});
	boss.on('error', (e) => log('error', 'Job queue error', { error: e.message }));
	const queues = new Map<string, Promise<void>>();
	let started: Promise<PgBoss> | undefined;
	let stopping = false;

	const ready = () => {
		started ??= boss.start({ attempts: opts.startAttempts ?? 5 }).catch((e: Error) => {
			started = undefined;
			throw new Error(`The job queue could not start (${e.message}). Run the migrate step first.`);
		});
		return started;
	};
	/**
	 * pg-boss needs a queue before it accepts jobs. Every queue single-flights by key (`stately`), retries with
	 * backoff, and moves a job that never succeeds to `<name>.failed`.
	 */
	const queue = (name: string) => {
		let q = queues.get(name);
		if (!q) {
			q = (async () => {
				await ready();
				await boss.createQueue(`${name}.failed`, { retentionSeconds: 14 * 24 * 3600 });
				await boss.createQueue(name, {
					policy: 'stately',
					deadLetter: `${name}.failed`,
					retryLimit: 5,
					retryDelay: opts.retryDelaySeconds ?? 15,
					retryBackoff: true,
					retryDelayMax: 600,
				});
			})().catch((e) => {
				queues.delete(name);
				throw e;
			});
			queues.set(name, q);
		}
		return q;
	};

	return {
		async dispatch(name, payload, o) {
			await queue(name);
			// Without a key, each job is its own flight.
			return boss.send(name, payload, {
				singletonKey: o?.singletonKey ?? crypto.randomUUID(),
				...(o?.startAfterSeconds ? { startAfter: o.startAfterSeconds } : {}),
			});
		},
		handle(name, handler) {
			queue(name)
				.then(() =>
					boss.work(name, { pollingIntervalSeconds: 2 }, async ([job]) => {
						const t = Date.now();
						try {
							await handler(job.data);
							log('info', 'Job done', { job: name, id: job.id, ms: Date.now() - t });
						} catch (e) {
							log('error', 'Job failed', { job: name, id: job.id, error: (e as Error).message });
							throw e;
						}
					}),
				)
				.catch((e) => log('error', 'Job worker did not start', { job: name, error: (e as Error).message }));
		},
		async schedule(name, cron, payload) {
			await queue(name);
			await boss.schedule(name, cron, payload ?? null, { tz: 'UTC' });
		},
		async stop() {
			if (stopping || !started) return;
			stopping = true;
			await started.catch(() => undefined);
			await boss.stop({ graceful: true, timeout: (opts.stopTimeoutSeconds ?? 20) * 1000 });
		},
	};
}

/**
 * Create or upgrade pg-boss's tables as the database owner, then let the app role use them. Run on every migrate:
 * a pg-boss upgrade can add tables, and the grants cover them.
 */
export async function installJobs(ownerUrl: string, appRole: string): Promise<number | null> {
	if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error(`Invalid app role name '${appRole}'`);
	const boss = new PgBoss({
		connectionString: ownerUrl,
		max: 1,
		schema: JOBS_SCHEMA,
		supervise: false,
		schedule: false,
		application_name: 'sharable:migrate',
	});
	await boss.start();
	try {
		const db = boss.getDb();
		for (const statement of [
			`grant usage on schema ${JOBS_SCHEMA} to ${appRole}`,
			`grant select, insert, update, delete on all tables in schema ${JOBS_SCHEMA} to ${appRole}`,
			`grant usage, select on all sequences in schema ${JOBS_SCHEMA} to ${appRole}`,
			`grant execute on all functions in schema ${JOBS_SCHEMA} to ${appRole}`,
		])
			await db.executeSql(statement);
		return await boss.schemaVersion();
	} finally {
		await boss.stop({ graceful: false });
	}
}

function log(level: 'info' | 'error', msg: string, fields: Record<string, unknown>) {
	const line = JSON.stringify({ level, msg, ...fields });
	if (level === 'error') console.error(line);
	else console.log(line);
}
