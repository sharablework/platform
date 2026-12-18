/**
 * Pipelines' reads and writes (§13.3), inside the data plane (§11.3): the current records of a source table, and
 * reconciling an output table with what a run made. Output records keep stable ids, so a run inserts what is new,
 * changes what differs, and removes what the pipeline no longer makes; nothing else is touched.
 */
import type { Tx } from '@sharablework/database';
import type { TableDef } from '@sharablework/metadata';

/** Every current (not archived) record of a table in an environment: id and values by field id. */
export async function sourceRecords(
	tx: Tx,
	a: { workspaceId: string; environment: string; table: TableDef },
): Promise<{ id: string; values: Record<string, unknown> }[]> {
	const rows = await tx
		.selectFrom('records')
		.select(['id', 'values'])
		.where('workspace_id', '=', a.workspaceId)
		.where('environment', '=', a.environment)
		.where('table_id', '=', a.table.id)
		.where('archived_at', 'is', null)
		.execute();
	return rows.map((r) => ({ id: r.id, values: r.values as Record<string, unknown> }));
}

/** Make the output table hold exactly `rows` (values by field id). */
export async function reconcileOutput(
	tx: Tx,
	a: {
		workspaceId: string;
		environment: string;
		table: TableDef;
		rows: { id: string; values: Record<string, unknown> }[];
		who: string;
	},
): Promise<{ created: number; updated: number; unchanged: number; deleted: number }> {
	const counts = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
	const existing = new Map(
		(
			await tx
				.selectFrom('records')
				.select(['id', 'values'])
				.where('workspace_id', '=', a.workspaceId)
				.where('environment', '=', a.environment)
				.where('table_id', '=', a.table.id)
				.execute()
		).map((r) => [r.id, r.values as Record<string, unknown>]),
	);
	for (const r of a.rows) {
		const prev = existing.get(r.id);
		existing.delete(r.id);
		const body = JSON.stringify(r.values);
		if (!prev) {
			await tx
				.insertInto('records')
				.values({
					workspace_id: a.workspaceId,
					environment: a.environment,
					id: r.id,
					table_id: a.table.id,
					values: body as never,
					created_by: a.who,
					updated_by: a.who,
				})
				.execute();
			counts.created++;
			continue;
		}
		const same = Object.keys({ ...prev, ...r.values }).every(
			(k) => JSON.stringify(prev[k] ?? null) === JSON.stringify(r.values[k] ?? null),
		);
		if (same) {
			counts.unchanged++;
			continue;
		}
		await tx
			.updateTable('records')
			.set((eb) => ({
				values: body as never,
				version: eb('version', '+', 1),
				updated_at: new Date(),
				updated_by: a.who,
				archived_at: null,
			}))
			.where('workspace_id', '=', a.workspaceId)
			.where('environment', '=', a.environment)
			.where('id', '=', r.id)
			.execute();
		counts.updated++;
	}
	if (existing.size) {
		const r = await tx
			.deleteFrom('records')
			.where('workspace_id', '=', a.workspaceId)
			.where('environment', '=', a.environment)
			.where('table_id', '=', a.table.id)
			.where('id', 'in', [...existing.keys()])
			.executeTakeFirst();
		counts.deleted = Number(r.numDeletedRows);
	}
	return counts;
}
