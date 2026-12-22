/**
 * Platform subscription billing (`workspace_billing`) and Stripe webhook idempotency (`stripe_webhook_events`).
 *
 * - `workspace_billing` is workspace-scoped with RLS (`sharable_bypass() or workspace_id = sharable_ws()`).
 *   `trial_used_at` is set once a workspace uses its 14-day free trial and is never cleared on cancellation so a
 *   workspace can only claim the free trial once.
 * - `stripe_webhook_events` is a global idempotency ledger protected by bypass-only RLS.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0041_billing';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table workspace_billing (
			workspace_id text primary key references workspaces(id) on delete cascade,
			stripe_customer_id text unique,
			stripe_subscription_id text unique,
			plan text not null default 'free' check (plan in ('free', 'pro', 'business', 'enterprise')),
			billing_interval text check (billing_interval in ('monthly', 'annual')),
			status text not null default 'active',
			trial_ends_at timestamptz,
			trial_used_at timestamptz,
			current_period_end timestamptz,
			cancel_at_period_end boolean not null default false,
			extra_builders integer not null default 0 check (extra_builders >= 0),
			addons jsonb not null default '{}'::jsonb,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now()
		);

		create table stripe_webhook_events (
			event_id text primary key,
			type text not null,
			received_at timestamptz not null default now()
		);

		alter table workspace_billing enable row level security;
		alter table workspace_billing force row level security;
		create policy workspace_billing_scope on workspace_billing
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());

		alter table stripe_webhook_events enable row level security;
		alter table stripe_webhook_events force row level security;
		create policy stripe_webhook_events_bypass on stripe_webhook_events
			using (sharable_bypass())
			with check (sharable_bypass());
	`.execute(db);
}
