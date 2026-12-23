/**
 * Record file attachments (`file` fields): governed per-app blob registry with workspace RLS.
 * Only files registered here can be served via `/_files/:id`, and only to principals admitted to the owning app.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0042_record_files';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table record_files (
			workspace_id text not null,
			id text not null,
			app_id text not null,
			hash text not null,
			name text not null,
			size integer not null,
			mime text not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create index record_files_app_idx on record_files (workspace_id, app_id);
		alter table record_files enable row level security;
		alter table record_files force row level security;
		create policy record_files_scope on record_files
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
