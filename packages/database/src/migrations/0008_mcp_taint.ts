/**
 * The untrusted-content guard (§10.4, D24): a short-lived row per conversation that has read text written by people
 * outside the workspace (fields labelled `untrusted`). While it lasts, that conversation's writes become Proposals.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0008_mcp_taint';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table mcp_taint (
			workspace_id text not null,
			environment text not null,
			key text not null,
			fields jsonb not null default '[]',
			expires_at timestamptz not null,
			primary key (workspace_id, environment, key)
		);
		alter table mcp_taint enable row level security;
		alter table mcp_taint force row level security;
		create policy mcp_taint_scope on mcp_taint
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
