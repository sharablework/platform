/** The CEL semantic contract (§5.5): field types → CEL types, and record values → CEL variables. */
import { type CelSchema, type CelType, zonedMidnight } from '@sharablework/expressions';
import type { FieldDef, FieldType } from './fields.ts';

export function celTypeFor(field: Pick<FieldDef, 'type' | 'reference'>): CelType {
	const t: FieldType = field.type;
	switch (t) {
		case 'text':
		case 'longText':
		case 'email':
		case 'phone':
		case 'url':
		case 'select':
		case 'time':
		case 'richText':
			return 'string';
		case 'number':
		case 'currency':
		case 'percent':
			return 'double';
		case 'date':
		case 'datetime':
			return 'timestamp';
		case 'boolean':
			return 'bool';
		case 'multiSelect':
			return 'list<string>';
		case 'reference':
			return field.reference?.cardinality === 'many' ? 'list<map>' : 'map';
		case 'json':
			return 'dyn';
		case 'file':
			return 'map';
	}
}

/** CEL variables for expressions over one record: every field by name. */
export function celSchemaFor(fields: FieldDef[]): CelSchema {
	const schema: CelSchema = {};
	for (const f of fields) schema[f.name] = celTypeFor(f);
	return schema;
}

/** Convert a stored value to its CEL value. */
export function toCelValue(field: Pick<FieldDef, 'type'>, value: unknown, timeZone = 'UTC'): unknown {
	if (value === null || value === undefined) return null;
	switch (field.type) {
		case 'date':
			return typeof value === 'string' ? zonedMidnight(value, timeZone) : null;
		case 'datetime':
			return typeof value === 'string' ? new Date(value) : null;
		case 'richText':
			return typeof value === 'object' && value && 'value' in value
				? (value as { value: string }).value
				: String(value);
		default:
			return value;
	}
}

/** Convert a CEL result to the stored value of `field`'s type, or null when it does not fit. */
export function fromCelValue(field: Pick<FieldDef, 'type'>, value: unknown, timeZone = 'UTC'): unknown {
	if (value === null || value === undefined) return null;
	switch (field.type) {
		case 'number':
		case 'currency':
		case 'percent':
			return typeof value === 'number' && Number.isFinite(value) ? value : null;
		case 'boolean':
			return typeof value === 'boolean' ? value : null;
		case 'date':
			if (value instanceof Date) return dateInZone(value, timeZone);
			return typeof value === 'string' ? value.slice(0, 10) : null;
		case 'datetime':
			return value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;
		case 'richText':
			return { format: 'markdown', value: String(value) };
		case 'multiSelect':
			return Array.isArray(value) ? value.map(String) : null;
		case 'text':
		case 'longText':
		case 'email':
		case 'phone':
		case 'url':
		case 'select':
		case 'time':
			return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
		default:
			return value;
	}
}

export function dateInZone(d: Date, timeZone = 'UTC'): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Build CEL variables from values keyed by field name. */
export function celVars(
	fields: FieldDef[],
	byName: Record<string, unknown>,
	timeZone = 'UTC',
): Record<string, unknown> {
	const vars: Record<string, unknown> = {};
	for (const f of fields) vars[f.name] = toCelValue(f, byName[f.name], timeZone);
	return vars;
}
