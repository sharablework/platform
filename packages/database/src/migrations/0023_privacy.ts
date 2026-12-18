/**
 * Data subject requests (§12.7): what was asked about whom (by a hash, never the person's details), what was done,
 * and legal holds that keep a person's records from being anonymised or deleted.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0023_privacy';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table privacy_requests (
			workspace_id text not null references workspaces(id),
			id text not null,
			kind text not null,
			subject_hash text not null,
			subject_hint text not null,
			counts jsonb not null default '{}',
			result jsonb,
			created_by text not null,
			created_at timestamptz not null default now(),
			primary key (workspace_id, id)
		);
		create table legal_holds (
			workspace_id text not null references workspaces(id),
			id text not null,
			subject text not null,
			reason text not null,
			created_by text not null,
			created_at timestamptz not null default now(),
			released_at timestamptz,
			released_by text,
			primary key (workspace_id, id)
		);
	`.execute(db);
	for (const t of ['privacy_requests', 'legal_holds'])
		await sql
			.raw(`
				alter table ${t} enable row level security;
				alter table ${t} force row level security;
				create policy ${t}_scope on ${t}
					using (sharable_bypass() or workspace_id = sharable_ws())
					with check (sharable_bypass() or workspace_id = sharable_ws());
			`)
			.execute(db);
}
