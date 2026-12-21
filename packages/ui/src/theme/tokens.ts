/**
 * A resolved theme as CSS variables (§7.10). Every colour the kit uses comes from here, checked for contrast, so a
 * maker's brand colour can never make text unreadable (§7.9.7).
 */
import {
	ACCENT_ALIASES,
	ACCENT_NAMES,
	type AccentName,
	accentOf,
	type Neutral,
	type ResolvedTheme,
} from '@sharablework/metadata';
import { contrast, ensureContrast, hexToOklch, type Oklch, oklchToHex, type Step, scaleFrom } from './color.ts';

/**
 * The Sharable brand (§7.10): the logo's swatches, the berry of its buttons, and the light and dark surfaces of its
 * plum neutral, as designed. Every app starts in these colours.
 */
export const BRAND = {
	plum: '#381540',
	crimson: '#e03760',
	marigold: '#f0a536',
	sky: '#34b0d8',
	mint: '#2cb573',
	/** The doc's orchid (#A855F7), made as vivid as the logo's colours and warmed towards plum. */
	orchid: '#a55dbf',
	/**
	 * Buttons and links: berry, the rail's plum turned up, as vivid as the logo's colours (the doc's electric violet,
	 * #7C3AED, was brighter and cooler than everything else). A little lighter on dark backgrounds.
	 */
	action: { light: { fill: '#883183', hover: '#722a6e' }, dark: { fill: '#9b3d95', hover: '#883183' } },
	/** The plum neutral: `secondary` is labels and headers, `muted` is placeholders and timestamps. */
	surfaces: {
		light: {
			rail: '#381540',
			bg: '#faf7f5',
			surface: '#ffffff',
			subtle: '#f7f2f5',
			hover: '#f3edf5',
			border: '#e6dce8',
			borderStrong: '#d6c9d9',
			fg: '#240d2a',
			secondary: '#695470',
			muted: '#98839e',
		},
		dark: {
			rail: '#230e29',
			bg: '#160c1a',
			surface: '#211426',
			subtle: '#26182c',
			hover: '#2d1c34',
			border: '#392542',
			borderStrong: '#4d3757',
			fg: '#f8f4fa',
			secondary: '#b8a8c0',
			muted: '#7d6a87',
		},
	},
} as const;

/**
 * Each palette's hue and chroma (OKLCH, at step 500), all in the logo's band (D50): about as vivid as its colours,
 * with hues leaning warm, so any two sit together. The logo's own colours are their palettes' bases.
 */
export const PALETTES: Record<AccentName | Exclude<Neutral, 'slate'>, Oklch> = {
	sharable: { l: 0.52, c: 0.165, h: 330 },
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
	plum: { l: 0.553, c: 0.05, h: 318 },
	stone: { l: 0.553, c: 0.013, h: 58.1 },
	zinc: { l: 0.552, c: 0.016, h: 285.9 },
};

/** A grey chip (slate, gray, a neutral status) is plum-grey, so it belongs with the plum surfaces. */
const CHIP_GREY: Oklch = { l: 0.55, c: 0.035, h: 318 };

const scales = new Map<string, Record<Step, string>>();

/** A palette by name, or the palette around a brand colour (the brand colour itself at its own step). */
export function paletteOf(accent: string): Record<Step, string> {
	const hit = scales.get(accent);
	if (hit) return hit;
	let scale: Record<Step, string>;
	if (accent.startsWith('#')) {
		const base = hexToOklch(accent);
		// Greys stay grey; colours keep at least a little colour through the palette.
		scale = scaleFrom({ ...base, c: base.c < 0.02 ? base.c : Math.max(base.c, 0.06) });
	} else scale = scaleFrom(PALETTES[accent as AccentName] ?? PALETTES.indigo);
	scales.set(accent, scale);
	return scale;
}

export type Scheme = 'light' | 'dark';

const RADIUS = { none: '0px', small: '6px', medium: '10px', large: '16px', full: '18px' } as const;
/** Buttons, inputs and chips: `full` makes them pills; the rest follow the radius. */
const CONTROL_RADIUS = { none: '0px', small: '6px', medium: '8px', large: '12px', full: '999px' } as const;
/** Grid row height per density, in px (the same as `--ui-row`), for code that lays rows out itself. */
export const ROW_HEIGHT = { compact: 36, comfortable: 44, spacious: 52 } as const;

