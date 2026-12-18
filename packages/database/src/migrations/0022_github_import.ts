/**
 * GitHub import (§8.6, two-way): where the linked branch was when Sharable last agreed with it (a commit, and the
 * package files then, by hash), and the state of bringing its changes in, including changes waiting for a choice.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0022_github_import';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table github_links
			add column last_commit text,
			add column synced_hashes jsonb,
			add column import_status text,
			add column import_at timestamptz,
			add column import_commit text,
			add column import_error text,
			add column pending jsonb
	`.execute(db);
}
