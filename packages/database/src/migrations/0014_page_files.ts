/**
 * Images on pages (§7.3 `image` blocks): which stored blobs are page images, so only those are ever served by their
 * hash (an imported spreadsheet, also a blob, is never reachable this way).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0014_page_files';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table page_files (
			workspace_id text not null,
			hash text not null,
			content_type text not null,
			name text not null,
			size integer not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			primary key (workspace_id, hash)
		);
		alter table page_files enable row level security;
		alter table page_files force row level security;
		create policy page_files_scope on page_files
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
