/**
 * Numbered migrations from a static registry (no file-system discovery, so bundles and tests see the same list).
 * Migrations run as the database owner; the application connects as the app role.
 */
import { type Kysely, sql } from 'kysely';
import * as m0001 from './migrations/0001_foundation.ts';
import * as m0002 from './migrations/0002_versions.ts';
import * as m0003 from './migrations/0003_link_tokens.ts';
import * as m0004 from './migrations/0004_assistant.ts';
import * as m0005 from './migrations/0005_imports.ts';
import * as m0006 from './migrations/0006_change_requests.ts';
import * as m0007 from './migrations/0007_proposals.ts';
import * as m0008 from './migrations/0008_mcp_taint.ts';
import * as m0009 from './migrations/0009_change_undo.ts';
import * as m0010 from './migrations/0010_connections.ts';
import * as m0011 from './migrations/0011_functions.ts';
import * as m0012 from './migrations/0012_connection_site.ts';
import * as m0013 from './migrations/0013_github.ts';
import * as m0014 from './migrations/0014_page_files.ts';
import * as m0015 from './migrations/0015_streams.ts';
import * as m0016 from './migrations/0016_admin_requests.ts';
import * as m0017 from './migrations/0017_secrets.ts';
import * as m0018 from './migrations/0018_table_shares.ts';
import * as m0019 from './migrations/0019_api_keys.ts';
import * as m0020 from './migrations/0020_webhooks.ts';
import * as m0021 from './migrations/0021_exports.ts';
import * as m0022 from './migrations/0022_github_import.ts';
import * as m0023 from './migrations/0023_privacy.ts';
import * as m0024 from './migrations/0024_connector_probes.ts';
import * as m0025 from './migrations/0025_sso_scim.ts';
import * as m0026 from './migrations/0026_app_contracts.ts';
import * as m0027 from './migrations/0027_organisations.ts';
import * as m0028 from './migrations/0028_site_domains.ts';
import * as m0029 from './migrations/0029_long_runs.ts';
import * as m0030 from './migrations/0030_record_trails.ts';
import * as m0031 from './migrations/0031_sharing.ts';
import * as m0032 from './migrations/0032_record_grants.ts';
import * as m0033 from './migrations/0033_invite_reminders.ts';
import * as m0034 from './migrations/0034_access_list_from_definitions.ts';
import * as m0035 from './migrations/0035_notifications.ts';
import * as m0036 from './migrations/0036_slack.ts';
import * as m0037 from './migrations/0037_connection_options.ts';
import * as m0038 from './migrations/0038_record_approvals.ts';
import * as m0039 from './migrations/0039_record_comments.ts';
import * as m0040 from './migrations/0040_groups.ts';
import * as m0041 from './migrations/0041_billing.ts';
import * as m0042 from './migrations/0042_record_files.ts';
import * as m0043 from './migrations/0043_session_feedback.ts';
import * as m0044 from './migrations/0044_access_request_level.ts';
import * as m0045 from './migrations/0045_per_user_streams.ts';
import * as m0046 from './migrations/0046_drop_table_shares.ts';

export interface MigrationOptions {
	appRole: string;
	appPassword: string;
}

interface Migration {
	name: string;
	// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
	up(db: Kysely<any>, opts: MigrationOptions): Promise<void>;
}

export const MIGRATIONS: Migration[] = [
	m0001,
	m0002,
	m0003,
	m0004,
	m0005,
	m0006,
	m0007,
	m0008,
	m0009,
	m0010,
	m0011,
	m0012,
	m0013,
	m0014,
	m0015,
	m0016,
	m0017,
	m0018,
	m0019,
	m0020,
	m0021,
	m0022,
	m0023,
	m0024,
	m0025,
	m0026,
	m0027,
	m0028,
	m0029,
	m0030,
	m0031,
	m0032,
	m0033,
	m0034,
	m0035,
	m0036,
	m0037,
	m0038,
	m0039,
	m0040,
	m0041,
	m0042,
	m0043,
	m0044,
	m0045,
	m0046,
];

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function migrate(db: Kysely<any>, opts: MigrationOptions): Promise<string[]> {
	await sql`
		create table if not exists sharable_migrations (
			id integer primary key,
			name text not null,
			applied_at timestamptz not null default now()
		)
	`.execute(db);
	const applied: string[] = [];
	// One migrator at a time, holding the advisory lock on a single checked-out connection.
	await db.connection().execute(async (conn) => {
		await sql`select pg_advisory_lock(727274)`.execute(conn);
		try {
			const done = await sql<{ id: number }>`select id from sharable_migrations`.execute(conn);
			const doneIds = new Set(done.rows.map((r) => r.id));
			for (const [i, m] of MIGRATIONS.entries()) {
				const id = i + 1;
				if (doneIds.has(id)) continue;
				await conn.transaction().execute(async (trx) => {
					await m.up(trx, opts);
					await sql`insert into sharable_migrations (id, name) values (${id}, ${m.name})`.execute(trx);
				});
				applied.push(m.name);
			}
			// Lock down sharable_migrations with bypass-only RLS once sharable_bypass() exists.
			await sql`
				alter table sharable_migrations enable row level security;
				alter table sharable_migrations force row level security;
				do $$ begin
					if not exists (
						select 1 from pg_policies where schemaname = 'public' and tablename = 'sharable_migrations' and policyname = 'sharable_migrations_bypass'
					) then
						create policy sharable_migrations_bypass on sharable_migrations
							using (sharable_bypass())
							with check (sharable_bypass());
					end if;
				end $$;
			`.execute(conn);
		} finally {
			await sql`select pg_advisory_unlock(727274)`.execute(conn);
		}
	});
	return applied;
}
