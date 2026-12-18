/**
 * Data API keys (§13.4, §14.2): a key for one app's data API, made by a person and acting as them there. Only a hash
 * of the secret is kept; the key is shown once.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0019_api_keys';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table api_keys (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text not null,
			member_id text not null,
			label text not null,
			hash text not null,
			read_only boolean not null default false,
			created_at timestamptz not null default now(),
			last_used_at timestamptz,
			revoked_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index api_keys_id on api_keys (id);
		create index api_keys_app on api_keys (workspace_id, app_id) where revoked_at is null;
		alter table api_keys enable row level security;
		alter table api_keys force row level security;
		create policy api_keys_scope on api_keys
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
