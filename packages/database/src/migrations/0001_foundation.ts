/**
 * Phase 0/1 foundation: workspaces, members, environments, definitions and their change log, native record
 * storage (§5.3: one `records` table, values jsonb, partitioned by workspace), record history, audit and usage.
 *
 * Row-level security on (workspace_id[, environment]) is defence in depth (§11.3). The application connects as the
 * `sharable_app` role, which is not a superuser, so the policies apply to it. Every scoped transaction sets
 * `sharable.workspace_id` and `sharable.environment`; system work sets `sharable.bypass = 'on'` with a reason.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0001_foundation';

const PARTITIONS = 8;

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>, opts: { appRole: string; appPassword: string }): Promise<void> {
	if (!/^[a-z_][a-z0-9_]*$/.test(opts.appRole)) throw new Error(`Invalid app role name '${opts.appRole}'`);
	const role = sql.id(opts.appRole);
	const password = opts.appPassword.replace(/'/g, "''");
	await sql
		.raw(`
		do $$ begin
			if not exists (select 1 from pg_roles where rolname = '${opts.appRole}') then
				create role ${opts.appRole} login password '${password}' nosuperuser nobypassrls;
			end if;
		end $$;
	`)
		.execute(db);

	await sql`
		create function sharable_ws() returns text language sql stable as
			$f$ select nullif(current_setting('sharable.workspace_id', true), '') $f$;
		create function sharable_env() returns text language sql stable as
			$f$ select nullif(current_setting('sharable.environment', true), '') $f$;
		create function sharable_bypass() returns boolean language sql stable as
			$f$ select coalesce(current_setting('sharable.bypass', true), '') = 'on' $f$;

		create table workspaces (
			id text primary key,
			slug text not null unique,
			name text not null,
			time_zone text not null default 'UTC',
			settings jsonb not null default '{}',
			created_at timestamptz not null default now(),
			created_by text not null
		);

		create table members (
			id text primary key,
			workspace_id text not null references workspaces(id) on delete cascade,
			user_id text not null,
			role text not null check (role in ('owner', 'admin', 'builder', 'member', 'guest')),
			display_name text not null,
			email text not null,
			created_at timestamptz not null default now(),
			unique (workspace_id, user_id)
		);
		create index members_user on members (user_id);

		create table environments (
			workspace_id text not null references workspaces(id) on delete cascade,
			name text not null,
			kind text not null check (kind in ('production', 'sandbox')),
			created_at timestamptz not null default now(),
			primary key (workspace_id, name)
		);

		create table definitions (
			workspace_id text not null references workspaces(id) on delete cascade,
			id text not null,
			kind text not null,
			name text not null,
			app_id text,
			body jsonb not null,
			revision integer not null default 1,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			created_by text not null,
			updated_by text not null,
			archived_at timestamptz,
			primary key (workspace_id, id)
		);
		create unique index definitions_name on definitions (workspace_id, kind, name) where archived_at is null;

		create table definition_changes (
			workspace_id text not null references workspaces(id) on delete cascade,
			id text not null,
			at timestamptz not null default now(),
			principal text not null,
			origin text not null,
			host text,
			model text,
			definition_id text not null,
			kind text not null,
			name text not null,
			summary text not null,
			patch jsonb not null,
			revision integer not null,
			primary key (workspace_id, id)
		);
		create index definition_changes_def on definition_changes (workspace_id, definition_id, at desc);

		create table records (
			workspace_id text not null,
			environment text not null,
			id text not null,
			table_id text not null,
			external_id text,
			values jsonb not null default '{}',
			version integer not null default 1,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			created_by text not null,
			updated_by text not null,
			archived_at timestamptz,
			sample boolean not null default false,
			lineage jsonb,
			primary key (workspace_id, environment, id)
		) partition by hash (workspace_id);
		create index records_table on records (workspace_id, environment, table_id, archived_at, created_at desc);
		create unique index records_external on records (workspace_id, environment, table_id, external_id) where external_id is not null;

		create table record_history (
			workspace_id text not null,
			environment text not null,
			id text not null,
			record_id text not null,
			table_id text not null,
			at timestamptz not null default now(),
			principal text not null,
			channel text not null,
			origin text,
			operation text not null,
			before jsonb,
			after jsonb,
			changed text[] not null default '{}',
			primary key (workspace_id, environment, id)
		);
		create index record_history_record on record_history (workspace_id, environment, record_id, at desc);

		create table audit_log (
			workspace_id text not null,
			id text not null,
			at timestamptz not null default now(),
			principal text not null,
			actor text not null,
			action text not null,
			target_kind text not null,
			target_id text not null,
			environment text,
			channel text,
			detail jsonb not null default '{}',
			primary key (workspace_id, id)
		);
		create index audit_log_at on audit_log (workspace_id, at desc);

		create table usage_events (
			workspace_id text not null,
			id text not null,
			at timestamptz not null default now(),
			kind text not null,
			quantity double precision not null default 1,
			detail jsonb not null default '{}',
			primary key (workspace_id, id)
		);
		create index usage_events_at on usage_events (workspace_id, kind, at desc);
	`.execute(db);

	for (let i = 0; i < PARTITIONS; i++) {
		await sql
			.raw(`create table records_p${i} partition of records for values with (modulus ${PARTITIONS}, remainder ${i})`)
			.execute(db);
	}

	// Row-level security (§11.3). Workspace tables match the scoped workspace; record tables also match the
	// environment. `members` and `workspaces` are also readable by user id for sign-in routing (through bypass).
	const wsTables = [
		'workspaces',
		'members',
		'environments',
		'definitions',
		'definition_changes',
		'audit_log',
		'usage_events',
	];
	for (const t of wsTables) {
		const col = t === 'workspaces' ? 'id' : 'workspace_id';
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t} using (sharable_bypass() or ${col} = sharable_ws())
				with check (sharable_bypass() or ${col} = sharable_ws());
		`)
			.execute(db);
	}
	for (const t of ['records', 'record_history']) {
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
	for (let i = 0; i < PARTITIONS; i++) {
		await sql
			.raw(`alter table records_p${i} enable row level security; alter table records_p${i} force row level security;`)
			.execute(db);
		await sql
			.raw(`create policy records_p${i}_scope on records_p${i}
				using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
				with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));`)
			.execute(db);
	}

	await sql`grant usage on schema public to ${role}`.execute(db);
	await sql`grant select, insert, update, delete on all tables in schema public to ${role}`.execute(db);
	await sql`alter default privileges in schema public grant select, insert, update, delete on tables to ${role}`.execute(
		db,
	);
	await sql`grant execute on all functions in schema public to ${role}`.execute(db);
}
