import { displayText, formatValue, type ResolvedRecordType } from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';

/** A record's title from the data type's display settings (field or simple `{{ field }}` template). */
export function recordTitle(rt: ResolvedRecordType, row: RecordRow | undefined): string {
	if (!row) return '';
	const t = rt.display.title;
	const text = (name: string) => {
		const f = rt.fields.find((x) => x.name === name);
		return f ? displayText(formatValue(f, row[name])) : String(row[name] ?? '');
	};
	if ('field' in t) return text(t.field) || 'Untitled';
	return t.template.replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (_, n: string) => text(n)).trim() || 'Untitled';
}

export function relativeTime(iso: string): string {
	const ms = new Date(iso).getTime();
	if (!Number.isFinite(ms)) return iso || '';
	const diff = (Date.now() - ms) / 1000;
	const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
	if (Math.abs(diff) < 60) return rtf.format(-Math.round(diff), 'second');
	if (Math.abs(diff) < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
	if (Math.abs(diff) < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
	return rtf.format(-Math.round(diff / 86400), 'day');
}
