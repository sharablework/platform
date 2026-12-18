/**
 * Secrets for code (§9.3 `secrets`): per environment, encrypted with the workspace's key; values are never read
 * back, only given to the functions that declare them.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0017_secrets';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table secrets (
			workspace_id text not null,
			environment text not null,
			name text not null,
			ciphertext text not null,
			updated_by text not null,
			updated_at timestamptz not null default now(),
			primary key (workspace_id, environment, name)
		);
		alter table secrets enable row level security;
		alter table secrets force row level security;
		create policy secrets_scope on secrets
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
