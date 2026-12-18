/**
 * GitHub sync (§8.6): the workspace's installations of the Sharable GitHub App, the short-lived state of an
 * install in progress, and each app's link to a repository folder with the outcome of its last sync. Workspace
 * settings, not versioned: a link applies to whatever is published next.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0013_github';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table github_installations (
			workspace_id text not null,
			installation_id text not null unique,
			account text not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			primary key (workspace_id, installation_id)
		);
		create table github_states (
			state text primary key,
			workspace_id text not null,
			member_id text not null,
			return_to text not null,
			expires_at timestamptz not null
		);
		create table github_links (
			workspace_id text not null,
			app_id text not null,
			installation_id text not null,
			repo text not null,
			branch text not null,
			folder text not null,
			mode text not null default 'push',
			last_status text,
			last_at timestamptz,
			last_version integer,
			last_url text,
			last_error text,
			updated_at timestamptz not null default now(),
			primary key (workspace_id, app_id)
		);
	`.execute(db);
	for (const t of ['github_installations', 'github_links'])
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t}
				using (sharable_bypass() or workspace_id = sharable_ws())
				with check (sharable_bypass() or workspace_id = sharable_ws());
		`)
			.execute(db);
	await sql`
		alter table github_states enable row level security;
		alter table github_states force row level security;
		create policy github_states_bypass on github_states
			using (sharable_bypass())
			with check (sharable_bypass());
	`.execute(db);
}
