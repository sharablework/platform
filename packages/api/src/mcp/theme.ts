/**
 * App theme tokens and formatted display values for MCP App widgets (§7.10, §10.3).
 *
 * Uses the exact same Golden Hour OKLCH palette, WCAG contrast enforcement, series colours, chip colours and
 * `formatValue` rules as `@sharablework/ui` and `@sharablework/runtime`, without pulling React into `@sharablework/api`.
 */
import type { AppRuntime } from '@sharablework/core';
import {
	ACCENT_ALIASES,
	ACCENT_NAMES,
	type AccentName,
	accentOf,
	type DisplaySegment,
	displayText,
	type FieldType,
	formatValue,
	type Neutral,
	type ResolvedField,
	type ResolvedTheme,
	resolveTheme,
	type Tone,
} from '@sharablework/metadata';

interface Oklch {
	l: number;
	c: number;
	h: number;
}
type Rgb = [number, number, number];
type Step = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;
type Scheme = 'light' | 'dark';

const STEPS: readonly Step[] = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const LIGHTNESS = [0.975, 0.94, 0.885, 0.81, 0.715, 0.625, 0.545, 0.47, 0.4, 0.335, 0.27];
const CHROMA = [0.1, 0.22, 0.4, 0.62, 0.86, 1, 0.95, 0.85, 0.7, 0.56, 0.42];

