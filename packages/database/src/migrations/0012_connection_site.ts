/**
 * Connections to vendors where each customer signs in at their own address (Salesforce My Domain): the sign-in
 * state keeps the address the person gave until the vendor sends them back. The connection keeps it inside its
 * encrypted credential, for refreshes.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0012_connection_site';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`alter table connection_states add column site text`.execute(db);
}