const DENSITY = {
	compact: { row: '36px', control: '32px', gap: '0.75rem', pad: '1rem' },
	comfortable: { row: '44px', control: '36px', gap: '1rem', pad: '1.25rem' },
	spacious: { row: '52px', control: '40px', gap: '1.25rem', pad: '1.5rem' },
} as const;

const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const SERIF = 'ui-serif, Georgia, serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

/** Google Fonts loaded on demand by `fonts.ts` (the 5 core preset fonts are self-hosted). */
export const GOOGLE_FONTS: Partial<Record<ResolvedTheme['font'], [string, 'sans' | 'serif']>> = {
	'plus-jakarta': ['Plus Jakarta Sans', 'sans'],
	'dm-sans': ['DM Sans', 'sans'],
	manrope: ['Manrope', 'sans'],
	'work-sans': ['Work Sans', 'sans'],
	'ibm-plex-sans': ['IBM Plex Sans', 'sans'],
	'open-sans': ['Open Sans', 'sans'],
	roboto: ['Roboto', 'sans'],
	lato: ['Lato', 'sans'],
	montserrat: ['Montserrat', 'sans'],
	poppins: ['Poppins', 'sans'],
	outfit: ['Outfit', 'sans'],
	'space-grotesk': ['Space Grotesk', 'sans'],
	playfair: ['Playfair Display', 'serif'],
	lora: ['Lora', 'serif'],
	merriweather: ['Merriweather', 'serif'],
};

export const FONT_STACKS: Record<ResolvedTheme['font'], string> = {
	inter: `'Inter Variable', Inter, ${SANS}`,
	geist: `'Geist Variable', Geist, ${SANS}`,
	rounded: `'Nunito Variable', Nunito, ui-rounded, ${SANS}`,
	serif: `'Source Serif 4 Variable', 'Source Serif 4', ${SERIF}`,
	mono: `'JetBrains Mono Variable', 'JetBrains Mono', ${MONO}`,
	...(Object.fromEntries(
		Object.entries(GOOGLE_FONTS).map(([k, [name, kind]]) => [k, `'${name}', ${kind === 'serif' ? SERIF : SANS}`]),
	) as Record<Exclude<ResolvedTheme['font'], 'inter' | 'geist' | 'rounded' | 'serif' | 'mono'>, string>),
};

/** How far motion moves and how springy it is, per the theme's motion level (§7.9.3). */
export const MOTION_SCALE = { subtle: 0.75, standard: 1, lively: 1.3 } as const;

/** Each level's springs: how much they overshoot (0 settles without passing the end) and how long they take. */
export const MOTION_LEVELS = {
	subtle: { scale: 0.75, time: 0.9, bounce: 0, softBounce: 0 },
	standard: { scale: 1, time: 1, bounce: 0.2, softBounce: 0.05 },
	lively: { scale: 1.3, time: 1.1, bounce: 0.4, softBounce: 0.18 },
} as const;

/**
 * A spring as a CSS easing (`linear()` with points along a damped spring), so springs need no script. `bounce` 0 is
 * critically damped; 0.3 passes the end by about 10 % and comes back.
 */
export function springEasing(bounce: number, points = 28): string {
	const zeta = Math.max(0.05, 1 - bounce);
	// Fast enough that the spring has settled (within 0.1 %) by the end of the animation.
	const omega = 7 / zeta;
	const at = (t: number) => {
		if (zeta >= 1) return 1 - Math.exp(-omega * t) * (1 + omega * t);
		const wd = omega * Math.sqrt(1 - zeta * zeta);
		return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
	};
	const out: string[] = [];
	for (let i = 0; i <= points; i++) out.push(i === points ? '1' : String(Math.round(at(i / points) * 1000) / 1000));
	return `linear(${out.join(', ')})`;
}

/** The motion variables a theme sets: distances, times and springs for its level (§7.9.3). */
export function motionVars(level: keyof typeof MOTION_LEVELS): Record<string, string> {
	const l = MOTION_LEVELS[level];
	return {
		'--ui-motion': String(l.scale),
		'--ui-motion-time': String(l.time),
		'--ui-spring': springEasing(l.bounce),
		'--ui-spring-soft': springEasing(l.softBounce),
	};
}

/**
 * The colours of a chip (a choice, a status) for each palette name, readable in either scheme. One recipe for every
 * colour (D50): a soft tint of its hue with text in the same hue, luminous on dark backgrounds, and the colour itself
 * as the dot.
 */
