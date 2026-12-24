/**
 * Opt-in session feedback submissions: captures a user's note, category tags, browser diagnostics,
 * frozen conversation transcript, frozen app structure snapshot (no record rows), design review
 * findings, and an optional screenshot for platform triage and agent-assisted review.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0043_session_feedback';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		create table session_feedback (
			workspace_id text not null,
			id text not null,
			member_id text not null,
			app_slug text,
			conversation_id text,
			status text not null default 'open',
			tags text[] not null default '{}',
			note text not null default '',
			diagnostics jsonb not null default '{}',
			transcript_snapshot jsonb,
			app_snapshot jsonb,
			design_review jsonb,
			screenshot_hash text,
			screenshot_mime text,
			resolution_note text,
			linked_pr text,
			created_at timestamptz not null default now(),
			resolved_at timestamptz,
			expires_at timestamptz not null default (now() + interval '90 days'),
			primary key (workspace_id, id)
		);
		create index session_feedback_status_idx on session_feedback (status, created_at desc);
		create index session_feedback_ws_idx on session_feedback (workspace_id, created_at desc);
		alter table session_feedback enable row level security;
		alter table session_feedback force row level security;
		create policy session_feedback_scope on session_feedback
			using (sharable_bypass() or workspace_id = sharable_ws())
			with check (sharable_bypass() or workspace_id = sharable_ws());
	`.execute(db);
}
