/**
 * Admin setup requests (§10.9): when a system only lets apps its admin approved connect, the person asks their admin
 * here. `needed` when the system refused, `open` once asked, `done` once someone connects it, or `dismissed`.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0016_admin_requests';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table admin_requests (
			workspace_id text not null,
			id text not null,
			environment text not null,
			connector text not null,
			requested_by text not null,
			status text not null check (status in ('needed', 'open', 'done', 'dismissed')),
			note text,
			created_at timestamptz not null default now(),
			resolved_at timestamptz,
			resolved_by text,
			seen_at timestamptz,
			primary key (workspace_id, id)
		);
		create index admin_requests_open on admin_requests (workspace_id, connector, status);
		alter table admin_requests enable row level security;
		alter table admin_requests force row level security;
		create policy admin_requests_scope on admin_requests
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
