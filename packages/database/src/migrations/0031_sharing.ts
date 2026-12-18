/**
 * Sharing with people (§11.6): each app's access list (named people and their level, live, outside the version),
 * invitations (a one-time token by email, 7 days, bound to the address), and requests for access.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0031_sharing';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table app_access (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text not null,
			member_id text,
			email text,
			level text not null,
			added_by text not null,
			source jsonb not null default '{}',
			created_at timestamptz not null default now(),
			primary key (workspace_id, id),
			check ((member_id is null) <> (email is null))
		);
		create unique index app_access_member on app_access (workspace_id, app_id, member_id) where member_id is not null;
		create unique index app_access_email on app_access (workspace_id, app_id, email) where email is not null;

		create table invitations (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text,
			email text not null,
			workspace_role text,
			level text,
			target_path text not null,
			note text,
			invited_by text not null,
			token_hash text not null unique,
			expires_at timestamptz not null,
			sent_at timestamptz,
			accepted_at timestamptz,
			accepted_by text,
			revoked_at timestamptz,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create index invitations_email on invitations (workspace_id, email);

		create table access_requests (
			workspace_id text not null references workspaces(id),
			id text not null,
			app_id text not null,
			user_id text not null,
			email text not null,
			name text not null,
			target_path text not null,
			note text,
			status text not null default 'open',
			decided_by text,
			decided_at timestamptz,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create unique index access_requests_open on access_requests (workspace_id, app_id, user_id) where status = 'open';
	`.execute(db);
	for (const t of ['app_access', 'invitations', 'access_requests'])
		await sql
			.raw(`
				alter table ${t} enable row level security;
				alter table ${t} force row level security;
				create policy ${t}_scope on ${t}
					using (sharable_bypass() or workspace_id = sharable_ws())
					with check (sharable_bypass() or workspace_id = sharable_ws());
			`)
			.execute(db);
}
