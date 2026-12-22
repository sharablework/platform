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

/** Count active (non-archived) records per table across every environment in a workspace (for app deletion plans). */
export async function countTableRecordsAllEnvs(
	tx: Tx,
	workspaceId: string,
	tableIds: readonly string[],
): Promise<Map<string, Record<string, number>>> {
	const out = new Map<string, Record<string, number>>();
	if (tableIds.length === 0) return out;
	const rows = await tx
		.selectFrom('records')
		.select(['table_id', 'environment', sql<number>`count(*)::int`.as('n')])
		.where('workspace_id', '=', workspaceId)
		.where('table_id', 'in', tableIds)
		.where('archived_at', 'is', null)
		.groupBy(['table_id', 'environment'])
		.execute();
	for (const r of rows) {
		const map = out.get(r.table_id) ?? {};
		map[r.environment] = Number(r.n);
		out.set(r.table_id, map);
	}
	return out;
}

/** Permanently remove every record and history row for deleted tables across all environments of a workspace. */
export async function purgeTablesRecords(tx: Tx, workspaceId: string, tableIds: readonly string[]): Promise<void> {
	if (tableIds.length === 0) return;
	await tx
		.deleteFrom('record_history')
		.where('workspace_id', '=', workspaceId)
		.where('table_id', 'in', tableIds)
		.execute();
	await tx.deleteFrom('records').where('workspace_id', '=', workspaceId).where('table_id', 'in', tableIds).execute();
}
