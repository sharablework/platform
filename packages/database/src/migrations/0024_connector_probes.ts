/**
 * The live connector monitor (§4.5): each connection's daily probes, derived from its connector's manifest and the
 * tables made from it. Read-only calls; the results say whether the system still answers as expected.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0024_connector_probes';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table connector_probes (
			workspace_id text not null references workspaces(id),
			environment text not null,
			id text not null,
			connection_id text not null,
			at timestamptz not null default now(),
			ok boolean not null,
			results jsonb not null,
			primary key (workspace_id, id)
		);
		create index connector_probes_connection on connector_probes (workspace_id, connection_id, at desc);
		alter table connector_probes enable row level security;
		alter table connector_probes force row level security;
		create policy connector_probes_scope on connector_probes
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
