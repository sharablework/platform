/**
 * Undo for one change (§8.3 change log): each change keeps the definition as it was before, and the assistant
 * conversation that made it, so a builder can undo it while nothing has changed it since.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0009_change_undo';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		alter table definition_changes
			add column before jsonb,
			add column conversation text,
			add column undone_at timestamptz;
		create index definition_changes_conversation on definition_changes (workspace_id, conversation, at desc)
			where conversation is not null;
	`.execute(db);
}