function hexToRgb(hex: string): Rgb {
	const n = Number.parseInt(hex.replace('#', ''), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex([r, g, b]: Rgb): string {
	const to = (v: number) =>
		Math.round(Math.min(1, Math.max(0, v)) * 255)
			.toString(16)
			.padStart(2, '0');
	return `#${to(r)}${to(g)}${to(b)}`;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function linearToOklab([r, g, b]: Rgb): Rgb {
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

function oklabToLinear([L, a, b]: Rgb): Rgb {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
}

function hexToOklch(hex: string): Oklch {
	const [L, a, b] = linearToOklab(hexToRgb(hex).map(toLinear) as Rgb);
	const h = (Math.atan2(b, a) * 180) / Math.PI;
	return { l: L, c: Math.hypot(a, b), h: h < 0 ? h + 360 : h };
}

function oklchToLinear({ l, c, h }: Oklch): Rgb {
	const r = (h * Math.PI) / 180;
	return oklabToLinear([l, c * Math.cos(r), c * Math.sin(r)]);
}

const inGamut = (rgb: Rgb) => rgb.every((v) => v >= -0.0001 && v <= 1.0001);

function oklchToHex(color: Oklch): string {
	let lo = 0;
	let hi = color.c;
	let rgb = oklchToLinear(color);
	if (!inGamut(rgb)) {
		for (let i = 0; i < 24; i++) {
			const mid = (lo + hi) / 2;
			if (inGamut(oklchToLinear({ ...color, c: mid }))) lo = mid;
			else hi = mid;
		}
		rgb = oklchToLinear({ ...color, c: lo });
	}
	return rgbToHex(rgb.map((v) => toGamma(Math.min(1, Math.max(0, v)))) as Rgb);
}

function luminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map(toLinear);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
	return (x + 0.05) / (y + 0.05);
}

function ensureContrast(hex: string, against: string, min: number): string {
	if (contrast(hex, against) >= min) return hex;
	const start = hexToOklch(hex);
	const darker = luminance(against) > 0.18;
	for (let step = 1; step <= 100; step++) {
		const l = start.l + (darker ? -0.01 : 0.01) * step;
		if (l <= 0 || l >= 1) break;
		const next = oklchToHex({ ...start, l });
		if (contrast(next, against) >= min) return next;
	}
	return darker ? '#000000' : '#ffffff';
}

function scaleFrom(base: Oklch): Record<Step, string> {
	const out = {} as Record<Step, string>;
	STEPS.forEach((s, i) => {
		out[s] = oklchToHex({ l: LIGHTNESS[i], c: base.c * CHROMA[i], h: base.h });
	});
	return out;
}

function mix(a: string, b: string, t: number): string {
	const x = hexToOklch(a);
	const y = hexToOklch(b);
	return oklchToHex({ l: x.l + (y.l - x.l) * t, c: x.c + (y.c - x.c) * t, h: x.h });
}

function onColor(bg: string, dark: string): string {
	return contrast('#ffffff', bg) >= contrast(dark, bg) ? '#ffffff' : dark;
}

const BRAND = {
	plum: '#5d2182',
	crimson: '#ff5c8a',
	marigold: '#ffc45e',
	sky: '#2ccdf5',
	mint: '#22d98a',
	orchid: '#c978eb',
	action: { light: { fill: '#a8329b', hover: '#8f2884' }, dark: { fill: '#b844ab', hover: '#a8329b' } },
	surfaces: {
		light: {
			bg: '#fffbf8',
			surface: '#ffffff',
			subtle: '#fbf5fa',
			hover: '#f5ebf7',
			border: '#ecdff0',
			borderStrong: '#dbc9e2',
			fg: '#280f32',
			secondary: '#684f73',
			muted: '#8f7799',
		},
		dark: {
			bg: '#160c1a',
			surface: '#211426',
			subtle: '#27182e',
			hover: '#301d38',
			border: '#3d2747',
			borderStrong: '#533961',
			fg: '#f8f4fa',
			secondary: '#bfaecd',
			muted: '#8f7c9c',
		},
	},
} as const;

const PALETTES: Record<AccentName | Exclude<Neutral, 'slate'>, Oklch> = {
	sharable: hexToOklch(BRAND.action.light.fill),
	indigo: { l: 0.58, c: 0.13, h: 280 },
	blue: { l: 0.6, c: 0.125, h: 250 },
	sky: hexToOklch(BRAND.sky),
	cyan: { l: 0.68, c: 0.105, h: 205 },
	teal: { l: 0.66, c: 0.105, h: 178 },
	green: hexToOklch(BRAND.mint),
	lime: { l: 0.72, c: 0.135, h: 118 },
	amber: hexToOklch(BRAND.marigold),
	orange: { l: 0.68, c: 0.155, h: 50 },
	red: hexToOklch(BRAND.crimson),
	rose: { l: 0.64, c: 0.16, h: 2 },
	pink: { l: 0.65, c: 0.15, h: 345 },
	purple: hexToOklch(BRAND.orchid),
	violet: { l: 0.58, c: 0.145, h: 300 },
	slate: { l: 0.554, c: 0.046, h: 257.4 },
	plum: { l: 0.553, c: 0.055, h: 315 },
	stone: { l: 0.553, c: 0.013, h: 58.1 },
	zinc: { l: 0.552, c: 0.016, h: 285.9 },
};

const CHIP_GREY: Oklch = { l: 0.55, c: 0.038, h: 315 };
const scales = new Map<string, Record<Step, string>>();

function paletteOf(accent: string): Record<Step, string> {
	const hit = scales.get(accent);
	if (hit) return hit;
	let scale: Record<Step, string>;
	if (accent.startsWith('#')) {
		const base = hexToOklch(accent);
		scale = scaleFrom({ ...base, c: base.c < 0.02 ? base.c : Math.max(base.c, 0.06) });
	} else scale = scaleFrom(PALETTES[accent as AccentName] ?? PALETTES.indigo);
	scales.set(accent, scale);
	return scale;
}

export interface ChipStyle {
	bg: string;
	fg: string;
	border: string;
	dot: string;
}

export function chipStyle(name: string, scheme: Scheme): ChipStyle {
	const accent = accentOf(name) ?? 'slate';
	const base: Oklch =
		accent === 'slate'
			? CHIP_GREY
			: accent.startsWith('#')
				? hexToOklch(accent)
				: (PALETTES[accent as AccentName] ?? PALETTES.indigo);
	const c = Math.min(base.c, 0.17);
	const dot = oklchToHex(base);
	if (scheme === 'light') {
		const bg = oklchToHex({ l: 0.955, c: Math.min(c * 0.22, 0.032), h: base.h });
		const fg = ensureContrast(oklchToHex({ l: 0.47, c: c * 0.8, h: base.h }), bg, 4.5);
		return { bg, fg, border: oklchToHex({ l: 0.88, c: c * 0.35, h: base.h }), dot };
	}
	const bg = oklchToHex({ l: 0.28, c: Math.min(c * 0.32, 0.05), h: base.h });
	const fg = ensureContrast(oklchToHex({ l: 0.8, c: c * 0.85, h: base.h }), bg, 4.5);
	return { bg, fg, border: oklchToHex({ l: 0.38, c: c * 0.45, h: base.h }), dot };
}

export function chartSeriesColors(theme: ResolvedTheme, scheme: Scheme, count = 10): string[] {
	if (theme.accent === 'sharable') {
		const own = [BRAND.sky, BRAND.mint, BRAND.marigold, BRAND.crimson, BRAND.orchid];
		const more = (['teal', 'lime', 'orange', 'pink', 'indigo'] as AccentName[]).map(
			(p) => paletteOf(p)[scheme === 'light' ? 500 : 400],
		);
		return [...own, ...more].slice(0, Math.max(1, count));
	}
	const step: Step = scheme === 'light' ? 500 : 400;
	const first = theme.accent.startsWith('#') ? theme.accent : paletteOf(theme.accent)[step];
	const firstHue = hexToOklch(first).h;
	const others = (['teal', 'amber', 'rose', 'sky', 'violet', 'lime', 'orange', 'pink', 'cyan'] as AccentName[])
		.filter((p) => Math.abs(((PALETTES[p].h - firstHue + 540) % 360) - 180) > 25)
		.map((p) => paletteOf(p)[step]);
	return [first, ...others].slice(0, Math.max(1, count));
}

function appBadge(key: string, appName: string): { letter: string; bg: string; fg: string } {
	const swatches = [BRAND.crimson, BRAND.marigold, BRAND.sky, BRAND.mint];
	let h = 0;
	for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	const bg = swatches[h % swatches.length];
	const plum = BRAND.surfaces.light.fg;
	const letter = (appName.trim()[0] ?? 'S').toUpperCase();
	if (contrast('#ffffff', bg) >= 4.5) return { letter, bg, fg: '#ffffff' };
	if (contrast(plum, bg) >= 4.5) return { letter, bg, fg: plum };
	return { letter, bg: ensureContrast(bg, '#ffffff', 4.5), fg: '#ffffff' };
}

const RADIUS = { none: '0px', small: '6px', medium: '10px', large: '16px', full: '18px' } as const;
const CONTROL_RADIUS = { none: '0px', small: '6px', medium: '8px', large: '12px', full: '999px' } as const;
const DENSITY = {
	compact: { row: '34px', gap: '10px', pad: '12px' },
	comfortable: { row: '40px', gap: '12px', pad: '14px' },
	spacious: { row: '46px', gap: '16px', pad: '16px' },
} as const;
const TITLES: Record<ResolvedTheme['personality'], { weight: string; tracking: string; scale: string }> = {
	calm: { weight: '500', tracking: '-0.01em', scale: '1.05' },
	professional: { weight: '600', tracking: '-0.015em', scale: '0.96' },
	playful: { weight: '800', tracking: '-0.01em', scale: '1.1' },
	bold: { weight: '800', tracking: '-0.03em', scale: '1.22' },
};

const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SERIF = 'ui-serif, Georgia, Cambria, serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const ROUNDED = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, sans-serif';

function fontStack(font: ResolvedTheme['font']): string {
	if (font === 'serif' || font === 'playfair' || font === 'lora' || font === 'merriweather') return SERIF;
	if (font === 'mono') return MONO;
	if (font === 'rounded') return ROUNDED;
	return SANS;
}

function schemeVars(theme: ResolvedTheme, scheme: Scheme): Record<string, string> {
	const n = paletteOf(theme.neutral);
	const a = paletteOf(theme.accent);
	const danger = paletteOf(BRAND.crimson);
	const success = paletteOf(BRAND.mint);
	const warning = paletteOf(BRAND.marigold);
	const light = scheme === 'light';
	const plum = theme.neutral === 'plum' ? BRAND.surfaces[scheme] : undefined;
	const sharable = theme.accent === 'sharable';

	const bg = plum?.bg ?? (light ? mix(n[50], n[100], 0.35) : mix(n[950], '#000000', 0.32));
	const surface = plum?.surface ?? (light ? '#ffffff' : mix(n[900], n[950], 0.55));
	const subtle = plum?.subtle ?? (light ? n[100] : mix(n[900], n[950], 0.15));
	const fg = plum?.fg ?? (light ? n[950] : n[50]);
	const mutedFg = ensureContrast(ensureContrast(plum?.secondary ?? (light ? n[600] : n[400]), subtle, 4.5), bg, 4.5);
	const faintFg = plum ? ensureContrast(ensureContrast(plum.muted, subtle, 4.5), bg, 4.5) : mutedFg;

	const brand = theme.accent.startsWith('#') ? theme.accent : undefined;
	let primary = brand ?? (sharable ? BRAND.action[scheme].fill : light ? a[600] : a[400]);
	const primaryFg = onColor(primary, n[950]);
	primary = ensureContrast(primary, primaryFg, 4.5);
	const primaryHover = sharable
		? BRAND.action[scheme].hover
		: hexToOklch(primary).l > 0.5 && !light
			? a[300]
			: mix(primary, '#000000', 0.12);
	const accentText = ensureContrast(light ? (brand ?? (sharable ? BRAND.action.light.fill : a[600])) : a[300], bg, 4.5);
	const soft = light ? a[50] : mix(a[900], bg, 0.45);
	const softFg = ensureContrast(light ? a[700] : a[200], soft, 4.5);

	const baseBorder = plum?.border ?? (light ? n[200] : mix(n[800], n[900], 0.3));
	const borderStrong = plum?.borderStrong ?? (light ? n[300] : n[700]);
	const border =
		theme.surface === 'flat'
			? mix(baseBorder, bg, light ? 0.35 : 0.25)
			: theme.personality === 'bold' && theme.surface === 'bordered'
				? mix(baseBorder, borderStrong, 0.55)
				: baseBorder;
	const tint = plum ? '40 15 50' : '15 23 42';
	const glow = plum ? '107 38 153' : '15 23 42';
	const shadow =
		theme.surface === 'flat'
			? 'none'
			: theme.surface === 'elevated'
				? light
					? `0 6px 20px -6px rgb(${glow} / 0.18), 0 1px 3px rgb(${tint} / 0.06)`
					: '0 6px 18px -4px rgb(0 0 0 / 0.65), 0 1px 3px rgb(0 0 0 / 0.5)'
				: light
					? `0 1px 2px rgb(${tint} / 0.05), 0 1px 3px rgb(${glow} / 0.08)`
					: '0 1px 2px rgb(0 0 0 / 0.5)';

	const density = DENSITY[theme.density];
	const title = TITLES[theme.personality];

	return {
		'--w-bg': bg,
		'--w-surface': surface,
		'--w-subtle': subtle,
		'--w-hover': plum?.hover ?? (light ? mix(n[100], n[200], 0.4) : mix(n[800], n[900], 0.45)),
		'--w-fg': fg,
		'--w-muted': mutedFg,
		'--w-faint': faintFg,
		'--w-border': border,
		'--w-border-strong': borderStrong,
		'--w-primary': primary,
		'--w-primary-hover': primaryHover,
		'--w-primary-fg': primaryFg,
		'--w-accent-text': accentText,
		'--w-soft': soft,
		'--w-soft-fg': softFg,
		'--w-success': light ? success[600] : success[400],
		'--w-success-bg': light ? success[50] : mix(success[900], bg, 0.45),
		'--w-warning': light ? warning[600] : warning[400],
		'--w-warning-bg': light ? warning[50] : mix(warning[900], bg, 0.45),
		'--w-danger': light ? danger[600] : danger[400],
		'--w-danger-bg': light ? danger[50] : mix(danger[900], bg, 0.45),
		'--w-danger-text': ensureContrast(light ? danger[700] : danger[300], bg, 4.5),
		'--w-shadow': shadow,
		'--w-shadow-lg': light
			? `0 12px 28px -8px rgb(${glow} / 0.22), 0 3px 8px -4px rgb(${tint} / 0.08)`
			: '0 10px 28px -8px rgb(0 0 0 / 0.72)',
		'--w-radius': RADIUS[theme.radius],
		'--w-radius-control': CONTROL_RADIUS[theme.radius],
		'--w-font': fontStack(theme.font),
		'--w-title-weight': title.weight,
		'--w-title-tracking': title.tracking,
		'--w-title-scale': title.scale,
		'--w-pad': density.pad,
		'--w-gap': density.gap,
		'--w-row': density.row,
	};
}

export interface WidgetThemePayload {
	appName: string;
	appSlug: string;
	badge: { letter: string; bg: string; fg: string };
	light: Record<string, string>;
	dark: Record<string, string>;
	series: { light: string[]; dark: string[] };
	chips: { light: Record<string, ChipStyle>; dark: Record<string, ChipStyle> };
}

const ALL_CHIP_NAMES = [...ACCENT_NAMES, ...Object.keys(ACCENT_ALIASES)];
const CACHED_CHIPS: { light: Record<string, ChipStyle>; dark: Record<string, ChipStyle> } = {
	light: Object.fromEntries(ALL_CHIP_NAMES.map((name) => [name, chipStyle(name, 'light')])),
	dark: Object.fromEntries(ALL_CHIP_NAMES.map((name) => [name, chipStyle(name, 'dark')])),
};

/** Compute the compact theme payload sent to MCP widgets in `_meta`. */
export function widgetTheme(runtime: AppRuntime): WidgetThemePayload {
	const resolved = resolveTheme(runtime.app.theme, runtime.brand);
	return {
		appName: runtime.app.name,
		appSlug: runtime.app.slug,
		badge: appBadge(runtime.app.slug || runtime.app.name, runtime.app.name),
		light: schemeVars(resolved, 'light'),
		dark: schemeVars(resolved, 'dark'),
		series: {
			light: chartSeriesColors(resolved, 'light', 10),
			dark: chartSeriesColors(resolved, 'dark', 10),
		},
		chips: CACHED_CHIPS,
	};
}

// -------------------------------------------------------------------------------------------------
// Field & measure formatting (mirrors `@sharablework/runtime` `FieldValue.tsx` & `query-text.ts`)
// -------------------------------------------------------------------------------------------------

const TONE_COLOR: Record<Tone, string> = {
	neutral: 'slate',
	positive: 'green',
	warning: 'amber',
	negative: 'red',
	info: 'sky',
};

export const OPTION_PALETTE = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet', 'lime', 'orange', 'pink', 'cyan'];

export function optionColorFor(field: ResolvedField, label: string, color?: string): string {
	if (color) return color;
	const i = field.options?.findIndex((o) => o.label === label || o.value === label) ?? -1;
	return i >= 0 ? (field.options?.[i]?.color ?? OPTION_PALETTE[i % OPTION_PALETTE.length]) : 'slate';
}

function segmentColor(field: ResolvedField, seg: DisplaySegment): string {
	if (seg.color) return seg.color;
	if (seg.tone) return TONE_COLOR[seg.tone];
	return optionColorFor(field, seg.text);
}

export const NUMERIC_FIELD_TYPES: ReadonlySet<FieldType> = new Set(['number', 'currency', 'percent']);

export interface WidgetSegment {
	text: string;
	presentation: DisplaySegment['presentation'];
	color?: string;
	href?: string;
	value?: number;
}

export interface WidgetCell {
	text: string;
	segments?: WidgetSegment[];
	numeric?: boolean;
	empty?: boolean;
}

/** Format a record field value into a compact widget cell (chips, badges, links, avatars, currency, dates, etc.). */
export function formatWidgetCell(
	field: ResolvedField,
	value: unknown,
	opts: { timeZone?: string; memberName?: (id: string) => string | undefined } = {},
): WidgetCell {
	const d = formatValue(field, value, {
		locale: 'en-US',
		timeZone: opts.timeZone ?? 'UTC',
		memberName: opts.memberName,
	});
	const numeric = NUMERIC_FIELD_TYPES.has(field.type);
	if (d.isEmpty) return { text: '—', empty: true, ...(numeric ? { numeric: true } : {}) };
	const segments: WidgetSegment[] = d.segments.map((s) => ({
		text: s.text,
		presentation: s.presentation,
		...(s.presentation === 'badge' || s.presentation === 'chip' ? { color: segmentColor(field, s) } : {}),
		...(s.href ? { href: s.href } : {}),
		...(s.value !== undefined ? { value: s.value } : {}),
	}));
	const plain = segments.every((s) => s.presentation === 'text' && s.value === undefined);
	return {
		text: displayText(d),
		...(!plain ? { segments } : {}),
		...(numeric ? { numeric: true } : {}),
	};
}

/** Compact number formatting for axes and KPI tiles (1.2K, 3.4M). */
export function formatCompactNumber(n: number): string {
	return new Intl.NumberFormat('en-US', {
		notation: Math.abs(n) >= 10_000 ? 'compact' : 'standard',
		maximumFractionDigits: 1,
	}).format(n);
}

/** Format a numeric KPI or chart measure, matching `PageView.tsx` Metric and `query-text.ts`. */
export function formatMetricValue(
	n: number,
	field?: ResolvedField,
	format?: 'number' | 'currency' | 'percent',
	opts: { compact?: boolean } = {},
): string {
	const useCompact = opts.compact ?? false;
	if (format === 'percent' || (!format && field?.type === 'percent')) {
		return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(n)}%`;
	}
	if (format === 'currency' || (!format && field?.type === 'currency')) {
		const compactCurrency = useCompact && Math.abs(n) >= 100_000;
		return new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: field?.constraints.currencyCode ?? 'USD',
			notation: compactCurrency ? 'compact' : 'standard',
			maximumFractionDigits: compactCurrency ? 1 : Number.isInteger(n) ? 0 : (field?.constraints.scale ?? 2),
		}).format(n);
	}
	if (useCompact) return formatCompactNumber(n);
	return new Intl.NumberFormat('en-US', {
		maximumFractionDigits: field?.constraints.scale ?? (Number.isInteger(n) ? 0 : 2),
	}).format(n);
}

/**
 * Resolve a query column's field definition on `runtime`, including cross-table joined columns such as
 * `company.industry` (follows the reference field on `recordTypeName` to its target table's record type).
 */
export function resolveQueryField(
	runtime: AppRuntime,
	recordTypeName: string,
	colField: string | undefined,
): ResolvedField | undefined {
	if (!colField) return undefined;
	const baseRt = runtime.recordTypes[recordTypeName];
	if (!baseRt) return undefined;
	const dot = colField.indexOf('.');
	if (dot <= 0) return baseRt.fields.find((f) => f.name === colField);
	const alias = colField.slice(0, dot);
	const targetField = colField.slice(dot + 1);
	// Match by reference field name (most joins use `via: 'company'` without `as`), or fallback to target table name.
	const via = baseRt.fields.find((f) => f.name === alias && f.type === 'reference');
	const targetTable = via?.reference?.targets[0] ?? alias;
	const targetRt =
		runtime.recordTypes[targetTable] ?? Object.values(runtime.recordTypes).find((r) => r.table.name === targetTable);
	return targetRt?.fields.find((f) => f.name === targetField);
}
