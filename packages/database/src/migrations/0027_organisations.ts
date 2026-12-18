/**
 * Organisations and their asset library (§8.7, phase 6): workspaces of one organisation share assets across
 * workspaces on the same version model. The owning workspace publishes an asset to the organisation; another
 * workspace imports it as a read-only, pinned copy that new versions update.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0027_organisations';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table organisations (
			id text primary key,
			name text not null,
			created_by text not null,
			created_at timestamptz not null default now()
		);
		create table organisation_workspaces (
			organisation_id text not null references organisations(id),
			workspace_id text not null references workspaces(id),
			added_by text not null,
			added_at timestamptz not null default now(),
			primary key (organisation_id, workspace_id)
		);
		create index organisation_workspaces_ws on organisation_workspaces (workspace_id);
		create table org_assets (
			organisation_id text not null references organisations(id),
			workspace_id text not null references workspaces(id),
			definition_id text not null,
			kind text not null,
			name text not null,
			published_by text not null,
			published_at timestamptz not null default now(),
			primary key (organisation_id, workspace_id, definition_id)
		);
		create table org_imports (
			workspace_id text not null references workspaces(id),
			definition_id text not null,
			organisation_id text not null references organisations(id),
			source_workspace_id text not null references workspaces(id),
			kind text not null,
			name text not null,
			version text not null,
			imported_at timestamptz not null default now(),
			primary key (workspace_id, definition_id)
		);
		create index org_imports_source on org_imports (source_workspace_id, definition_id);
		-- Organisations span workspaces: only system scopes read and write them, after their own checks.
		alter table organisations enable row level security;
		alter table organisations force row level security;
		create policy organisations_scope on organisations using (sharable_bypass()) with check (sharable_bypass());
		alter table organisation_workspaces enable row level security;
		alter table organisation_workspaces force row level security;
		create policy organisation_workspaces_scope on organisation_workspaces using (sharable_bypass()) with check (sharable_bypass());
		alter table org_assets enable row level security;
		alter table org_assets force row level security;
		create policy org_assets_scope on org_assets using (sharable_bypass()) with check (sharable_bypass());
		alter table org_imports enable row level security;
		alter table org_imports force row level security;
		create policy org_imports_scope on org_imports
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
