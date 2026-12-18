/**
 * Proposals (§10.4): a data write an AI assistant prepared, waiting for the person in that conversation to confirm
 * it. The confirmation token is stored hashed; it reaches only the person's widget, never the model.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0007_proposals';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table proposals (
			workspace_id text not null,
			environment text not null,
			id text not null,
			app text not null,
			member_id text not null,
			operation text not null,
			record_type text not null,
			record_id text,
			payload jsonb not null,
			diff jsonb not null,
			origin jsonb not null,
			token_hash text not null,
			status text not null default 'pending',
			created_at timestamptz not null default now(),
			expires_at timestamptz not null,
			decided_at timestamptz,
			result jsonb,
			error text,
			primary key (workspace_id, id)
		);
		create index proposals_member on proposals (workspace_id, member_id, status);
		alter table proposals enable row level security;
		alter table proposals force row level security;
		create policy proposals_scope on proposals
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
