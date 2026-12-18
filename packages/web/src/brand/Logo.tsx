/**
 * The Sharable logo (D50), only in the Studio and admin pages, never inside an app. `tone="dark"` is the reversed logo
 * for the plum rail and other dark backgrounds: an off-white wordmark and a lavender plum petal, since the brand's
 * plum would vanish there.
 */
import { useComputedColorScheme } from '@mantine/core';
import type { CSSProperties } from 'react';
import { MARK_PATHS, WORDMARK_PATH } from './logo-paths.ts';

const SWATCH = { crimson: '#e03760', marigold: '#f0a536', sky: '#34b0d8', mint: '#2cb573' } as const;
const PLUM = { light: '#381540', dark: '#cdb4db' } as const;
const WORDMARK = { light: '#381540', dark: '#f8f4fa' } as const;

type Tone = 'light' | 'dark';

function Petals({ tone }: { tone: Tone }) {
	return (
		<>
			<path fill={SWATCH.crimson} fillRule="evenodd" d={MARK_PATHS.crimson} />
			<path fill={SWATCH.marigold} fillRule="evenodd" d={MARK_PATHS.marigold} />
			<path fill={SWATCH.sky} fillRule="evenodd" d={MARK_PATHS.sky} />
			<path fill={SWATCH.mint} fillRule="evenodd" d={MARK_PATHS.mint} />
			<path fill={PLUM[tone]} fillRule="evenodd" d={MARK_PATHS.plum} />
		</>
	);
}

/** The five-petal mark alone. */
export function LogoMark({ size = 24, tone = 'light', style }: { size?: number; tone?: Tone; style?: CSSProperties }) {
	return (
		<svg viewBox="124 38 612 610" width={size} height={size} style={style} aria-hidden="true">
			<Petals tone={tone} />
		</svg>
	);
}

/**
 * The logo. `stacked` is the logo as designed (the mark over the wordmark), for pages such as sign-in; `inline` puts
 * the mark beside the wordmark, for bars too short for the stacked logo.
 */
export function Logo({
	layout = 'stacked',
	tone = 'light',
	height = 40,
	style,
}: {
	layout?: 'stacked' | 'inline';
	tone?: Tone;
	height?: number;
	style?: CSSProperties;
}) {
	if (layout === 'stacked')
		return (
			<svg viewBox="38 38 784 856" height={height} width={(height * 784) / 856} style={style} role="img">
				<title>Sharable</title>
				<Petals tone={tone} />
				<path fill={WORDMARK[tone]} fillRule="evenodd" d={WORDMARK_PATH} />
			</svg>
		);
	// The wordmark's letters are about 60 % of the mark's height, its baseline level with the mark's lower edge.
	const word = height * 0.62;
	return (
		<span
			role="img"
			aria-label="Sharable"
			style={{ display: 'inline-flex', alignItems: 'center', gap: height * 0.3, ...style }}
		>
			<LogoMark size={height} tone={tone} />
			<svg viewBox="38 742 784 150" height={word} width={(word * 784) / 150} aria-hidden="true">
				<path fill={WORDMARK[tone]} fillRule="evenodd" d={WORDMARK_PATH} />
			</svg>
		</span>
	);
}

/** The logo in whichever tone the page's light or dark mode needs (for cards and pages, not the rail). */
export function SchemeLogo(props: { layout?: 'stacked' | 'inline'; height?: number; style?: CSSProperties }) {
	const scheme = useComputedColorScheme('light');
	return <Logo {...props} tone={scheme} />;
}

/** The mark alone, in whichever tone the page's light or dark mode needs. */
export function SchemeLogoMark(props: { size?: number; style?: CSSProperties }) {
	const scheme = useComputedColorScheme('light');
	return <LogoMark {...props} tone={scheme} />;
}
