/**
 * App contract versions (§14.3): each app version's contract and its semver, and how long a replaced major is still
 * served to clients that ask for it (90 days by default; the owner may extend it to a year).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0026_app_contracts';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table app_versions add column contract jsonb, add column contract_version text;
		create table app_contract_sunsets (
			workspace_id text not null references workspaces(id),
			app_id text not null,
			major int not null,
			sunset_at timestamptz not null,
			extended_by text,
			primary key (workspace_id, app_id, major)
		);
		alter table app_contract_sunsets enable row level security;
		alter table app_contract_sunsets force row level security;
		create policy app_contract_sunsets_scope on app_contract_sunsets
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
