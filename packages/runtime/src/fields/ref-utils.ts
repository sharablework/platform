/** Pure helpers for reference field values (`{id, display}` or string ids). */

/** Labels for a record's enriched link values ({id, display}). */
export function referenceLabels(value: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	for (const v of Array.isArray(value) ? value : [value]) {
		if (v && typeof v === 'object' && 'id' in v)
			out[(v as { id: string }).id] = (v as { display?: string }).display ?? (v as { id: string }).id;
	}
	return out;
}

/** A link value as ids, whatever form it arrived in. */
export function referenceIds(value: unknown): string[] {
	return (Array.isArray(value) ? value : value ? [value] : []).map((v) =>
		v && typeof v === 'object' ? (v as { id: string }).id : String(v),
	);
}
