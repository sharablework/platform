/**
 * Colour maths for themes (§7.10): OKLCH (perceptually even lightness, so every palette's steps look alike) to and
 * from sRGB, keeping colours inside what a screen can show, and WCAG contrast. Pure functions, no DOM.
 */

export interface Oklch {
	l: number;
	c: number;
	h: number;
}

type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
	const n = Number.parseInt(hex.replace('#', ''), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex([r, g, b]: Rgb): string {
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

export function hexToOklch(hex: string): Oklch {
	const [L, a, b] = linearToOklab(hexToRgb(hex).map(toLinear) as Rgb);
	const h = (Math.atan2(b, a) * 180) / Math.PI;
	return { l: L, c: Math.hypot(a, b), h: h < 0 ? h + 360 : h };
}

function oklchToLinear({ l, c, h }: Oklch): Rgb {
	const r = (h * Math.PI) / 180;
	return oklabToLinear([l, c * Math.cos(r), c * Math.sin(r)]);
}

const inGamut = (rgb: Rgb) => rgb.every((v) => v >= -0.0001 && v <= 1.0001);

/** The colour as `#rrggbb`, with its chroma reduced just enough to fit on screen (hue and lightness kept). */
export function oklchToHex(color: Oklch): string {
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

/** WCAG relative luminance. */
export function luminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map(toLinear);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
	return (x + 0.05) / (y + 0.05);
}

/**
 * Move a colour's lightness the least it takes to reach `min` contrast against `against`: darker when the
 * background is light, lighter when it is dark. Hue and chroma stay.
 */
export function ensureContrast(hex: string, against: string, min: number): string {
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

/** The steps of a palette, light to dark, as Tailwind names them. */
export const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type Step = (typeof STEPS)[number];
const LIGHTNESS = [0.975, 0.94, 0.885, 0.81, 0.715, 0.625, 0.545, 0.47, 0.4, 0.335, 0.27];
const CHROMA = [0.1, 0.22, 0.4, 0.62, 0.86, 1, 0.95, 0.85, 0.7, 0.56, 0.42];

/** A whole palette from one colour's hue and chroma (its peak at 500). */
export function scaleFrom(base: Oklch): Record<Step, string> {
	const out = {} as Record<Step, string>;
	STEPS.forEach((s, i) => {
		out[s] = oklchToHex({ l: LIGHTNESS[i], c: base.c * CHROMA[i], h: base.h });
	});
	return out;
}

/** The step a colour's own lightness is closest to: where a brand colour sits in its palette. */
export function nearestStep(l: number): Step {
	let best = 0;
	for (let i = 1; i < LIGHTNESS.length; i++) if (Math.abs(LIGHTNESS[i] - l) < Math.abs(LIGHTNESS[best] - l)) best = i;
	return STEPS[best];
}
