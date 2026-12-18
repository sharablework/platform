/**
 * Record grants (§11.6.3): sharing one record with someone whose row filter would hide it gives them that record,
 * and no other, at `view` or `edit`. Kept beside the app's access list and removed with the person's entry.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0032_record_grants';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table record_grants (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text not null,
			member_id text,
			email text,
			record_type text not null,
			record_id text not null,
			level text not null,
			added_by text not null,
			source jsonb not null default '{}',
			created_at timestamptz not null default now(),
			primary key (workspace_id, id),
			check ((member_id is null) <> (email is null)),
			check (level in ('view', 'edit'))
		);
		create unique index record_grants_member on record_grants (workspace_id, app_id, member_id, record_type, record_id)
			where member_id is not null;
		create unique index record_grants_email on record_grants (workspace_id, app_id, email, record_type, record_id)
			where email is not null;
		alter table record_grants enable row level security;
		alter table record_grants force row level security;
		create policy record_grants_scope on record_grants
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
