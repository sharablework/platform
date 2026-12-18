/**
 * Record trails (§12.9): each data plane call's steps, kept 7 days for the machine's replay (§7.11.3), and what passed
 * through each block per hour. Trails and their steps are partitioned by day, so a day is dropped at once; a default
 * partition catches anything written before its day's partition exists.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0030_record_trails';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table record_trails (
			workspace_id text not null,
			environment text not null,
			id text not null,
			started_at timestamptz not null,
			app text not null default '',
			surface text not null,
			channel text not null,
			principal text not null,
			principal_kind text not null,
			record_type text,
			record_id text,
			record_title text,
			operation text not null,
			outcome text not null,
			stopped_at text,
			duration_ms real not null,
			summary text not null,
			record_count integer,
			primary key (workspace_id, id, started_at)
		) partition by range (started_at);
		create table record_trails_default partition of record_trails default;
		create index record_trails_app on record_trails (workspace_id, environment, app, started_at desc);
		create index record_trails_record on record_trails (workspace_id, record_id);

		create table record_trail_steps (
			workspace_id text not null,
			trail_id text not null,
			trail_started_at timestamptz not null,
			seq integer not null,
			at timestamptz not null,
			duration_ms real,
			block text not null,
			layer text not null,
			kind text not null,
			outcome text not null,
			title text not null,
			detail jsonb,
			primary key (workspace_id, trail_id, seq, trail_started_at)
		) partition by range (trail_started_at);
		create table record_trail_steps_default partition of record_trail_steps default;

		create table record_trail_counts (
			workspace_id text not null,
			environment text not null,
			app text not null,
			hour timestamptz not null,
			block text not null,
			passed integer not null default 0,
			stopped integer not null default 0,
			primary key (workspace_id, environment, app, hour, block)
		);

		-- Trails of records under a legal hold (§12.7), kept past the 7 days until the hold is released.
		create table record_trails_held (
			workspace_id text not null,
			environment text not null,
			id text not null,
			record_id text not null,
			started_at timestamptz not null,
			trail jsonb not null,
			primary key (workspace_id, id)
		);
		create index record_trails_held_record on record_trails_held (workspace_id, record_id);

		alter table record_history add column trail_id text;
	`.execute(db);
	for (const t of ['record_trails', 'record_trails_default', 'record_trail_counts', 'record_trails_held'])
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t}
				using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))
				with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()));
		`)
			.execute(db);
	for (const t of ['record_trail_steps', 'record_trail_steps_default'])
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t}
				using (sharable_bypass() or workspace_id = sharable_ws())
				with check (sharable_bypass() or workspace_id = sharable_ws());
		`)
			.execute(db);
	// Day partitions: today and the next two are made ahead; days older than the window are dropped (§12.9). It runs
	// with the owner's rights (the app's role can't make tables), enforces RLS on every partition, and requires keep_days >= 1.
	await sql`
		create or replace function sharable_trail_partitions(keep_days integer) returns void language plpgsql
		security definer set search_path = public as $$
		declare
			d date;
			part record;
			t_name text;
			s_name text;
		begin
			if keep_days is null or keep_days < 1 then
				raise exception 'keep_days must be at least 1';
			end if;
			for i in 0..2 loop
				d := current_date + i;
				t_name := 'record_trails_' || to_char(d, 'YYYYMMDD');
				s_name := 'record_trail_steps_' || to_char(d, 'YYYYMMDD');
				execute format('create table if not exists %I partition of record_trails for values from (%L) to (%L)',
					t_name, d, d + 1);
				execute format('alter table %I enable row level security', t_name);
				execute format('alter table %I force row level security', t_name);
				if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t_name and policyname = t_name || '_scope') then
					execute format(
						'create policy %I on %I using (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env())) with check (sharable_bypass() or (workspace_id = sharable_ws() and environment = sharable_env()))',
						t_name || '_scope', t_name
					);
				end if;
				execute format('create table if not exists %I partition of record_trail_steps for values from (%L) to (%L)',
					s_name, d, d + 1);
				execute format('alter table %I enable row level security', s_name);
				execute format('alter table %I force row level security', s_name);
				if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = s_name and policyname = s_name || '_scope') then
					execute format(
						'create policy %I on %I using (sharable_bypass() or workspace_id = sharable_ws()) with check (sharable_bypass() or workspace_id = sharable_ws())',
						s_name || '_scope', s_name
					);
				end if;
			end loop;
			for part in
				select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid join pg_class p on p.oid = i.inhparent
				where p.relname in ('record_trails', 'record_trail_steps') and c.relname ~ '_[0-9]{8}$'
					and to_date(right(c.relname, 8), 'YYYYMMDD') < current_date - keep_days
			loop
				execute format('drop table if exists %I', part.relname);
			end loop;
			delete from record_trails_default where started_at < now() - make_interval(days => keep_days);
			delete from record_trail_steps_default where trail_started_at < now() - make_interval(days => keep_days);
			delete from record_trail_counts where hour < now() - make_interval(days => keep_days + 1);
		end $$;
		revoke execute on function sharable_trail_partitions(integer) from public;
		grant execute on function sharable_trail_partitions(integer) to sharable_app;
		select sharable_trail_partitions(7);
	`.execute(db);
}
