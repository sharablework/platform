/**
 * Theme fonts (§7.10): the 5 core preset fonts are self-hosted via `@fontsource-variable`; the additional Google Fonts
 * load on demand via a stylesheet `<link>` only when an app uses them (or when the font picker is opened).
 */
import type { ThemeFont } from '@sharablework/metadata';
import { GOOGLE_FONTS } from './tokens.ts';

const localLoaders: Partial<Record<ThemeFont, () => Promise<unknown>>> = {
	inter: () => import('@fontsource-variable/inter'),
	geist: () => import('@fontsource-variable/geist'),
	rounded: () => import('@fontsource-variable/nunito'),
	serif: () => import('@fontsource-variable/source-serif-4'),
	mono: () => import('@fontsource-variable/jetbrains-mono'),
};

const loaded = new Set<ThemeFont>();
let previewSheetLoaded = false;

function injectStylesheet(href: string, id: string): void {
	if (typeof document === 'undefined' || document.getElementById(id)) return;
	const link = document.createElement('link');
	link.id = id;
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}

export function loadFont(font: ThemeFont): void {
	if (loaded.has(font)) return;
	loaded.add(font);
	const local = localLoaders[font];
	if (local) {
		void local().catch(() => loaded.delete(font));
		return;
	}
	const entry = GOOGLE_FONTS[font];
	if (entry) {
		const spec = `${entry[0].replace(/ /g, '+')}:wght@400;500;600;700;800`;
		injectStylesheet(`https://fonts.googleapis.com/css2?family=${spec}&display=swap`, `sharable-font-${font}`);
	}
}

/** Load every font once when the Theme picker's Font dropdown opens so each option renders in its own typeface. */
export function loadAllPreviewFonts(): void {
	for (const font of Object.keys(localLoaders) as ThemeFont[]) loadFont(font);
	if (previewSheetLoaded) return;
	previewSheetLoaded = true;
	const families = Object.values(GOOGLE_FONTS)
		.map(([f]) => `family=${f.replace(/ /g, '+')}:wght@400;600`)
		.join('&');
	injectStylesheet(`https://fonts.googleapis.com/css2?${families}&display=swap`, 'sharable-fonts-preview');
}
