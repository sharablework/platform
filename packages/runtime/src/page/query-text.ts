/** Query results in words: choices by label, links by title, date buckets by month or year; compact numbers. */
import { displayText, formatValue, type ResolvedField, type ResolvedRecordType } from '@sharablework/metadata';
import type { QueryResult } from '@sharablework/renderer';

export function fieldOf(
	result: QueryResult,
	rt: ResolvedRecordType | undefined,
	column: string,
): ResolvedField | undefined {
	const col = result.columns.find((c) => c.name === column);
	if (!col?.field || col.fn === 'count' || col.fn === 'countDistinct' || col.bucket) return undefined;
	return rt?.fields.find((f) => f.name === col.field);
}

/** A cell as words: choices by label, links by title, date buckets by month or year. */
export function textOf(
	result: QueryResult,
	rt: ResolvedRecordType | undefined,
	column: string,
	value: unknown,
): string {
	if (value === null || value === undefined || value === '') return '(none)';
	const label = result.labels[column]?.[String(value)];
	if (label) return label;
	const col = result.columns.find((c) => c.name === column);
	if (col?.bucket && typeof value === 'string') {
		const d = new Date(`${value}T00:00:00Z`);
		if (col.bucket === 'year') return String(d.getUTCFullYear());
		if (col.bucket === 'month' || col.bucket === 'quarter')
			return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
		return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
	}
	const f = fieldOf(result, rt, column);
	if (f && col?.kind === 'group' && f.type === 'reference') return String(value);
	if (f) return displayText(formatValue(f, value));
	return typeof value === 'number' ? value.toLocaleString() : String(value);
}

/** Compact numbers for tiles and axes: 1.2k, 3.4M. */
export function compact(n: number): string {
	return new Intl.NumberFormat(undefined, {
		notation: Math.abs(n) >= 10_000 ? 'compact' : 'standard',
		maximumFractionDigits: 1,
	}).format(n);
}
