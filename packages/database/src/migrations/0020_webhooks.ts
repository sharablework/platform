/**
 * Outbound events (§13.4): an app's webhooks, and the log of what was sent to each, with retries over three days.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0020_webhooks';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table webhooks (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text not null,
			url text not null,
			events jsonb not null,
			record_types jsonb,
			secret text not null,
			created_by text not null,
			status text not null default 'active',
			disabled_reason text,
			failing_since timestamptz,
			created_at timestamptz not null default now(),
			deleted_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index webhooks_id on webhooks (id);
		create index webhooks_active on webhooks (workspace_id) where deleted_at is null and status = 'active';
		alter table webhooks enable row level security;
		alter table webhooks force row level security;
		create policy webhooks_scope on webhooks
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());

		create table webhook_deliveries (
			workspace_id text not null references workspaces(id),
			id text not null,
			webhook_id text not null,
			event_type text not null,
			payload jsonb not null,
			status text not null default 'pending',
			attempts int not null default 0,
			last_status int,
			last_error text,
			next_attempt_at timestamptz,
			created_at timestamptz not null default now(),
			delivered_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index webhook_deliveries_id on webhook_deliveries (id);
		create index webhook_deliveries_hook on webhook_deliveries (workspace_id, webhook_id, created_at desc);
		alter table webhook_deliveries enable row level security;
		alter table webhook_deliveries force row level security;
		create policy webhook_deliveries_scope on webhook_deliveries
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
