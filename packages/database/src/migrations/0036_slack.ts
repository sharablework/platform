/**
 * Slack extension persistence tables (`slack_ext_*`) with bypass-only RLS so they live inside the platform's
 * migration system rather than attempting runtime DDL under the non-superuser app role.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0036_slack';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table if not exists slack_ext_installations (
			install_key text primary key,
			team_id text not null,
			enterprise_id text,
			is_enterprise_install boolean not null default false,
			team_name text,
			bot_token text not null,
			bot_user_id text,
			scopes jsonb not null default '[]'::jsonb,
			installed_by text,
			installed_at timestamptz not null default now()
		);

		create table if not exists slack_ext_user_links (
			slack_team_id text not null,
			slack_user_id text not null,
			slack_enterprise_id text,
			sharable_user_id text not null,
			sharable_email text not null,
			sharable_name text not null,
			sharable_token text not null,
			connected_at timestamptz not null default now(),
			primary key (slack_team_id, slack_user_id)
		);

		create table if not exists slack_ext_nonces (
			nonce text primary key,
			data jsonb not null,
			expires_at timestamptz not null
		);

		create table if not exists slack_ext_pins (
			slack_team_id text not null,
			channel_id text not null,
			url text not null,
			workspace text not null,
			app text not null,
			title text not null,
			canvas_id text,
			bookmark_id text,
			pinned_by text not null,
			pinned_at timestamptz not null default now(),
			primary key (slack_team_id, channel_id, url)
		);
	`.execute(db);
	for (const t of ['slack_ext_installations', 'slack_ext_user_links', 'slack_ext_nonces', 'slack_ext_pins'])
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_bypass on ${t}
				using (sharable_bypass())
				with check (sharable_bypass());
		`)
			.execute(db);
}
