/**
 * Streams and runs (§13.1): one stream per synced table and environment, with its cursor and health, and the
 * history of its runs. Per environment, like the records they write.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0015_streams';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table streams (
			workspace_id text not null,
			environment text not null,
			table_id text not null,
			connection text not null,
			cursor text,
			status text not null default 'healthy',
			paused_for text,
			consecutive_failures integer not null default 0,
			auto_pause_count integer not null default 0,
			last_success_at timestamptz,
			last_failure_at timestamptz,
			last_failure_reason text,
			next_run_at timestamptz,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, environment, table_id)
		);
		create table runs (
			workspace_id text not null,
			environment text not null,
			id text not null,
			kind text not null,
			target text not null,
			trigger text not null,
			status text not null,
			cursor_start text,
			cursor_end text,
			started_at timestamptz not null default now(),
			finished_at timestamptz,
			counts jsonb not null default '{}',
			failures jsonb not null default '[]',
			error jsonb,
			started_by text not null,
			primary key (workspace_id, environment, id)
		);
		create index runs_target on runs (workspace_id, environment, target, started_at desc);
	`.execute(db);
	for (const t of ['streams', 'runs'])
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t}
				using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
				with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
		`)
			.execute(db);
}
