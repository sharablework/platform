/**
 * Data-plane helper (§11.3): counts active (non-archived) rows per table in one environment so the machine view can
 * display real table row counts without reaching across the data-plane boundary.
 */
import type { Tx } from '@sharablework/database';
import { sql } from 'kysely';

export async function countTableRecords(
	tx: Tx,
	workspaceId: string,
	environment: string,
	tableIds: readonly string[],
): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	if (tableIds.length === 0) return out;
	const rows = await tx
		.selectFrom('records')
		.select(['table_id', sql<number>`count(*)::int`.as('n')])
		.where('workspace_id', '=', workspaceId)
		.where('environment', '=', environment)
		.where('table_id', 'in', tableIds)
		.where('archived_at', 'is', null)
		.groupBy('table_id')
		.execute();
	for (const r of rows) out.set(r.table_id, Number(r.n));
	return out;
}
