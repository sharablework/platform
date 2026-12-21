/**
 * App themes (§7.10): an app's look as a few values, never CSS. A personality sets the defaults; anything the maker
 * (or the AI) sets overrides it. The UI kit turns a resolved theme into CSS variables.
 */
import { z } from 'zod';

/** Accent colours by name: the kit's own palettes (and the names apps used before themes, which map onto them). */
export const ACCENT_NAMES = [
	/** The Sharable brand: its berry buttons and sky focus ring. Every app starts here. */
	'sharable',
	'indigo',
	'blue',
	'sky',
	'cyan',
	'teal',
	'green',
	'lime',
	'amber',
	'orange',
	'red',
	'rose',
	'pink',
	'purple',
	'violet',
	'slate',
] as const;
export type AccentName = (typeof ACCENT_NAMES)[number];

/** Older colour names (Mantine's palette) and what they now mean. */
export const ACCENT_ALIASES: Record<string, AccentName> = {
	grape: 'purple',
	yellow: 'amber',
	gray: 'slate',
	dark: 'slate',
};

/** The greys an app's backgrounds, borders and text are tinted with. `plum` is the Sharable brand's, the default. */
export const NEUTRALS = ['plum', 'slate', 'stone', 'zinc'] as const;
export type Neutral = (typeof NEUTRALS)[number];

export const PERSONALITIES = ['calm', 'professional', 'playful', 'bold'] as const;
export type Personality = (typeof PERSONALITIES)[number];

export const NAV_STYLES = ['blended', 'subtle', 'tinted', 'dark', 'accent'] as const;
export type NavStyle = (typeof NAV_STYLES)[number];

export const SURFACES = ['flat', 'bordered', 'elevated'] as const;
export type SurfaceStyle = (typeof SURFACES)[number];

export const THEME_FONTS = [
	'inter',
	'geist',
	'plus-jakarta',
	'dm-sans',
	'manrope',
	'work-sans',
	'ibm-plex-sans',
	'open-sans',
	'roboto',
	'lato',
	'montserrat',
	'poppins',
	'outfit',
	'space-grotesk',
	'rounded',
	'serif',
	'playfair',
	'lora',
	'merriweather',
	'mono',
] as const;
export type ThemeFont = (typeof THEME_FONTS)[number];

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A palette name or a brand colour as `#rrggbb`. */
export const AccentColor = z
	.string()
	.refine(
		(s) => HEX.test(s) || (ACCENT_NAMES as readonly string[]).includes(s) || s in ACCENT_ALIASES,
		'An accent is one of the palette names or a colour as #rrggbb.',
	);

export const AppTheme = z.object({
	/** Sets the defaults for everything below. Apps from before themes read as `professional`. */
	personality: z.enum(PERSONALITIES).optional(),
	accent: AccentColor.optional(),
	neutral: z.enum(NEUTRALS).optional(),
	/** Sidebar treatment: blended into canvas, subtle neutral, accent-tinted, always dark, or deep accent. */
	navStyle: z.enum(NAV_STYLES).optional(),
	/** Card border and shadow depth: flat hairline, crisp bordered, or soft elevated. */
	surface: z.enum(SURFACES).optional(),
	radius: z.enum(['none', 'small', 'medium', 'large', 'full']).optional(),
	density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
	font: z.enum(THEME_FONTS).optional(),
	colorScheme: z.enum(['auto', 'light', 'dark']).optional(),
	motion: z.enum(['subtle', 'standard', 'lively']).optional(),
	/** An app file shown at the top of the menu. */
	logo: z.string().optional(),
	/** Before themes: the app's colour. Read as `accent`. */
	primaryColor: z.string().optional(),
});
export type AppTheme = z.infer<typeof AppTheme>;

/** A workspace's brand (§7.10): where new apps start, and what an app without its own setting uses. */
export const WorkspaceBrand = z.object({
	accent: AccentColor.optional(),
	font: z.enum(THEME_FONTS).optional(),
	logo: z.string().optional(),
});
export type WorkspaceBrand = z.infer<typeof WorkspaceBrand>;

