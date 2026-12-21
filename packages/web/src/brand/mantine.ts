/**
 * The Sharable brand in Mantine (§7.10): the Studio's colours, and an app's accent for Mantine components drawn in its
 * look (custom UI components written before the kit). The kit's own colours live in `@sharablework/ui/theme`.
 */
import { Button, type MantineColorsTuple, type MantineThemeOverride } from '@mantine/core';
import { accentOf } from '@sharablework/metadata';
import { BRAND, ensureContrast, paletteOf, STEPS } from '@sharablework/ui/theme';

/** A palette (50 to 900) as Mantine's ten shades. */
function tuple(name: string): MantineColorsTuple {
	const p = paletteOf(name);
	return STEPS.slice(0, 10).map((s) => p[s]) as unknown as MantineColorsTuple;
}

/** The brand's berry, 50 to 900: buttons are its 700 on light backgrounds and its 600 on dark ones. */
const berry = tuple('sharable');
export const BRAND_BERRY: MantineColorsTuple = [
	...berry.slice(0, 6),
	BRAND.action.dark.fill,
	BRAND.action.light.fill,
	BRAND.action.light.hover,
	berry[9],
] as unknown as MantineColorsTuple;

/**
 * Mantine's own colours (warnings in red, the Design button in orange, alerts in yellow…) from the kit's palettes, so
 * the Studio's colours are as vivid as the logo's and sit with the brand like the apps' do.
 */
const MANTINE_COLORS: Record<string, MantineColorsTuple> = Object.fromEntries(
	(
		[
			['red', 'red'],
			['pink', 'pink'],
			['grape', 'purple'],
			['violet', 'violet'],
			['indigo', 'indigo'],
			['blue', 'blue'],
			['cyan', 'cyan'],
			['teal', 'teal'],
			['green', 'green'],
			['lime', 'lime'],
			['yellow', 'amber'],
			['orange', 'orange'],
		] as const
	).map(([mantine, kit]) => [mantine, tuple(kit)]),
);

const light = BRAND.surfaces.light;
const dark = BRAND.surfaces.dark;

/** Light mode's greys, tinted plum: Mantine reads borders from 4, placeholders from 5 and quiet text from 6. */
const PLUM_GRAY: MantineColorsTuple = [
	light.bg,
	light.hover,
	'#f0e4f4',
	light.border,
	light.borderStrong,
	ensureContrast(light.muted, light.surface, 4.5),
	light.secondary,
	'#50365c',
	'#3c2247',
	light.fg,
];

/**
 * Dark mode's surfaces, tinted plum: Mantine reads text from 0, quiet text from 2, placeholders from 3, borders from
 * 4, hover from 5, inputs and quiet buttons from 6 and cards from 7. The page behind them is the canvas (studio.css).
 */
const PLUM_DARK: MantineColorsTuple = [
	dark.fg,
	'#e3d8ea',
	dark.secondary,
	ensureContrast(dark.muted, dark.surface, 4.5),
	dark.border,
	dark.hover,
	dark.subtle,
	dark.surface,
	'#1b1021',
	dark.bg,
];

/** The Studio's Mantine theme: Golden Hour berry, 5-petal palettes, plum greys, Plus Jakarta Sans headings + Inter. */
export const studioTheme: MantineThemeOverride = {
	// Checkboxes, radios, switches and the like show the hand, as on the web at large.
	cursorType: 'pointer',
	primaryColor: 'sharable',
	primaryShade: { light: 7, dark: 6 },
	colors: { ...MANTINE_COLORS, sharable: BRAND_BERRY, gray: PLUM_GRAY, dark: PLUM_DARK },
	black: light.fg,
	defaultRadius: 'md',
	fontFamily: 'Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
	headings: {
		fontFamily: "'Plus Jakarta Sans', Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
	},
	components: {
		Button: Button.extend({
			vars: (_theme, props) => {
				const isPrimaryFilled =
					(!props.variant || props.variant === 'filled') && (!props.color || props.color === 'sharable');
				if (!isPrimaryFilled) return { root: {} };
				return {
					root: {
						'--button-bg': 'var(--sharable-cta-bg)',
						'--button-hover': 'var(--sharable-cta-hover)',
					},
				};
			},
		}),
	},
};

/**
 * An app's accent as a Mantine colour, for Mantine drawn in the app's look: the brand's berry, or the palette of the
 * accent (a name or `#rrggbb`), 50 to 900.
 */
export function mantineAccent(accent: string | undefined): {
	/** `app` is the accent; `sharable` is there too, for components that name the brand's colour. */
	colors: Record<string, MantineColorsTuple>;
	primaryColor: string;
	primaryShade: { light: 6 | 7; dark: 4 | 6 };
} {
	const name = accentOf(accent) ?? 'sharable';
	if (name === 'sharable')
		return {
			colors: { app: BRAND_BERRY, sharable: BRAND_BERRY },
			primaryColor: 'app',
			primaryShade: { light: 7, dark: 6 },
		};
	return {
		colors: { app: tuple(name), sharable: BRAND_BERRY },
		primaryColor: 'app',
		primaryShade: { light: 6, dark: 4 },
	};
}
