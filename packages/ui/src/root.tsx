/**
 * The root of everything the kit draws (§7.6, §7.10): turns the app's theme into CSS variables for the right scheme,
 * loads its font, scales motion, and keeps menus, dialogs and toasts inside the app (they portal here, not to
 * <body>, so they keep the theme and never meet the Studio's styles).
 */

import type { ThemeFont } from '@sharablework/metadata';
import { type AppTheme, type ResolvedTheme, resolveTheme, type WorkspaceBrand } from '@sharablework/metadata';
import { Tooltip as RadixTooltip } from 'radix-ui';
import {
	type CSSProperties,
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from 'react';
import { Toaster } from 'sonner';
import { cn } from './cn.ts';
import { MotionLevelProvider } from './motion.tsx';
import { type Scheme, themeVars } from './theme/tokens.ts';

interface ThemeInfo {
	theme: ResolvedTheme;
	scheme: Scheme;
}

const ThemeCtx = createContext<ThemeInfo>({ theme: resolveTheme(), scheme: 'light' });
const PortalCtx = createContext<HTMLElement | null>(null);

/** The app's resolved theme and the scheme showing now (charts and custom components read colours from it). */
export function useTheme(): ThemeInfo {
	return useContext(ThemeCtx);
}

/** Where overlays portal to: inside the app root. */
export function usePortalContainer(): HTMLElement | undefined {
	return useContext(PortalCtx) ?? undefined;
}

function subscribeDark(cb: () => void) {
	const mq = window.matchMedia('(prefers-color-scheme: dark)');
	mq.addEventListener('change', cb);
	return () => mq.removeEventListener('change', cb);
}

export function useSystemScheme(): Scheme {
	return useSyncExternalStore(
		subscribeDark,
		() => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
		() => 'light',
	);
}

export function AppRoot({
	theme,
	brand,
	scheme: forced,
	className,
	style,
	children,
	loadFont,
	toaster = true,
}: {
	/** Loads the theme's font (`@sharablework/ui/fonts`); without it the system font stands in (sandboxed components). */
	loadFont?: (font: ThemeFont) => void;
	theme?: AppTheme;
	brand?: WorkspaceBrand;
	/** Force a scheme (an MCP host's), whatever the theme says. */
	scheme?: Scheme;
	className?: string;
	style?: CSSProperties;
	children: ReactNode;
	/** Mount the toast host (disable when wrapping another AppRoot or an iframe host). */
	toaster?: boolean;
}) {
	const resolved = useMemo(() => resolveTheme(theme, brand), [theme, brand]);
	const system = useSystemScheme();
	const scheme: Scheme = forced ?? (resolved.colorScheme === 'auto' ? system : resolved.colorScheme);
	const vars = useMemo(() => themeVars(resolved, scheme), [resolved, scheme]);
	const [portal, setPortal] = useState<HTMLElement | null>(null);
	useEffect(() => loadFont?.(resolved.font), [loadFont, resolved.font]);
	// Page changes animate outside the app's element (View Transitions draw over the whole page), so the motion
	// variables go on the page's root too.
	useEffect(() => {
		const root = document.documentElement;
		const motion = Object.entries(vars).filter(([k]) => k.startsWith('--ui-motion') || k.startsWith('--ui-spring'));
		for (const [k, v] of motion) root.style.setProperty(k, v);
		return () => {
			for (const [k] of motion) root.style.removeProperty(k);
		};
	}, [vars]);
	const info = useMemo(() => ({ theme: resolved, scheme }), [resolved, scheme]);
	return (
		<ThemeCtx.Provider value={info}>
			<MotionLevelProvider value={resolved.motion}>
				<div
					data-sharable-app=""
					data-scheme={scheme}
					data-personality={resolved.personality}
					className={cn('min-h-full', className)}
					style={{ ...(vars as CSSProperties), colorScheme: scheme, ...style }}
				>
					<PortalCtx.Provider value={portal}>
						<RadixTooltip.Provider delayDuration={350} skipDelayDuration={150}>
							{children}
						</RadixTooltip.Provider>
					</PortalCtx.Provider>
					<div ref={setPortal} data-portal="" />
					{toaster && (
						<Toaster
							position="bottom-right"
							theme={scheme}
							gap={8}
							style={
								{
									'--normal-bg': 'var(--ui-surface)',
									'--normal-text': 'var(--ui-fg)',
									'--normal-border': 'var(--ui-border)',
									'--border-radius': 'var(--ui-radius)',
									fontFamily: 'var(--ui-font)',
								} as CSSProperties
							}
							toastOptions={{ classNames: { actionButton: 'bg-primary! text-on-primary! font-medium!' } }}
						/>
					)}
				</div>
			</MotionLevelProvider>
		</ThemeCtx.Provider>
	);
}
