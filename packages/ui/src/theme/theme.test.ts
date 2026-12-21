import { ACCENT_NAMES, NAV_STYLES, NEUTRALS, PERSONALITIES, resolveTheme, SURFACES } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { contrast, hexToOklch, oklchToHex } from './color.ts';
import { appBadgeColors, BRAND, chipColors, seriesColors, themeVars } from './tokens.ts';

const SCHEMES = ['light', 'dark'] as const;

describe('colour maths', () => {
	it('round-trips sRGB through OKLCH', () => {
		for (const hex of ['#4f46e5', '#0d9488', '#000000', '#ffffff', '#ff8800']) {
			expect(oklchToHex(hexToOklch(hex))).toBe(hex);
		}
	});

	it('keeps out-of-gamut colours on screen', () => {
		expect(oklchToHex({ l: 0.7, c: 0.5, h: 140 })).toMatch(/^#[0-9a-f]{6}$/);
	});

	it('measures WCAG contrast', () => {
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
		expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
	});
});

describe('theme variables (§7.9.7)', () => {
	const accents = [...ACCENT_NAMES, '#facc15', '#7dd3fc', '#1e3a8a', '#ff00ff', '#808080'];
	for (const personality of PERSONALITIES)
		for (const scheme of SCHEMES)
			it(`every text colour is readable: ${personality}, ${scheme}`, () => {
				for (const accent of accents)
					for (const neutral of NEUTRALS) {
						const v = themeVars(resolveTheme({ personality, accent, neutral }), scheme);
						const pairs: [string, string][] = [
							['--ui-fg', '--ui-bg'],
							['--ui-fg', '--ui-surface'],
							['--ui-muted-fg', '--ui-subtle'],
							['--ui-muted-fg', '--ui-bg'],
							['--ui-faint-fg', '--ui-subtle'],
							['--ui-faint-fg', '--ui-bg'],
							['--ui-primary-fg', '--ui-primary'],
							['--ui-accent-text', '--ui-bg'],
							['--ui-soft-fg', '--ui-soft'],
							['--ui-danger-fg', '--ui-danger'],
							['--ui-danger-text', '--ui-bg'],
							['--ui-nav-fg', '--ui-nav-bg'],
							['--ui-nav-muted', '--ui-nav-bg'],
							['--ui-nav-accent', '--ui-nav-active'],
						];
						for (const [f, b] of pairs) {
							const ratio = contrast(v[f], v[b]);
							expect(ratio, `${accent} ${neutral} ${f} on ${b}`).toBeGreaterThanOrEqual(4.5);
						}
					}
			});

	it('every navStyle and surface style stays readable across accents and schemes', () => {
		for (const scheme of SCHEMES)
			for (const navStyle of NAV_STYLES)
				for (const surface of SURFACES)
					for (const accent of ['sharable', 'blue', 'teal', 'amber', 'rose', '#0f766e', '#fde047']) {
						const v = themeVars(resolveTheme({ accent, navStyle, surface }), scheme);
						expect(
							contrast(v['--ui-nav-fg'], v['--ui-nav-bg']),
							`${navStyle} ${accent} ${scheme}`,
						).toBeGreaterThanOrEqual(4.5);
						expect(
							contrast(v['--ui-nav-muted'], v['--ui-nav-bg']),
							`${navStyle} ${accent} ${scheme}`,
						).toBeGreaterThanOrEqual(4.5);
						expect(
							contrast(v['--ui-nav-accent'], v['--ui-nav-active']),
							`${navStyle} ${accent} ${scheme}`,
						).toBeGreaterThanOrEqual(4.5);
					}
	});

	it('bold / accent sidebar tracks the chosen accent colour instead of staying aubergine', () => {
		const sharableNav = themeVars(resolveTheme({ personality: 'bold', accent: 'sharable' }), 'light')['--ui-nav-bg'];
		const tealNav = themeVars(resolveTheme({ personality: 'bold', accent: 'teal' }), 'light')['--ui-nav-bg'];
		const blueNav = themeVars(resolveTheme({ personality: 'bold', accent: 'blue' }), 'light')['--ui-nav-bg'];
		const customNav = themeVars(resolveTheme({ personality: 'bold', accent: '#166534' }), 'light')['--ui-nav-bg'];
		expect(sharableNav).toBe(BRAND.surfaces.light.rail);
		expect(new Set([sharableNav, tealNav, blueNav, customNav]).size).toBe(4);
	});

	it('starts every personality with Sharable accent and distinct defaults, and preserves plum brand surfaces', () => {
		const navBgs = new Set<string>();
		const canvasBgs = new Set<string>();
		for (const personality of PERSONALITIES) {
			const r = resolveTheme({ personality });
			expect(r.accent).toBe('sharable');
			const v = themeVars(r, 'light');
			navBgs.add(v['--ui-nav-bg']);
			canvasBgs.add(v['--ui-bg']);
		}
		expect(navBgs.size).toBe(4);
		expect(canvasBgs.size).toBe(4);
		for (const scheme of SCHEMES) {
			const v = themeVars(resolveTheme({ neutral: 'plum' }), scheme);
			const s = BRAND.surfaces[scheme];
			expect(v['--ui-bg']).toBe(s.bg);
			expect(v['--ui-surface']).toBe(s.surface);
			expect(v['--ui-hover']).toBe(s.hover);
			expect(v['--ui-border']).toBe(s.border);
			expect(v['--ui-fg']).toBe(s.fg);
			expect(v['--ui-muted-fg']).toBe(s.secondary);
			expect(v['--ui-primary']).toBe(BRAND.action[scheme].fill);
			expect(v['--ui-primary-hover']).toBe(BRAND.action[scheme].hover);
			expect(v['--ui-primary-fg']).toBe('#ffffff');
		}
		// Status chips are dotted with the logo's own colours.
		expect(chipColors('green', 'light').dot).toBe(BRAND.mint);
		expect(chipColors('red', 'dark').dot).toBe(BRAND.crimson);
		expect(chipColors('amber', 'dark').dot).toBe(BRAND.marigold);
	});

	it('keeps every colour as vivid as the logo, so none glares next to the others', () => {
		const logo = [BRAND.crimson, BRAND.marigold, BRAND.sky, BRAND.mint].map((h) => hexToOklch(h).c);
		const most = Math.max(...logo);
		for (const name of ACCENT_NAMES)
			expect(hexToOklch(chipColors(name, 'light').dot).c, name).toBeLessThanOrEqual(most + 0.001);
		for (const scheme of SCHEMES) {
			const v = themeVars(resolveTheme(), scheme);
			for (const k of ['--ui-primary', '--ui-accent-text', '--ui-ring'])
				expect(hexToOklch(v[k]).c, `${k} ${scheme}`).toBeLessThanOrEqual(most + 0.001);
		}
	});

	it("keeps the brand's sky focus ring visible on the page", () => {
		const dark = themeVars(resolveTheme(), 'dark');
		expect(dark['--ui-ring']).toBe(BRAND.sky);
		for (const scheme of SCHEMES) {
			const v = themeVars(resolveTheme(), scheme);
			expect(contrast(v['--ui-ring'], v['--ui-bg'])).toBeGreaterThanOrEqual(3);
			expect(contrast(v['--ui-ring'], v['--ui-surface'])).toBeGreaterThanOrEqual(2.9);
		}
	});

	it("gives each app's badge one of the logo's colours, readable and the same every time", () => {
		const seen = new Set<string>();
		for (const slug of ['crm', 'bookings', 'hiring', 'inventory', 'support', 'events', 'expenses', 'projects']) {
			const b = appBadgeColors(slug);
			expect(appBadgeColors(slug)).toEqual(b);
			expect(contrast(b.fg, b.bg)).toBeGreaterThanOrEqual(4.5);
			seen.add(b.bg);
		}
		expect(seen.size).toBeGreaterThan(2);
		expect(appBadgeColors('bookings').bg).toMatch(/^#[0-9a-f]{6}$/);
	});

	it('charts in the brand use the logo colours', () => {
		expect(seriesColors(resolveTheme(), 'light', 4)).toEqual([BRAND.sky, BRAND.mint, BRAND.marigold, BRAND.crimson]);
	});

	it('keeps a readable brand colour exactly as given', () => {
		const v = themeVars(resolveTheme({ accent: '#4f46e5' }), 'light');
		expect(v['--ui-primary']).toBe('#4f46e5');
	});

	it('moves an unreadable brand colour just enough', () => {
		const v = themeVars(resolveTheme({ accent: '#fde047' }), 'light');
		expect(contrast(v['--ui-primary'], v['--ui-primary-fg'])).toBeGreaterThanOrEqual(4.5);
	});

	it('reads apps from before themes', () => {
		const t = resolveTheme({ primaryColor: 'grape', density: 'compact' });
		expect(t).toMatchObject({ personality: 'professional', accent: 'purple', density: 'compact' });
	});

	it('takes the workspace brand when the app sets none', () => {
		expect(resolveTheme(undefined, { accent: '#0a7d5a', font: 'serif' })).toMatchObject({
			accent: '#0a7d5a',
			font: 'serif',
		});
		expect(resolveTheme({ accent: 'rose' }, { accent: '#0a7d5a' }).accent).toBe('rose');
	});

	it('makes chips readable in every palette', () => {
		for (const scheme of SCHEMES)
			for (const name of ACCENT_NAMES) {
				const c = chipColors(name, scheme);
				expect(contrast(c.fg, c.bg), `${name} ${scheme}`).toBeGreaterThanOrEqual(4.5);
			}
	});

	it('gives charts distinct series colours, the accent first', () => {
		const s = seriesColors(resolveTheme({ accent: 'teal' }), 'light', 4);
		expect(s).toHaveLength(4);
		expect(new Set(s).size).toBe(4);
	});
});
