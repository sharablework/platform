/**
 * Store an optional requested access level on `access_requests` so users with view-only (or restricted role) access
 * can request a specific higher level (e.g. `edit` or `role:<name>`) directly from disabled controls inside an app.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0044_access_request_level';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table access_requests
			add column if not exists requested_level text;
	`.execute(db);
}
