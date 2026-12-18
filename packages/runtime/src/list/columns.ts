/**
 * Grid columns (§7.9.1, §7.9.5): widths from the field type and a sample of the values, at most seven showing by
 * default, and what each person changes for themselves (widths, order, hidden) remembered in their browser.
 */
import { displayText, type FieldType, formatValue, type ResolvedField } from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';
import { useCallback, useState } from 'react';

const RANGE: Partial<Record<FieldType, [number, number]>> = {
	text: [120, 320],
	longText: [200, 360],
	richText: [200, 360],
	number: [90, 160],
	currency: [110, 180],
	percent: [110, 170],
	date: [110, 150],
	datetime: [150, 200],
	time: [90, 120],
	boolean: [70, 110],
	select: [110, 200],
	multiSelect: [150, 280],
	email: [160, 280],
	phone: [130, 170],
	url: [150, 260],
	reference: [140, 260],
	file: [130, 220],
	json: [140, 260],
};

/** Roughly how wide text of this length is at 14px, plus the cell's padding and the header's icon. */
const textWidth = (chars: number) => chars * 7.4 + 34;

export function defaultWidth(field: ResolvedField, rows: RecordRow[], isTitle: boolean): number {
	const [min, max] = RANGE[field.type] ?? [120, 260];
	const header = textWidth(field.label.length) + 14;
	let longest = 0;
	for (const r of rows.slice(0, 40)) {
		const t = displayText(formatValue(field, r[field.name]));
		const extra = field.type === 'select' || field.type === 'multiSelect' ? 18 : field.type === 'reference' ? 8 : 0;
		longest = Math.max(longest, textWidth(Math.min(t.length, 60)) + extra);
	}
	const w = Math.max(header, longest, min);
	return Math.round(Math.min(isTitle ? Math.max(max, 280) : max, isTitle ? Math.max(w, 220) : w));
}

export const DEFAULT_VISIBLE = 7;

export interface ColumnPrefs {
	order?: string[];
	widths?: Record<string, number>;
	hidden?: string[];
	shown?: string[];
}

function read(key: string): ColumnPrefs {
	try {
		return JSON.parse(localStorage.getItem(key) ?? '{}') as ColumnPrefs;
	} catch {
		return {};
	}
}

export function useColumnPrefs(key: string) {
	const [prefs, setPrefs] = useState<ColumnPrefs>(() => read(key));
	const update = useCallback(
		(fn: (p: ColumnPrefs) => ColumnPrefs) =>
			setPrefs((p) => {
				const next = fn(p);
				try {
					localStorage.setItem(key, JSON.stringify(next));
				} catch {
					/* storage full or blocked: the change lasts this visit */
				}
				return next;
			}),
		[key],
	);
	const reset = useCallback(() => {
		try {
			localStorage.removeItem(key);
		} catch {
			/* ignore */
		}
		setPrefs({});
	}, [key]);
	return { prefs, update, reset };
}

/** The columns in the person's order, with the ones they (or the default of seven) hide left out. */
export function arrange<C extends { name: string }>(columns: C[], prefs: ColumnPrefs): { visible: C[]; hidden: C[] } {
	const order = prefs.order ?? [];
	const sorted = [...columns].sort((a, b) => {
		const ia = order.indexOf(a.name);
		const ib = order.indexOf(b.name);
		if (ia < 0 && ib < 0) return 0;
		if (ia < 0) return 1;
		if (ib < 0) return -1;
		return ia - ib;
	});
	const hidden = new Set(prefs.hidden ?? []);
	const shown = new Set(prefs.shown ?? []);
	const visible: C[] = [];
	const rest: C[] = [];
	sorted.forEach((c, i) => {
		const byDefault = i < DEFAULT_VISIBLE;
		if (i === 0 || (!hidden.has(c.name) && (byDefault || shown.has(c.name)))) visible.push(c);
		else rest.push(c);
	});
	return { visible, hidden: rest };
}
