/**
 * Sandbox data (§8.5): masked samples of production records, and clearing an environment's records. Part of the data
 * plane, so the record tables stay inside `core/records` (§11.3).
 *
 * A sample keeps its record id, so links between samples still work, and every value that isn't sensitive. Sensitive
 * values (personal, health, payment, credential or financial labels, or a confidential or restricted level) are
 * replaced with stand-ins of the same kind that still pass the field's checks: an email stays an email, an amount
 * stays near its size. Stand-ins are worked out from the record and field, so filling again gives the same ones.
 */
import { createHash } from 'node:crypto';
import type { Tx } from '@sharablework/database';
import type { FieldDef, TableDef } from '@sharablework/metadata';
import { applyFormulas, storedFormulas } from './recalculate.ts';

const SENSITIVE_LABELS = new Set(['pii', 'phi', 'pci', 'credential', 'financial']);

/** Whether a field's values are masked in samples. */
export function isSensitive(f: FieldDef): boolean {
	const c = f.classification;
	if (!c) return false;
	return c.level === 'confidential' || c.level === 'restricted' || c.labels.some((l) => SENSITIVE_LABELS.has(l));
}

function seed(recordId: string, fieldId: string): string {
	return createHash('sha256').update(`${recordId}:${fieldId}`).digest('hex');
}

/** A stand-in for one sensitive value: same kind, made up, the same each time for the same record and field. */
export function standIn(f: FieldDef, value: unknown, recordId: string): unknown {
	if (value === null || value === undefined) return value;
	const h = seed(recordId, f.id);
	const n = Number.parseInt(h.slice(0, 8), 16);
	const fit = (s: string) => (f.constraints?.maxLength ? s.slice(0, f.constraints.maxLength) : s);
	switch (f.type) {
		case 'email':
			return `person.${h.slice(0, 8)}@example.com`;
		case 'phone':
			return `+1 555 01${String(n % 100).padStart(2, '0')}`;
		case 'url':
			return `https://example.com/${h.slice(0, 8)}`;
		case 'text':
		case 'longText':
		case 'richText':
			return fit(`${f.label} ${h.slice(0, 4).toUpperCase()}`);
		case 'number':
		case 'currency':
		case 'percent': {
			if (typeof value !== 'number') return null;
			const scale = 10 ** (f.constraints?.scale ?? (f.type === 'currency' ? 2 : 0));
			return Math.round(value * (0.75 + (n % 51) / 100) * scale) / scale;
		}
		case 'date':
		case 'datetime': {
			const t = new Date(String(value));
			if (Number.isNaN(t.getTime())) return null;
			t.setUTCDate(t.getUTCDate() + ((n % 61) - 30));
			return f.type === 'date' ? t.toISOString().slice(0, 10) : t.toISOString();
		}
		case 'select':
		case 'multiSelect':
		case 'boolean':
		case 'reference':
			return value;
		default:
			return null;
	}
}

/**
 * Copy up to `perTable` of the most recently changed records of each table from one environment to another, masked.
 * Samples already there are replaced; other records in the target are left alone. Returns how many were copied and
 * how many values were masked.
 */
export async function copyMaskedSamples(
	tx: Tx,
	a: { workspaceId: string; from: string; to: string; tables: TableDef[]; perTable: number; timeZone: string },
): Promise<{ records: number; masked: number; byTable: Record<string, number> }> {
	let records = 0;
	let masked = 0;
	const byTable: Record<string, number> = {};
	const now = new Date();
	for (const table of a.tables) {
		const rows = await tx
			.selectFrom('records')
			.select(['id', 'external_id', 'values', 'created_at', 'updated_at'])
			.where('workspace_id', '=', a.workspaceId)
			.where('environment', '=', a.from)
			.where('table_id', '=', table.id)
			.where('archived_at', 'is', null)
			.orderBy('updated_at', 'desc')
			.limit(a.perTable)
			.execute();
		const sensitive = table.fields.filter(isSensitive);
		const formulas = storedFormulas(table);
		for (const r of rows) {
			const values = { ...(r.values as Record<string, unknown>) };
			for (const f of sensitive) {
				if (values[f.id] === null || values[f.id] === undefined) continue;
				values[f.id] = standIn(f, values[f.id], r.id);
				masked++;
			}
			applyFormulas(table, formulas, values, now, a.timeZone);
			const json = JSON.stringify(values) as never;
			await tx
				.insertInto('records')
				.values({
					workspace_id: a.workspaceId,
					environment: a.to,
					id: r.id,
					table_id: table.id,
					external_id: r.external_id,
					values: json,
					created_at: r.created_at,
					updated_at: r.updated_at,
					created_by: 'sample',
					updated_by: 'sample',
					sample: true,
				})
				.onConflict((oc) =>
					oc
						.columns(['workspace_id', 'environment', 'id'])
						.doUpdateSet({ values: json, archived_at: null, updated_by: 'sample', sample: true }),
				)
				.execute();
		}
		byTable[table.name] = rows.length;
		records += rows.length;
	}
	return { records, masked, byTable };
}

/** Remove an environment's records and their history (removing a sandbox). */
export async function clearEnvironmentRecords(tx: Tx, workspaceId: string, environment: string): Promise<void> {
	await tx
		.deleteFrom('record_history')
		.where('workspace_id', '=', workspaceId)
		.where('environment', '=', environment)
		.execute();
	await tx
		.deleteFrom('records')
		.where('workspace_id', '=', workspaceId)
		.where('environment', '=', environment)
		.execute();
}
