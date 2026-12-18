/**
 * Table shares (§13.4): a workspace shares one data type's records with another workspace. The owner workspace sees
 * its shares; the other workspace finds the ones made to it through system reads, by its own id.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0018_table_shares';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table table_shares (
			workspace_id text not null references workspaces(id),
			id text not null,
			record_type text not null,
			target_workspace_id text not null references workspaces(id),
			members jsonb,
			can_change boolean not null default false,
			created_by text not null,
			created_at timestamptz not null default now(),
			revoked_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index table_shares_id on table_shares (id);
		create index table_shares_target on table_shares (target_workspace_id) where revoked_at is null;
		alter table table_shares enable row level security;
		alter table table_shares force row level security;
		create policy table_shares_scope on table_shares
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
