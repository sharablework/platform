/**
 * The Sharable logo ("Outward Share Petals" 4B bloom mark, D50), only in the Studio and admin pages, never inside an
 * app. The four Golden Hour gradient petals leave a transparent center spark on both light and dark surfaces; `tone`
 * switches the wordmark between `#280F32` (light) and `#F8F4FA` (dark).
 */
import { useComputedColorScheme } from '@mantine/core';
import { type CSSProperties, useId } from 'react';
import { MARK_PATHS, WORDMARK_PATH } from './logo-paths.ts';

const WORDMARK = { light: '#280f32', dark: '#f8f4fa' } as const;

type Tone = 'light' | 'dark';

function PetalDefs({ prefix }: { prefix: string }) {
	return (
		<defs>
			<linearGradient id={`${prefix}-coral`} x1="5.5" y1="5.5" x2="30.2" y2="30.2" gradientUnits="userSpaceOnUse">
				<stop stopColor="#FF5C8A" />
				<stop offset="1" stopColor="#A8329B" />
			</linearGradient>
			<linearGradient id={`${prefix}-marigold`} x1="33.8" y1="5.5" x2="58.5" y2="30.2" gradientUnits="userSpaceOnUse">
				<stop stopColor="#FFC85E" />
				<stop offset="1" stopColor="#FF6E7A" />
			</linearGradient>
			<linearGradient id={`${prefix}-sky`} x1="5.5" y1="33.8" x2="30.2" y2="58.5" gradientUnits="userSpaceOnUse">
				<stop stopColor="#2CCDF5" />
				<stop offset="1" stopColor="#7B4FE8" />
			</linearGradient>
			<linearGradient id={`${prefix}-mint`} x1="33.8" y1="33.8" x2="58.5" y2="58.5" gradientUnits="userSpaceOnUse">
				<stop stopColor="#22D98A" />
				<stop offset="1" stopColor="#2CCDF5" />
			</linearGradient>
		</defs>
	);
}

function Petals({ prefix }: { prefix: string }) {
	return (
		<>
			<path fill={`url(#${prefix}-coral)`} d={MARK_PATHS.coral} />
			<path fill={`url(#${prefix}-marigold)`} d={MARK_PATHS.marigold} />
			<path fill={`url(#${prefix}-sky)`} d={MARK_PATHS.sky} />
			<path fill={`url(#${prefix}-mint)`} d={MARK_PATHS.mint} />
		</>
	);
}

/** The four-petal Outward Share bloom mark alone. */
export function LogoMark({ size = 24, style }: { size?: number; tone?: Tone; style?: CSSProperties }) {
	const prefix = useId();
	return (
		<svg viewBox="3 3 58 58" width={size} height={size} fill="none" style={style} aria-hidden="true">
			<PetalDefs prefix={prefix} />
			<Petals prefix={prefix} />
		</svg>
	);
}

/**
 * The logo. `stacked` is the mark over the wordmark (for sign-in/invite cards); `inline` puts the mark beside the
 * wordmark (matching `sharable-lockup-light.svg` / `sharable-lockup-dark.svg` on sharable.work).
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
	const prefix = useId();
	if (layout === 'stacked')
		return (
			<svg viewBox="38 38 784 856" height={height} width={(height * 784) / 856} fill="none" style={style} role="img">
				<title>Sharable</title>
				<PetalDefs prefix={prefix} />
				<g transform="translate(61.7 -25.3) scale(11.5094)">
					<Petals prefix={prefix} />
				</g>
				<path fill={WORDMARK[tone]} fillRule="evenodd" d={WORDMARK_PATH} />
			</svg>
		);
	// The wordmark's letters are ~62 % of the mark's height, matching the horizontal lockup on sharable.work.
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