export interface ResolvedTheme {
	personality: Personality;
	/** A palette name or `#rrggbb`. */
	accent: string;
	neutral: Neutral;
	navStyle: NavStyle;
	surface: SurfaceStyle;
	radius: 'none' | 'small' | 'medium' | 'large' | 'full';
	density: 'compact' | 'comfortable' | 'spacious';
	font: ThemeFont;
	colorScheme: 'auto' | 'light' | 'dark';
	motion: 'subtle' | 'standard' | 'lively';
	logo?: string;
}

/**
 * What each personality means, before the maker changes anything. Every personality starts in the Sharable brand's
 * accent; personalities differ in neutral surface tone, sidebar treatment, card elevation, corners, spacing, font and
 * motion, and in page titles (the UI kit's `personalityVars`).
 */
export const PERSONALITY_DEFAULTS: Record<Personality, Omit<ResolvedTheme, 'personality' | 'colorScheme' | 'logo'>> = {
	calm: {
		accent: 'sharable',
		neutral: 'stone',
		navStyle: 'blended',
		surface: 'flat',
		radius: 'large',
		density: 'spacious',
		font: 'serif',
		motion: 'subtle',
	},
	professional: {
		accent: 'sharable',
		neutral: 'slate',
		navStyle: 'subtle',
		surface: 'bordered',
		radius: 'small',
		density: 'compact',
		font: 'inter',
		motion: 'subtle',
	},
	playful: {
		accent: 'sharable',
		neutral: 'plum',
		navStyle: 'tinted',
		surface: 'elevated',
		radius: 'full',
		density: 'comfortable',
		font: 'rounded',
		motion: 'lively',
	},
	bold: {
		accent: 'sharable',
		neutral: 'zinc',
		navStyle: 'accent',
		surface: 'bordered',
		radius: 'none',
		density: 'comfortable',
		font: 'geist',
		motion: 'standard',
	},
};

/** Personalities in the words makers see (§2.1). */
export const PERSONALITY_WORDS: Record<Personality, { label: string; description: string }> = {
	calm: { label: 'Calm', description: 'Warm paper, blended menu, flat cards and spacious serif type' },
	professional: { label: 'Professional', description: 'Cool slate, crisp bordered cards and compact data density' },
	playful: { label: 'Playful', description: 'Tinted menu, lifted cards, pill controls and lively motion' },
	bold: { label: 'Bold', description: 'Deep brand menu, sharp square corners and heavy headings' },
};

/** A palette name as the kit knows it, or the colour itself when it is `#rrggbb`. */
export function accentOf(accent: string | undefined): string | undefined {
	if (!accent) return undefined;
	if (HEX.test(accent)) return accent.toLowerCase();
	if ((ACCENT_NAMES as readonly string[]).includes(accent)) return accent;
	return ACCENT_ALIASES[accent];
}

/**
 * The full theme: the app's own settings over its personality, over the workspace's brand. An app without a theme
 * (or from before themes) is `professional` in the workspace's colours.
 */
export function resolveTheme(theme?: AppTheme, brand?: WorkspaceBrand): ResolvedTheme {
	const personality = theme?.personality ?? 'professional';
	const d = PERSONALITY_DEFAULTS[personality];
	return {
		personality,
		accent: accentOf(theme?.accent) ?? accentOf(theme?.primaryColor) ?? accentOf(brand?.accent) ?? d.accent,
		neutral: theme?.neutral ?? d.neutral,
		navStyle: theme?.navStyle ?? d.navStyle,
		surface: theme?.surface ?? d.surface,
		radius: theme?.radius ?? d.radius,
		density: theme?.density ?? d.density,
		font: theme?.font ?? brand?.font ?? d.font,
		colorScheme: theme?.colorScheme ?? 'auto',
		motion: theme?.motion ?? d.motion,
		...((theme?.logo ?? brand?.logo) ? { logo: theme?.logo ?? brand?.logo } : {}),
	};
}
