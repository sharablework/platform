/** Studio assistant conversations (§10.5): kept exactly as the model returned them, appended to, never edited. */
import { type Kysely, sql } from 'kysely';

export const name = '0004_assistant';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table assistant_conversations (
			workspace_id text not null,
			id text not null,
			member_id text not null,
			app_slug text,
			title text not null,
			messages jsonb not null default '[]',
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create index assistant_conversations_member on assistant_conversations (workspace_id, member_id, updated_at desc);
		alter table assistant_conversations enable row level security;
		alter table assistant_conversations force row level security;
		create policy assistant_conversations_scope on assistant_conversations
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
