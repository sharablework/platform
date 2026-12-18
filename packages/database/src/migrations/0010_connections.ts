/**
 * Connections (§4.4, §11.4): one person's or one service account's sign-in to a connector, per environment. The
 * credential is envelope-encrypted with the context {workspaceId, environment, connectionId, field}; a plaintext
 * token here would count as expired. `connection_states` holds the short-lived OAuth state between start and callback.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0010_connections';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table connections (
			workspace_id text not null,
			environment text not null,
			id text not null,
			name text not null,
			connector text not null,
			label text not null,
			member_id text not null,
			mode text not null default 'perUser',
			status text not null default 'active',
			account text,
			credential text not null,
			expires_at timestamptz,
			refresh_failures integer not null default 0,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, environment, id)
		);
		create index connections_connector on connections (workspace_id, environment, connector, member_id);
		create unique index connections_name on connections (workspace_id, environment, name) where status <> 'retired';
		alter table connections enable row level security;
		alter table connections force row level security;
		create policy connections_scope on connections
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));

		create table connection_states (
			state text primary key,
			workspace_id text not null,
			environment text not null,
			member_id text not null,
			connector text not null,
			return_to text not null,
			expires_at timestamptz not null
		);
		alter table connection_states enable row level security;
		alter table connection_states force row level security;
		create policy connection_states_bypass on connection_states
			using (sharable_bypass())
			with check (sharable_bypass());
	`.execute(db);
}
