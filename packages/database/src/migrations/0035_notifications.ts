/**
 * Notifications (§11.6.7): what happened that someone should see, in the bell beside their apps. One row per
 * person (by their sign-in user, so guests outside the workspace get them too) and event; emails are unchanged.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0035_notifications';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table notifications (
			workspace_id text not null references workspaces(id),
			id text not null,
			user_id text not null,
			kind text not null,
			title text not null,
			body text,
			link text not null,
			ref text,
			read_at timestamptz,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create index notifications_user on notifications (workspace_id, user_id, created_at desc);
		alter table notifications enable row level security;
		alter table notifications force row level security;
		create policy notifications_scope on notifications
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
