/**
 * The mirror of a synced table (§5.3, §13.1): the reconciler that writes a page of vendor records into the record
 * store, and removing what the vendor deleted. Part of the data plane: streams call it, nothing else writes here.
 *
 * Ids are the vendor's (and so is the external id). A value overwrites, null clears, an absent key keeps the stored
 * value, and stored calculations are worked out again. A record that can't be written is counted and listed, and the
 * rest of the page is still written.
 *
 * Every change the sync makes is in the record's history, with origin `sync`, like any other change: what the
 * `after*` hooks and events that arrive with functions (§9.3) fire from.
 */
import type { VendorRecord } from '@sharablework/connector-sdk';
import type { Tx } from '@sharablework/database';
import { newId, type Principal, sourcedFields, type TableDef } from '@sharablework/metadata';
import { applyFormulas, storedFormulas } from './recalculate.ts';

/** One change the sync made, in the record's history. */
async function syncHistory(
	tx: Tx,
	p: Principal,
	table: TableDef,
	recordId: string,
	operation: 'create' | 'update' | 'delete' | 'restore',
	before: Record<string, unknown> | null,
	after: Record<string, unknown> | null,
): Promise<string> {
	const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
	const changed =
		operation === 'delete'
			? []
			: [...keys].filter((k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null)).sort();
	const id = newId('chg');
	await tx
		.insertInto('record_history')
		.values({
			workspace_id: p.workspaceId,
			environment: p.environment,
			id,
			record_id: recordId,
			table_id: table.id,
			principal: `sync:${table.connection?.connection}`,
			channel: 'pipeline',
			origin: 'sync',
			operation,
			before: (before ? JSON.stringify(before) : null) as never,
			after: (after ? JSON.stringify(after) : null) as never,
			changed,
		})
		.execute();
	return id;
}

export interface MirrorCounts {
	received: number;
	created: number;
	updated: number;
	unchanged: number;
	failed: number;
}

/** Live (not archived) mirrored record ids of a table, to find what a full read didn't see. */
export async function mirroredIds(tx: Tx, tableId: string): Promise<string[]> {
	const rows = await tx
		.selectFrom('records')
		.select('id')
		.where('table_id', '=', tableId)
		.where('archived_at', 'is', null)
		.where('external_id', 'is not', null)
		.execute();
	return rows.map((r) => r.id);
}

/** How many records a table holds (not archived). */
export async function recordCount(tx: Tx, tableId: string): Promise<number> {
	const n = await tx
		.selectFrom('records')
		.select((eb) => eb.fn.countAll<string>().as('n'))
		.where('table_id', '=', tableId)
		.where('archived_at', 'is', null)
		.executeTakeFirst();
	return Number(n?.n ?? 0);
}

/** A vendor record's values onto stored values (by field id): links as `{id}`, absent keys kept. */
export function overlayVendor(table: TableDef, r: VendorRecord, stored: Record<string, unknown>): void {
	for (const f of sourcedFields(table.fields)) {
		const native = f.source?.nativeName;
		if (!native || !(native in r.values)) continue;
		let v = r.values[native];
		if (v && typeof v === 'object' && !Array.isArray(v) && 'id' in v) {
			const id = String((v as { id: unknown }).id);
			v = f.type === 'reference' ? { id } : id;
		}
		stored[f.id] = v === undefined ? null : v;
	}
}

/** Write one page into the mirror, record by record. */
export async function reconcileMirror(
	tx: Tx,
	p: Principal,
	table: TableDef,
	items: VendorRecord[],
	timeZone: string,
	counts: MirrorCounts,
	failures: { externalId?: string; error: string }[],
	now: Date,
	/** Collects the ids of the changes made, for after-hooks (§9.3). */
	changes: string[] = [],
): Promise<void> {
	if (!items.length) return;
	counts.received += items.length;
	const formulas = storedFormulas(table);
	const created = table.fields.find((f) => f.role === 'createdAt' && f.source);
	const updated = table.fields.find((f) => f.role === 'updatedAt' && f.source);
	const existing = new Map(
		(
			await tx
				.selectFrom('records')
				.select(['id', 'table_id', 'values', 'archived_at'])
				.where(
					'id',
					'in',
					items.map((r) => r.id),
				)
				.execute()
		).map((r) => [r.id, r]),
	);
	const who = `sync:${table.connection?.connection}`;
	for (const r of items) {
		const prev = existing.get(r.id);
		if (prev && prev.table_id !== table.id) {
			counts.failed++;
			failures.push({ externalId: r.id, error: 'A record with this id is already in another table.' });
			continue;
		}
		try {
			const stored = { ...((prev?.values as Record<string, unknown> | undefined) ?? {}) };
			overlayVendor(table, r, stored);
			applyFormulas(table, formulas, stored, now, timeZone);
			const at = (f: typeof created) => {
				const v = f ? stored[f.id] : undefined;
				const t = typeof v === 'string' ? new Date(v) : undefined;
				return t && !Number.isNaN(t.getTime()) ? t : now;
			};
			if (!prev) {
				await tx
					.insertInto('records')
					.values({
						workspace_id: p.workspaceId,
						environment: p.environment,
						id: r.id,
						table_id: table.id,
						external_id: r.id,
						values: JSON.stringify(stored) as never,
						created_at: at(created),
						updated_at: at(updated ?? created),
						created_by: who,
						updated_by: who,
					})
					.execute();
				changes.push(await syncHistory(tx, p, table, r.id, 'create', null, stored));
				counts.created++;
				continue;
			}
			const before = prev.values as Record<string, unknown>;
			const changed =
				prev.archived_at !== null ||
				Object.keys(stored).some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(stored[k] ?? null));
			if (!changed) {
				counts.unchanged++;
				continue;
			}
			await tx
				.updateTable('records')
				.set((eb) => ({
					values: JSON.stringify(stored) as never,
					version: eb('version', '+', 1),
					updated_at: updated ? at(updated) : now,
					updated_by: who,
					archived_at: null,
				}))
				.where('table_id', '=', table.id)
				.where('id', '=', r.id)
				.execute();
			changes.push(await syncHistory(tx, p, table, r.id, prev.archived_at ? 'restore' : 'update', before, stored));
			counts.updated++;
		} catch (e) {
			counts.failed++;
			failures.push({ externalId: r.id, error: (e as Error).message });
		}
	}
}

/** Records deleted at the vendor: archived, deleted or kept, as the table says. */
export async function removeFromMirror(
	tx: Tx,
	p: Principal,
	table: TableDef,
	ids: string[],
	now: Date,
	changes: string[] = [],
): Promise<number> {
	if (!ids.length) return 0;
	const strategy = table.sync?.deletionStrategy ?? 'archive';
	if (strategy === 'none') return 0;
	const gone =
		strategy === 'delete'
			? await tx
					.deleteFrom('records')
					.where('table_id', '=', table.id)
					.where('id', 'in', ids)
					.returning(['id', 'values'])
					.execute()
			: await tx
					.updateTable('records')
					.set({ archived_at: now })
					.where('table_id', '=', table.id)
					.where('id', 'in', ids)
					.where('archived_at', 'is', null)
					.returning(['id', 'values'])
					.execute();
	for (const r of gone)
		changes.push(await syncHistory(tx, p, table, r.id, 'delete', r.values as Record<string, unknown>, null));
	return gone.length;
}
