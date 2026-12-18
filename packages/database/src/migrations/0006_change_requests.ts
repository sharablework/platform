/** Change requests (§8.7): a builder's suggested change to a shared asset they don't own, for its owner to accept. */
import { type Kysely, sql } from 'kysely';

export const name = '0006_change_requests';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table change_requests (
			workspace_id text not null,
			id text not null,
			definition_id text not null,
			asset text not null,
			base_version text not null,
			author text not null,
			patch jsonb not null,
			message text not null,
			status text not null default 'open',
			created_at timestamptz not null default now(),
			decided_at timestamptz,
			decided_by text,
			decision_note text,
			primary key (workspace_id, id)
		);
		create index change_requests_asset on change_requests (workspace_id, definition_id, status);
		alter table change_requests enable row level security;
		alter table change_requests force row level security;
		create policy change_requests_scope on change_requests using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
