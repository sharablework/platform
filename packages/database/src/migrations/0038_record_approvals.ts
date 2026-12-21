/**
 * Record approvals (Phase 10c): human-in-the-loop approval requests for lifecycle state transitions on customer
 * records (e.g. approving an expense, PTO request, or deal discount — never for app publishing, per §1.3 #3).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0038_record_approvals';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table record_approvals (
			workspace_id text not null references workspaces(id),
			environment text not null default 'production',
			id text not null,
			app_id text not null,
			record_type text not null,
			record_id text not null,
			field_name text not null,
			from_state text not null,
			to_state text not null,
			on_reject_state text,
			status text not null default 'pending',
			requested_by text not null,
			requested_at timestamptz not null default now(),
			note text,
			approver_member_id text,
			approver_roles jsonb not null default '[]'::jsonb,
			decided_by text,
			decided_at timestamptz,
			decision_note text,
			primary key (workspace_id, id)
		);
		create index record_approvals_lookup
			on record_approvals (workspace_id, environment, app_id, status, requested_at desc);
		create index record_approvals_record
			on record_approvals (workspace_id, environment, record_type, record_id);
		alter table record_approvals enable row level security;
		alter table record_approvals force row level security;
		create policy record_approvals_scope on record_approvals
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