export function chipColors(name: string, scheme: Scheme): { bg: string; fg: string; border: string; dot: string } {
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

function mix(a: string, b: string, t: number): string {
	const x = hexToOklch(a);
	const y = hexToOklch(b);
	return oklchToHex({ l: x.l + (y.l - x.l) * t, c: x.c + (y.c - x.c) * t, h: x.h });
}

/** The text colour, black-ish or white, that reads best on a filled background. */
function onColor(bg: string, dark: string): string {
	return contrast('#ffffff', bg) >= contrast(dark, bg) ? '#ffffff' : dark;
}

/**
 * An app's badge in the brand (D50): one of the logo's four colours, picked from the app's slug so each app keeps its
 * own and neighbouring apps tend to differ, with a white or plum letter that reads on it.
 */
export function appBadgeColors(key: string): { bg: string; fg: string } {
	const swatches = [BRAND.crimson, BRAND.marigold, BRAND.sky, BRAND.mint];
	let h = 0;
	for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	const bg = swatches[h % swatches.length];
	const plum = BRAND.surfaces.light.fg;
	if (contrast('#ffffff', bg) >= 4.5) return { bg, fg: '#ffffff' };
	if (contrast(plum, bg) >= 4.5) return { bg, fg: plum };
	// Crimson: a white letter, on crimson deepened just enough.
	return { bg: ensureContrast(bg, '#ffffff', 4.5), fg: '#ffffff' };
}

/** Every CSS variable the kit reads, for one theme in one scheme. */
export function themeVars(theme: ResolvedTheme, scheme: Scheme): Record<string, string> {
	const n = paletteOf(theme.neutral);
	const a = paletteOf(theme.accent);
	const danger = paletteOf(BRAND.crimson);
	const success = paletteOf(BRAND.mint);
	const warning = paletteOf(BRAND.marigold);
	const light = scheme === 'light';
	// The brand's plum neutral uses its designed surfaces; the other neutrals derive distinct light canvases under white cards.
	const plum = theme.neutral === 'plum' ? BRAND.surfaces[scheme] : undefined;
	const sharable = theme.accent === 'sharable';

	const bg = plum?.bg ?? (light ? mix(n[50], n[100], 0.35) : mix(n[950], '#000000', 0.32));
	const surface = plum?.surface ?? (light ? '#ffffff' : mix(n[900], n[950], 0.55));
	const subtle = plum?.subtle ?? (light ? n[100] : mix(n[900], n[950], 0.15));
	const fg = plum?.fg ?? (light ? n[950] : n[50]);
	// Colours as designed when readable; moved just enough when not (§7.9.7).
	const mutedFg = ensureContrast(ensureContrast(plum?.secondary ?? (light ? n[600] : n[400]), subtle, 4.5), bg, 4.5);
	const faintFg = plum ? ensureContrast(ensureContrast(plum.muted, subtle, 4.5), bg, 4.5) : mutedFg;

	// The accent: a brand colour stays exactly itself when it is readable as a button; otherwise it moves just enough.
	const brand = theme.accent.startsWith('#') ? theme.accent : undefined;
	let primary = brand ?? (sharable ? BRAND.action[scheme].fill : light ? a[600] : a[400]);
	const primaryFg = onColor(primary, n[950]);
	primary = ensureContrast(primary, primaryFg, 4.5);
	const primaryHover = sharable
		? BRAND.action[scheme].hover
		: hexToOklch(primary).l > 0.5 && !light
			? a[300]
			: mix(primary, '#000000', 0.12);
	// The brand's focus ring is sky, kept visible against the page (3:1 for controls).
	const ring = sharable ? ensureContrast(BRAND.sky, bg, 3) : light ? a[500] : a[400];
	const tint = plum ? '36 13 42' : '15 23 42';
	// Links and accent text on the page background.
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
	const shadow =
		theme.surface === 'flat'
			? 'none'
			: theme.surface === 'elevated'
				? light
					? `0 4px 16px -4px rgb(${tint} / 0.13), 0 1px 3px rgb(${tint} / 0.08)`
					: '0 6px 18px -4px rgb(0 0 0 / 0.65), 0 1px 3px rgb(0 0 0 / 0.5)'
				: light
					? `0 1px 2px rgb(${tint} / 0.06), 0 1px 3px rgb(${tint} / 0.08)`
					: '0 1px 2px rgb(0 0 0 / 0.5)';

	const density = DENSITY[theme.density];
	const vars: Record<string, string> = {
		'--ui-bg': bg,
		'--ui-surface': surface,
		'--ui-subtle': subtle,
		'--ui-hover': plum?.hover ?? (light ? mix(n[100], n[200], 0.4) : mix(n[800], n[900], 0.45)),
		'--ui-fg': fg,
		'--ui-muted-fg': mutedFg,
		'--ui-faint-fg': faintFg,
		'--ui-border': border,
		'--ui-border-strong': borderStrong,
		'--ui-input': borderStrong,
		'--ui-ring': ring,
		'--ui-primary': primary,
		'--ui-primary-hover': primaryHover,
		'--ui-primary-fg': primaryFg,
		'--ui-accent-text': accentText,
		'--ui-soft': soft,
		'--ui-soft-fg': softFg,
		'--ui-selected': light ? a[50] : mix(a[900], bg, 0.6),
		'--ui-danger': light ? danger[600] : danger[400],
		'--ui-danger-fg': onColor(light ? danger[600] : danger[400], n[950]),
		'--ui-danger-soft': light ? danger[50] : mix(danger[900], bg, 0.45),
		'--ui-danger-text': ensureContrast(light ? danger[700] : danger[300], bg, 4.5),
		'--ui-success': light ? success[600] : success[400],
		'--ui-warning': light ? warning[500] : warning[400],
		'--ui-overlay': light ? `rgb(${tint} / 0.35)` : 'rgb(0 0 0 / 0.6)',
		'--ui-shadow': shadow,
		'--ui-shadow-lg': light
			? `0 10px 30px -10px rgb(${tint} / 0.25), 0 4px 10px -6px rgb(${tint} / 0.1)`
			: '0 10px 30px -10px rgb(0 0 0 / 0.7)',
		'--ui-radius': RADIUS[theme.radius],
		'--ui-radius-control': CONTROL_RADIUS[theme.radius],
		'--ui-row': density.row,
		'--ui-control': density.control,
		'--ui-gap': density.gap,
		'--ui-pad': density.pad,
		'--ui-font': FONT_STACKS[theme.font],
		...motionVars(theme.motion),
	};
	// Older colour names (grape, yellow, gray) keep working in choices and colour rules.
	for (const name of [...ACCENT_NAMES, ...Object.keys(ACCENT_ALIASES)]) {
		const c = chipColors(name, scheme);
		vars[`--chip-${name}-bg`] = c.bg;
		vars[`--chip-${name}-fg`] = c.fg;
		vars[`--chip-${name}-border`] = c.border;
		vars[`--chip-${name}-dot`] = c.dot;
	}
	// The accent's palette, for charts and highlights.
	for (const [step, hex] of Object.entries(a)) vars[`--ui-accent-${step}`] = hex;
	Object.assign(
		vars,
		personalityVars(theme, scheme, { bg, surface, subtle, fg, mutedFg, accentText, a, n, border: baseBorder }),
	);
	return vars;
}

/**
 * Sidebar colours (`theme.navStyle`) and page title scale (`theme.personality`). The menu's colours are re-set on the
 * menu itself (`[data-ui-nav]` in styles.css), so everything in it follows; every text colour stays readable on its
 * menu (WCAG ≥ 4.5:1).
 */
function personalityVars(
	theme: ResolvedTheme,
	scheme: Scheme,
	c: {
		bg: string;
		surface: string;
		subtle: string;
		fg: string;
		mutedFg: string;
		accentText: string;
		a: Record<Step, string>;
		n: Record<Step, string>;
		border: string;
	},
): Record<string, string> {
	const light = scheme === 'light';
	const readable = (fg: string, on: string) => ensureContrast(fg, on, 4.5);
	const sharable = theme.accent === 'sharable';
	let nav: {
		bg: string;
		fg: string;
		muted: string;
		hover: string;
		active: string;
		line: string;
		edge: string;
		accent: string;
	};
	switch (theme.navStyle) {
		// Blended: the menu is the page, with nothing between them.
		case 'blended':
			nav = {
				bg: c.bg,
				fg: c.fg,
				muted: readable(c.mutedFg, c.bg),
				hover: light ? mix(c.subtle, c.fg, 0.04) : mix(c.subtle, '#ffffff', 0.03),
				active: light ? c.surface : mix(c.subtle, '#ffffff', 0.06),
				line: 'transparent',
				edge: 'transparent',
				accent: readable(c.accentText, light ? c.surface : mix(c.subtle, '#ffffff', 0.06)),
			};
			break;
		// Tinted: the menu wears a rich wash of the chosen accent colour.
		case 'tinted': {
			const bg = light ? c.a[100] : mix(c.a[900], c.bg, 0.42);
			const active = light ? '#ffffff' : mix(c.a[700], c.bg, 0.32);
			nav = {
				bg,
				fg: readable(light ? c.a[950] : c.a[50], bg),
				muted: readable(light ? c.a[800] : c.a[200], bg),
				hover: light ? c.a[200] : mix(c.a[800], c.bg, 0.35),
				active,
				line: light ? c.a[200] : mix(c.a[800], c.bg, 0.5),
				edge: light ? c.a[200] : mix(c.a[800], c.bg, 0.5),
				accent: readable(light ? c.a[700] : c.a[200], active),
			};
			break;
		}
		// Dark: always-dark neutral charcoal rail.
		case 'dark': {
			const deep = mix(c.n[950], '#000000', light ? 0.35 : 0.5);
			const active = mix(deep, '#ffffff', 0.13);
			nav = {
				bg: deep,
				fg: '#ffffff',
				muted: readable(mix(deep, '#ffffff', 0.72), deep),
				hover: mix(deep, '#ffffff', 0.08),
				active,
				line: mix(deep, '#ffffff', 0.12),
				edge: 'transparent',
				accent: readable(c.a[300], active),
			};
			break;
		}
		// Accent: a deep rich brand rail derived from the chosen accent (Sharable aubergine only when accent is sharable).
		case 'accent': {
			const baseOklch = hexToOklch(theme.accent.startsWith('#') ? theme.accent : c.a[600]);
			const deep = sharable
				? BRAND.surfaces[scheme].rail
				: oklchToHex({
						l: light ? 0.25 : 0.2,
						c: Math.min(baseOklch.c * 0.72, 0.11),
						h: baseOklch.h,
					});
			const active = mix(deep, '#ffffff', 0.15);
			nav = {
				bg: deep,
				fg: '#ffffff',
				muted: readable(mix(deep, '#ffffff', 0.74), deep),
				hover: mix(deep, '#ffffff', 0.09),
				active,
				line: mix(deep, '#ffffff', 0.13),
				edge: 'transparent',
				accent: readable(c.a[200], active),
			};
			break;
		}
		// Subtle: light neutral tinted rail with a crisp divider.
		default: {
			const active = light ? c.surface : mix(c.subtle, '#ffffff', 0.08);
			nav = {
				bg: c.subtle,
				fg: c.fg,
				muted: readable(c.mutedFg, c.subtle),
				hover: light ? mix(c.subtle, c.fg, 0.05) : mix(c.subtle, '#ffffff', 0.05),
				active,
				line: c.border,
				edge: c.border,
				accent: readable(c.accentText, active),
			};
		}
	}
	const title = TITLES[theme.personality];
	return {
		'--ui-nav-bg': nav.bg,
		'--ui-nav-fg': nav.fg,
		'--ui-nav-muted': nav.muted,
		'--ui-nav-hover': nav.hover,
		'--ui-nav-active': nav.active,
		'--ui-nav-line': nav.line,
		'--ui-nav-edge': nav.edge,
		'--ui-nav-accent': nav.accent,
		'--ui-title-weight': title.weight,
		'--ui-title-tracking': title.tracking,
		'--ui-title-scale': title.scale,
	};
}

/** Page titles per personality: Calm and Professional quiet, Playful heavy, Bold big and tight. */
const TITLES: Record<ResolvedTheme['personality'], { weight: string; tracking: string; scale: string }> = {
	calm: { weight: '500', tracking: '-0.01em', scale: '1.05' },
	professional: { weight: '600', tracking: '-0.015em', scale: '0.92' },
	playful: { weight: '800', tracking: '-0.01em', scale: '1.12' },
	bold: { weight: '800', tracking: '-0.035em', scale: '1.3' },
};

/**
 * Series colours for charts: in the brand, the logo's swatches; otherwise the accent first, then palettes far from it
 * and from each other.
 */
export function seriesColors(theme: ResolvedTheme, scheme: Scheme, count: number): string[] {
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
