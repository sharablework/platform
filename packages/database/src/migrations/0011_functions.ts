/**
 * Functions (§9.3, §9.7): `function_deployments` maps a function's bundle hash to its deployed ref (a Lambda version
 * or a local file), so the same code deploys once; `function_runs` is the run history the Studio and builder tools
 * show, with the logs the dispatcher returned (the data token never reaches them).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0011_functions';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table function_deployments (
			workspace_id text not null,
			environment text not null,
			name text not null,
			hash text not null,
			ref text not null,
			created_at timestamptz not null default now(),
			primary key (workspace_id, environment, name, hash)
		);
		alter table function_deployments enable row level security;
		alter table function_deployments force row level security;
		create policy function_deployments_scope on function_deployments
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));

		create table function_runs (
			workspace_id text not null,
			environment text not null,
			id text not null,
			app_id text not null,
			function_name text not null,
			trigger text not null,
			draft boolean not null default false,
			version_number integer,
			status text not null,
			started_by text not null,
			started_at timestamptz not null default now(),
			finished_at timestamptz,
			output jsonb,
			error text,
			logs jsonb not null default '[]',
			tests jsonb,
			primary key (workspace_id, environment, id)
		);
		create index function_runs_recent on function_runs (workspace_id, environment, app_id, function_name, started_at desc);
		alter table function_runs enable row level security;
		alter table function_runs force row level security;
		create policy function_runs_scope on function_runs
			using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
			with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
	`.execute(db);
}
