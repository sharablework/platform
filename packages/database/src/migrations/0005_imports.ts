/** Spreadsheet imports (§10.9, §13.2): an uploaded file, staged with its inferred columns until a table is made. */
import { type Kysely, sql } from 'kysely';

export const name = '0005_imports';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table imports (
			workspace_id text not null,
			id text not null,
			member_id text not null,
			filename text not null,
			blob_key text not null,
			sheets jsonb not null,
			table_name text,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		alter table imports enable row level security;
		alter table imports force row level security;
		create policy imports_scope on imports using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
