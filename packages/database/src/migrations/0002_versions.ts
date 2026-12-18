/**
 * Phase 2: versions and shared assets (§8.4, §8.7–§8.11). Definitions remain the drafts; published content lives in
 * immutable rows: asset versions (shared assets) and app versions (the app, its app-local assets and its lock).
 */
import { type Kysely, sql } from 'kysely';

export const name = '0002_versions';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table definitions
			add column scope text,                      -- 'workspace' (shared), an app id (app-local), or null (not yet in an app)
			add column owner text,                      -- member id of the accountable owner (shared assets)
			add column editors jsonb not null default '[]',
			add column latest text,                     -- latest published version of a shared asset
			add column deprecated jsonb,
			add column forked_from jsonb;

		create table asset_versions (
			workspace_id text not null,
			definition_id text not null,
			kind text not null,
			name text not null,
			version text not null,
			body jsonb not null,
			snapshot_hash text not null,
			dependencies jsonb not null default '[]',
			change jsonb not null,
			published_at timestamptz not null default now(),
			published_by jsonb not null,
			primary key (workspace_id, definition_id, version)
		);
		create index asset_versions_name on asset_versions (workspace_id, kind, name);

		create table app_versions (
			workspace_id text not null,
			id text not null,
			app_id text not null,
			number integer not null,
			created_at timestamptz not null default now(),
			created_by text not null,
			note text,
			app jsonb not null,
			local jsonb not null,
			lock jsonb not null,
			snapshot_hash text not null,
			impact jsonb not null default '{}',
			audiences jsonb not null default '{}',
			primary key (workspace_id, id),
			unique (workspace_id, app_id, number)
		);

		create table app_live (
			workspace_id text not null,
			app_id text not null,
			version_id text not null,
			activated_at timestamptz not null default now(),
			activated_by text not null,
			primary key (workspace_id, app_id)
		);

		create table upgrade_notices (
			workspace_id text not null,
			id text not null,
			kind text not null,
			consumer_app text not null,
			asset text not null,
			from_version text not null,
			to_version text not null,
			changes jsonb not null default '[]',
			impact jsonb not null default '{}',
			suggested_fixes jsonb not null default '[]',
			status text not null default 'open',
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create index upgrade_notices_consumer on upgrade_notices (workspace_id, consumer_app, status);
	`.execute(db);
	for (const t of ['asset_versions', 'app_versions', 'app_live', 'upgrade_notices']) {
		await sql
			.raw(`
			alter table ${t} enable row level security;
			alter table ${t} force row level security;
			create policy ${t}_scope on ${t} using (sharable_bypass() or workspace_id = sharable_ws())
				with check (sharable_bypass() or workspace_id = sharable_ws());
		`)
			.execute(db);
	}
}
