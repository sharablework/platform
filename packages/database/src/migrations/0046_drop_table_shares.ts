/**
 * Remove the cross-workspace Shared Tables (`table_shares`) feature while general sharing is being refactored.
 * Drops `table_shares` and retires any orphaned `share_*` connections.
 */
import { type Kysely, sql } from 'kysely';

export const name = '0046_drop_table_shares';

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`
		update connections
		set status = 'retired', updated_at = now()
		where connector like 'share_%' and status <> 'retired';
		drop table if exists table_shares;
	`.execute(db);
}
