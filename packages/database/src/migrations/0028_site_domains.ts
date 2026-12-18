/**
 * Customer site domains (§15.2): a public app on the customer's own domain. A domain belongs to one app; the edge's
 * reference (a CloudFront distribution tenant) and its state are kept with it.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0028_site_domains';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table site_domains (
			domain text primary key,
			workspace_id text not null references workspaces(id),
			app_id text not null,
			ref text not null,
			target text not null,
			state text not null default 'pending',
			detail text,
			created_by text not null,
			created_at timestamptz not null default now(),
			checked_at timestamptz
		);
		create index site_domains_app on site_domains (workspace_id, app_id);
		alter table site_domains enable row level security;
		alter table site_domains force row level security;
		create policy site_domains_scope on site_domains
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
