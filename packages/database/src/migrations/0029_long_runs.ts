/** Long-running automations (§9.7): the task a run is on, while it runs. */
import { type Kysely, sql } from 'kysely';

export const name = '0029_long_runs';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`alter table function_runs add column long_ref text`.execute(db);
}
