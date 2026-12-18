/**
 * Exports (§13.4) are runs: what a run made (a file), kept with it.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0021_exports';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`alter table runs add column result jsonb`.execute(db);
}
