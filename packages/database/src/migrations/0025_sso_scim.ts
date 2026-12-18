/**
 * Single sign-on and provisioning (§11.1, phase 6): which identity provider signs a workspace's people in (the
 * provider itself is Better Auth's `ssoProvider`), the proof that the workspace owns the email domain, SCIM tokens,
 * and the people the identity provider has provisioned (members, or waiting for their first sign-in).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0025_sso_scim';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table workspace_sso (
			workspace_id text primary key references workspaces(id),
			provider_id text not null unique,
			kind text not null,
			domain text not null,
			default_role text not null default 'member',
			verification_token text not null,
			verified_at timestamptz,
			created_by text not null,
			created_at timestamptz not null default now()
		);
		create table scim_tokens (
			workspace_id text not null references workspaces(id),
			id text not null,
			hash text not null,
			label text not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			last_used_at timestamptz,
			revoked_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index scim_tokens_id on scim_tokens (id);
		create table scim_users (
			workspace_id text not null references workspaces(id),
			id text not null,
			external_id text,
			user_name text not null,
			display_name text not null,
			active boolean not null default true,
			member_id text,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, id),
			unique (workspace_id, user_name)
		);
	`.execute(db);
	for (const t of ['workspace_sso', 'scim_tokens', 'scim_users'])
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
