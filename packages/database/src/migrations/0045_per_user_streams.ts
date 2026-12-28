/**
 * Per-user synced streams: allow one synced table (such as Gmail or Google Meet) to keep an independent cursor,
 * schedule, and health state per connected user in production (`streams` PK includes `connection`).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0045_per_user_streams';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table streams drop constraint streams_pkey;
		alter table streams add primary key (workspace_id, environment, table_id, connection);
		create index if not exists streams_table_idx on streams (workspace_id, environment, table_id);
	`.execute(db);
}
