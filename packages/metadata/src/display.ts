/**
 * The display intermediate form (spec §7.4). `formatValue` is pure: metadata decides the presentation; no
 * heuristics on names or labels. Custom render functions (§9.4) return this same shape.
 */
import type { ResolvedField } from './resolve.ts';

export type Presentation = 'text' | 'badge' | 'chip' | 'link' | 'avatar' | 'progress' | 'masked';
export type Tone = 'neutral' | 'positive' | 'warning' | 'negative' | 'info';

export interface DisplaySegment {
	text: string;
	href?: string;
	tone?: Tone;
	color?: string;
	icon?: string;
	presentation: Presentation;
	/** For `progress`: 0–100. */
	value?: number;
}

export interface DisplayValue {
	isEmpty: boolean;
	segments: DisplaySegment[];
}

export interface FormatOptions {
	locale?: string;
	timeZone?: string;
	/** Builds the link for a reference value (the target's detail view). */
	referenceHref?: (target: string, id: string) => string | undefined;
	/** Display names of members, for `@member` references. */
	memberName?: (id: string) => string | undefined;
	/** True when the value arrived masked from the data plane. */
	masked?: boolean;
}

const EMPTY: DisplayValue = { isEmpty: true, segments: [] };

export function formatValue(field: ResolvedField, value: unknown, opts: FormatOptions = {}): DisplayValue {
	const locale = opts.locale ?? 'en-US';
	if (opts.masked || (field.mask && field.mask !== 'hash' && value === null)) {
		return {
			isEmpty: false,
			segments: [{ text: value === null ? 'Hidden' : String(value), presentation: 'masked', icon: 'lock' }],
		};
	}
	if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0))
		return EMPTY;
	const text = (t: string): DisplayValue => ({ isEmpty: false, segments: [{ text: t, presentation: 'text' }] });
	switch (field.type) {
		case 'text':
		case 'longText':
		case 'time':
			return text(String(value));
		case 'richText':
			return text(
				typeof value === 'object' && value && 'value' in value
					? String((value as { value: unknown }).value)
					: String(value),
			);
		case 'email':
			return {
				isEmpty: false,
				segments: [{ text: String(value), href: `mailto:${value}`, presentation: 'link', icon: 'mail' }],
			};
		case 'phone':
			return {
				isEmpty: false,
				segments: [
					{
						text: String(value),
						href: `tel:${String(value).replace(/[^\d+]/g, '')}`,
						presentation: 'link',
						icon: 'phone',
					},
				],
			};
		case 'url': {
			const raw = String(value).trim();
			const safe = /^https?:\/\//i.test(raw);
			return {
				isEmpty: false,
				segments: [
					{
						text: raw.replace(/^https?:\/\//i, ''),
						...(safe ? { href: raw, presentation: 'link' as const, icon: 'link' } : { presentation: 'text' as const }),
					},
				],
			};
		}
		case 'number':
			return text(
				numberFormat(locale, {
					maximumFractionDigits: field.constraints.scale ?? 2,
					minimumFractionDigits: field.constraints.scale ?? 0,
				}).format(Number(value)),
			);
		case 'currency':
			return text(
				numberFormat(locale, {
					style: 'currency',
					currency: field.constraints.currencyCode ?? 'USD',
					maximumFractionDigits: field.constraints.scale ?? 2,
				}).format(Number(value)),
			);
		case 'percent': {
			const n = Number(value);
			const label = `${numberFormat(locale, { maximumFractionDigits: field.constraints.scale ?? 1 }).format(n)}%`;
			return {
				isEmpty: false,
				segments: [{ text: label, presentation: 'text', value: Math.max(0, Math.min(100, n)) }],
			};
		}
		case 'date': {
			const d = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
			return text(
				Number.isNaN(d.getTime())
					? String(value)
					: dateFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(d),
			);
		}
		case 'datetime': {
			const d = new Date(String(value));
			return text(
				Number.isNaN(d.getTime())
					? String(value)
					: dateFormat(locale, {
							dateStyle: 'medium',
							timeStyle: 'short',
							timeZone: opts.timeZone ?? 'UTC',
						}).format(d),
			);
		}
		case 'boolean':
			return {
				isEmpty: false,
				segments: [
					{
						text: value ? 'Yes' : 'No',
						presentation: 'badge',
						tone: value ? 'positive' : 'neutral',
						icon: value ? 'check' : 'x',
					},
				],
			};
		case 'select':
			return { isEmpty: false, segments: [optionSegment(field, String(value), 'badge')] };
		case 'multiSelect': {
			const items = Array.isArray(value) ? value : [value];
			return { isEmpty: false, segments: items.map((v) => optionSegment(field, String(v), 'chip')) };
		}
		case 'reference': {
			const items = (Array.isArray(value) ? value : [value]) as { id: string; display?: string }[];
			const target = field.reference?.targets[0] ?? '';
			return {
				isEmpty: false,
				segments: items.map((r) => {
					const name = r.display ?? (target === '@member' ? opts.memberName?.(r.id) : undefined) ?? r.id;
					return {
						text: name,
						href: opts.referenceHref?.(target, r.id),
						presentation: target === '@member' ? ('avatar' as const) : ('link' as const),
					};
				}),
			};
		}
		case 'json':
			return { isEmpty: false, segments: [{ text: JSON.stringify(value), presentation: 'text' }] };
		case 'file': {
			const f = value as { name?: string };
			return { isEmpty: false, segments: [{ text: f.name ?? 'File', presentation: 'chip', icon: 'file' }] };
		}
	}
}

function optionSegment(field: ResolvedField, value: string, presentation: 'badge' | 'chip'): DisplaySegment {
	const o = field.options?.find((x) => x.value === value);
	return { text: o?.label ?? value, color: o?.color, presentation };
}

/** Plain text of a display value: for titles, CSV export and screen readers. */
export function displayText(d: DisplayValue): string {
	return d.segments.map((s) => s.text).join(', ');
}

/* Formatters are costly to make and a grid makes thousands: one per locale and options, kept. */
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function numberFormat(locale: string | undefined, options: Intl.NumberFormatOptions): Intl.NumberFormat {
	const key = `${locale}|${JSON.stringify(options)}`;
	let f = numberFormats.get(key);
	if (!f) {
		f = new Intl.NumberFormat(locale, options);
		numberFormats.set(key, f);
	}
	return f;
}

export function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = `${locale}|${JSON.stringify(options)}`;
	let f = dateFormats.get(key);
	if (!f) {
		f = new Intl.DateTimeFormat(locale, options);
		dateFormats.set(key, f);
	}
	return f;
}
