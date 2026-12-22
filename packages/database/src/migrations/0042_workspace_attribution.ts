/**
 * Marketing attribution persistence on `workspaces.attribution` (nullable JSONB).
 *
 * Captures incoming `sharable_attr` cookie / fallback UTM query attribution on new user sign-up so growth
 * engineering can query first-touch and last-touch acquisition channels directly alongside `workspace_billing`
 * and `usage_events` in SQL.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0042_workspace_attribution';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table workspaces add column attribution jsonb;
		create index workspaces_attribution_first_channel
			on workspaces ((attribution->>'first_channel'))
			where attribution is not null;
		create index workspaces_attribution_aid
			on workspaces ((attribution->>'aid'))
			where attribution is not null;
	`.execute(db);
}
