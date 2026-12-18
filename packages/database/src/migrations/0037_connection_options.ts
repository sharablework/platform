/**
 * Structured connection options (SDK `manifest.connectOptions`): keep validated multi-field options on the
 * short-lived OAuth state row until the vendor redirects back to `/api/connections/callback`.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0037_connection_options';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`alter table connection_states add column options jsonb`.execute(db);
}
