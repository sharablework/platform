/** Stored calculations, worked out again for existing records when a table's calculations change (design mode). */
import type { Tx } from '@sharablework/database';
import { check, evaluateIn } from '@sharablework/expressions';
import { celSchemaFor, celVars, type FieldDef, fromCelValue, type TableDef } from '@sharablework/metadata';

/** The table's stored (non-volatile) calculations, in field order. */
export function storedFormulas(table: TableDef): FieldDef[] {
	const schema = celSchemaFor(table.fields);
	return table.fields.filter((f) => f.formula && !check(f.formula, schema).volatile);
}

/** Work out stored calculations for one record's values (by field id), in place. */
export function applyFormulas(
	table: TableDef,
	formulas: FieldDef[],
	values: Record<string, unknown>,
	now: Date,
	timeZone: string,
): void {
	if (!formulas.length) return;
	const byName: Record<string, unknown> = {};
	for (const f of table.fields) byName[f.name] = values[f.id] ?? null;
	for (const f of formulas) {
		const v = fromCelValue(
			f,
			evaluateIn('formula', f.formula as string, celVars(table.fields, byName, timeZone), { now, timeZone }),
			timeZone,
		);
		byName[f.name] = v;
		values[f.id] = v;
	}
}

/**
 * Work out the table's stored calculations again for its existing records (in the request's environment), so a new
 * or changed calculated field shows values at once instead of only after each record is next saved. Volatile ones
 * (today(), now()) are computed when read, so they are skipped.
 */
export async function recalculate(tx: Tx, table: TableDef, timeZone: string): Promise<void> {
	const schema = celSchemaFor(table.fields);
	const formulas = table.fields.filter((f) => f.formula && !check(f.formula, schema).volatile);
	if (!formulas.length) return;
	const rows = await tx
		.selectFrom('records')
		.select(['id', 'values'])
		.where('table_id', '=', table.id)
		.where('archived_at', 'is', null)
		.execute();
	const now = new Date();
	for (const row of rows) {
		const stored = row.values as Record<string, unknown>;
		const byName: Record<string, unknown> = {};
		for (const f of table.fields) byName[f.name] = stored[f.id] ?? null;
		const next = { ...stored };
		let changed = false;
		// In field order, so a calculation may use an earlier one.
		for (const f of formulas) {
			const value = fromCelValue(
				f,
				evaluateIn('formula', f.formula as string, celVars(table.fields, byName, timeZone), { now, timeZone }),
				timeZone,
			);
			byName[f.name] = value;
			if (JSON.stringify(stored[f.id] ?? null) !== JSON.stringify(value)) {
				next[f.id] = value;
				changed = true;
			}
		}
		if (changed)
			await tx
				.updateTable('records')
				.set({ values: JSON.stringify(next) as never })
				.where('table_id', '=', table.id)
				.where('id', '=', row.id)
				.execute();
	}
}
