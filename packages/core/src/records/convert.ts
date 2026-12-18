/**
 * Changing a field's type (§8.12): the field is stored as a new field next to the old one, so stored values always
 * belong to one definition. Its `migration` says which field it replaced, and how values convert: `forward` (old →
 * new) and `backward` (new → old), as CEL over `value`. Without `forward`, values convert the obvious way: "12" to
 * 12, 12 to "12", "2027-01-15" to a date, a list of choices to text, and so on.
 *
 * Here: filling the new field from the old one when the type changes, in every environment, and keeping both in step
 * on each write (`finish` in the records service).
 */
import type { Tx } from '@sharablework/database';
import { evaluateIn } from '@sharablework/expressions';
import { celVars, coerceCell, type FieldDef, fromCelValue, type TableDef, toCelValue } from '@sharablework/metadata';

/** One value of `from` as a value of `to`; undefined when it doesn't convert. */
export function convertValue(v: unknown, from: FieldDef, to: FieldDef): unknown {
	if (v === null || v === undefined || v === '') return null;
	const text = (): string =>
		Array.isArray(v)
			? v
					.map((x) => (x && typeof x === 'object' && 'id' in x ? String((x as { id: unknown }).id) : String(x)))
					.join(', ')
			: typeof v === 'boolean'
				? v
					? 'Yes'
					: 'No'
				: v && typeof v === 'object' && 'value' in v
					? String((v as { value: unknown }).value)
					: v && typeof v === 'object' && 'id' in v
						? String((v as { id: unknown }).id)
						: String(v);
	switch (to.type) {
		case 'text':
		case 'longText':
		case 'email':
		case 'phone':
		case 'url':
		case 'select':
		case 'time':
			return text();
		case 'richText':
			return { format: 'markdown', value: text() };
		case 'number':
		case 'currency':
		case 'percent':
			if (typeof v === 'number') return v;
			if (typeof v === 'boolean') return v ? 1 : 0;
			return coerceCell(text(), to.type);
		case 'boolean':
			return typeof v === 'boolean' ? v : coerceCell(text(), 'boolean');
		case 'date':
			if (from.type === 'datetime' && typeof v === 'string') return v.slice(0, 10);
			return coerceCell(text(), 'date');
		case 'datetime':
			if (from.type === 'date' && typeof v === 'string') return `${v}T00:00:00.000Z`;
			return coerceCell(text(), 'datetime');
		case 'multiSelect':
			return Array.isArray(v) ? v.map(String) : coerceCell(text(), 'multiSelect');
		case 'json':
			return v;
		default:
			// Links and files don't convert from other kinds of values.
			return from.type === to.type ? v : undefined;
	}
}

/** `forward` or `backward` for one record, or the obvious conversion when there is none. */
export function migrateValue(
	expr: string | undefined,
	v: unknown,
	from: FieldDef,
	to: FieldDef,
	record: Record<string, unknown>,
	fields: FieldDef[],
	timeZone: string,
	now: Date,
): unknown {
	if (!expr) return convertValue(v, from, to);
	const vars = { ...celVars(fields, record, timeZone), value: toCelValue(from, v ?? null, timeZone) };
	const out = evaluateIn('formula', expr, vars, { now, timeZone });
	return out === null || out === undefined ? null : fromCelValue(to, out, timeZone);
}

export interface Conversion {
	field: string;
	label: string;
	converted: number;
	/** Values that didn't convert: the new field is left empty for those records. */
	failed: number;
	examples: string[];
}

/**
 * Fill each new field of `table` that replaced one of `previous` (`migration.from`) from the old values, in every
 * environment. Records that already have a value in the new field keep it.
 */
export async function convertReplacedFields(
	tx: Tx,
	workspaceId: string,
	previous: TableDef,
	table: TableDef,
	timeZone: string,
): Promise<Conversion[]> {
	const before = new Map(previous.fields.map((f) => [f.id, f]));
	const replaced = table.fields.filter((f) => f.migration && before.has(f.migration.from) && !before.has(f.id));
	if (!replaced.length) return [];
	const now = new Date();
	const rows = await tx
		.selectFrom('records')
		.select(['environment', 'id', 'values'])
		.where('workspace_id', '=', workspaceId)
		.where('table_id', '=', table.id)
		.execute();
	const out: Conversion[] = replaced.map((f) => ({
		field: f.name,
		label: f.label,
		converted: 0,
		failed: 0,
		examples: [],
	}));
	for (const r of rows) {
		const values = { ...(r.values as Record<string, unknown>) };
		const byName: Record<string, unknown> = {};
		for (const f of previous.fields) byName[f.name] = values[f.id] ?? null;
		let changed = false;
		for (const [i, f] of replaced.entries()) {
			const old = before.get(f.migration?.from as string) as FieldDef;
			const v = values[old.id];
			if (v === null || v === undefined || (values[f.id] !== undefined && values[f.id] !== null)) continue;
			const next = migrateValue(f.migration?.forward, v, old, f, byName, previous.fields, timeZone, now);
			if (next === undefined || next === null) {
				out[i].failed++;
				if (out[i].examples.length < 5) out[i].examples.push(typeof v === 'string' ? v : JSON.stringify(v));
				continue;
			}
			values[f.id] = next;
			out[i].converted++;
			changed = true;
		}
		if (changed)
			await tx
				.updateTable('records')
				.set({ values: JSON.stringify(values) as never })
				.where('workspace_id', '=', workspaceId)
				.where('environment', '=', r.environment)
				.where('id', '=', r.id)
				.execute();
	}
	return out;
}
