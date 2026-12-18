/** Reminders for unopened invitations (§11.6.4): each invitation is reminded at most once. */
import { type Kysely, sql } from 'kysely';

export const name = '0033_invite_reminders';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`alter table invitations add column reminded_at timestamptz`.execute(db);
}
