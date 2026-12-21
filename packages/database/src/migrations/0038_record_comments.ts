/**
 * Record comments (Phase 11a): built-in discussion threads with `@mentions` on any record detail page.
 * Governed by workspace & environment RLS; reads/writes check the underlying record's permissions via `core/records`.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0038_record_comments';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table record_comments (
			workspace_id text not null references workspaces(id),
			environment text not null default 'production',
			id text not null,
			table_id text not null,
			record_id text not null,
			author_member_id text not null,
			author_name text not null,
			body text not null,
			mentions jsonb not null default '[]'::jsonb,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			deleted_at timestamptz,
			primary key (workspace_id, id)
		);
		create index record_comments_record
			on record_comments (workspace_id, environment, table_id, record_id, created_at asc);
		alter table record_comments enable row level security;
		alter table record_comments force row level security;
		create policy record_comments_scope on record_comments
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
