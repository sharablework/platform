/**
 * Workspace Groups / Teams (Phase 12a): first-class groups managed by workspace admins or synced via SCIM 2.0
 * (`/api/scim/v2/Groups`), powering `{ context: 'currentUserGroups' }` row filters across apps.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0040_groups';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table workspace_groups (
			workspace_id text not null references workspaces(id),
			id text not null,
			name text not null,
			display_name text not null,
			external_id text,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now(),
			primary key (workspace_id, id),
			unique (workspace_id, name)
		);
		create table workspace_group_members (
			workspace_id text not null references workspaces(id),
			group_id text not null,
			member_id text not null,
			added_at timestamptz not null default now(),
			primary key (workspace_id, group_id, member_id),
			foreign key (workspace_id, group_id) references workspace_groups(workspace_id, id) on delete cascade
		);
		create index workspace_group_members_member
			on workspace_group_members (workspace_id, member_id);

		alter table workspace_groups enable row level security;
		alter table workspace_groups force row level security;
		create policy workspace_groups_scope on workspace_groups
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());

		alter table workspace_group_members enable row level security;
		alter table workspace_group_members force row level security;
		create policy workspace_group_members_scope on workspace_group_members
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
