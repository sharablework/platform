/**
 * One-time sign-in tokens for links in AI conversations (§10.8): single use, 5 minutes, bound to the member and to
 * the link's target. Only a hash of the token is stored.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0003_link_tokens';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table link_tokens (
			workspace_id text not null,
			id text not null,
			token_hash text not null unique,
			user_id text not null,
			member_id text not null,
			app_slug text not null,
			target_path text not null,
			expires_at timestamptz not null,
			used_at timestamptz,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		alter table link_tokens enable row level security;
		alter table link_tokens force row level security;
		create policy link_tokens_scope on link_tokens using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
