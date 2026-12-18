/** Theme fonts (§7.10), self-hosted: only the one an app uses is ever loaded. */
import type { ThemeFont } from '@sharablework/metadata';

const loaders: Record<ThemeFont, () => Promise<unknown>> = {
	inter: () => import('@fontsource-variable/inter'),
	geist: () => import('@fontsource-variable/geist'),
	rounded: () => import('@fontsource-variable/nunito'),
	serif: () => import('@fontsource-variable/source-serif-4'),
	mono: () => import('@fontsource-variable/jetbrains-mono'),
};

const loaded = new Set<ThemeFont>();

export function loadFont(font: ThemeFont): void {
	if (loaded.has(font)) return;
	loaded.add(font);
	void loaders[font]().catch(() => loaded.delete(font));
}
