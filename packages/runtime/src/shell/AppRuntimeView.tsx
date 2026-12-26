/**
 * The app shell (§7.9.6): the app's name, logo and accent lead a sidebar that collapses to icons on wide screens and
 * becomes a menu on phones. ⌘K searches records, pages and actions; `?` lists the shortcuts; ⌘Z undoes the last
 * change. The record opened from a list shows in the peek panel beside it. In a preview, the Studio's design panel sits
 * beside the app (outside its theme); the builder's bar is the Studio's, around the app, not part of it (§7.8).
 */

import { type NavItem, resolveTheme } from '@sharablework/metadata';
import type { AppRuntime, RecordSource } from '@sharablework/renderer';
import { AppRoot, Button, cn, glide, Kbd, notify, Tooltip } from '@sharablework/ui';
import { loadFont } from '@sharablework/ui/fonts';
import { appBadgeColors } from '@sharablework/ui/theme';
import {
	IconChevronsLeft,
	IconChevronsRight,
	IconExternalLink,
	IconKeyboard,
	IconMenu2,
	IconSearch,
	IconX,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import {
	lazy,
	type MouseEvent,
	type ReactNode,
	Suspense,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { AccessRequestProvider } from '../actions/access-request-ctx.tsx';
import { CopyLinkButton } from '../actions/CopyLink.tsx';
import { type DesignTarget, makeEnv, type RuntimeEnv, RuntimeProvider, useRuntimeEnv } from '../env.tsx';
import { ListView } from '../list/ListView.tsx';
import { undoLast } from '../mutations.ts';
import { PeekSequenceProvider, usePeek } from '../peek.tsx';
import { NavIcon } from './icons.tsx';

/*
 * Loaded when first needed, and fetched while the browser is idle after the first view, so the first view stays within
 * its budget (§7.9.8) and opening a record or a page is still instant.
 */
const loadPage = () => import('../page/PageView.tsx');
const loadDetail = () => import('../record/Detail.tsx');
const loadForm = () => import('../record/Form.tsx');
const loadPeek = () => import('../record/Peek.tsx');
const loadShare = () => import('../actions/Share.tsx');
const loadNotifications = () => import('../actions/Notifications.tsx');
const loadOverlays = () => import('./ShellOverlays.tsx');
const PageView = lazy(() => loadPage().then((m) => ({ default: m.PageView })));
const DetailView = lazy(() => loadDetail().then((m) => ({ default: m.DetailView })));
const FormView = lazy(() => loadForm().then((m) => ({ default: m.FormView })));
const PeekPanel = lazy(() => loadPeek().then((m) => ({ default: m.PeekPanel })));
const ShareLinkButton = lazy(() => loadShare().then((m) => ({ default: m.ShareLinkButton })));
const NotificationsButton = lazy(() => loadNotifications().then((m) => ({ default: m.NotificationsButton })));
const Search = lazy(() => loadOverlays().then((m) => ({ default: m.Search })));
const Shortcuts = lazy(() => loadOverlays().then((m) => ({ default: m.Shortcuts })));

/**
 * Live SSE invalidation listener (`/_events`): receives zero-payload invalidation pings when background workflows,
 * AI intake steps, or teammates modify records or comments, and refreshes the matching React Query caches.
 */
function useAppEvents(source: RecordSource) {
	const qc = useQueryClient();
	useEffect(() => {
		if (typeof EventSource === 'undefined' || !source.base.includes('/apps/')) return;
		let es: EventSource;
		try {
			es = new EventSource(`${source.base}/_events`, { withCredentials: true });
		} catch {
			return;
		}
		let ready = false;
		const dirtyTypes = new Set<string>();
		let dirtyAll = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const flush = () => {
			timer = undefined;
			if (dirtyAll) {
				dirtyAll = false;
				dirtyTypes.clear();
				void qc.invalidateQueries({ queryKey: [source.key] });
				return;
			}
			const types = [...dirtyTypes];
			dirtyTypes.clear();
			for (const rt of types) {
				void qc.invalidateQueries({ queryKey: [source.key, rt] });
			}
			if (types.length) {
				void qc.invalidateQueries({ queryKey: [source.key, '_queries'] });
			}
		};

		const schedule = (recordType?: string) => {
			if (recordType) dirtyTypes.add(recordType);
			else dirtyAll = true;
			if (!timer) timer = setTimeout(flush, 120);
		};

		es.addEventListener('ready', () => {
			ready = true;
		});
		es.addEventListener('record.changed', (ev: MessageEvent) => {
			try {
				const data = JSON.parse(String(ev.data)) as { recordType?: string };
				schedule(typeof data.recordType === 'string' ? data.recordType : undefined);
			} catch {
				schedule();
			}
		});
		const onComment = (ev: MessageEvent) => {
			try {
				const data = JSON.parse(String(ev.data)) as { recordType?: string; recordId?: string };
				if (data.recordType && data.recordId) {
					void qc.invalidateQueries({ queryKey: ['comments', source.key, data.recordType, data.recordId] });
				}
			} catch {
				// Ignore malformed event payloads.
			}
		};
		es.addEventListener('comment.created', onComment);
		es.addEventListener('comment.deleted', onComment);
		es.onerror = () => {
			// If the server never acknowledged `ready` (e.g. realtime disabled), stop retrying silently.
			if (!ready) es.close();
		};
		return () => {
			if (timer) clearTimeout(timer);
			es.close();
		};
	}, [qc, source.base, source.key]);
}

function usePrefetchWhenIdle() {
	useEffect(() => {
		const go = () => {
			void loadPeek();
			void loadDetail();
			void loadForm();
			void loadPage();
			void loadShare();
			void loadNotifications();
			void loadOverlays();
		};
		const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
		if (w.requestIdleCallback) w.requestIdleCallback(go, { timeout: 4000 });
		else setTimeout(go, 2000);
	}, []);
}

export function AppRuntimeView({
	runtime,
	source,
	root,
	design,
	inspect,
	framed,
	aside,
	overlay,
	homePath,
	trailHref,
	shareRoot,
	share,
	requestAccess,
	notifications,
}: {
	runtime: AppRuntime;
	source: RecordSource;
	/** The app's own address, e.g. `/w/acme/a/bookings`. */
	root: string;
	design?: RuntimeEnv['design'];
	inspect?: RuntimeEnv['inspect'];
	/**
	 * Inside a frame of the host's (the Studio's preview card): fill it rather than the window. The builder's tools are
	 * the host's, around the frame, not part of the app (§7.8).
	 */
	framed?: boolean;
	/** Beside the app, outside its theme: the Studio's design panel. */
	aside?: ReactNode;
	/** Over the app, outside its theme: the Studio's settings popover in design mode (§7.8). */
	overlay?: ReactNode;
	homePath?: string;
	/** Builders, in the preview: where a record trail opens on the app's machine (§7.11.3). */
	trailHref?: RuntimeEnv['trailHref'];
	/** Where Copy link points when this isn't the published app's own address (the preview), §11.6.5. */
	shareRoot?: string;
	/** Share from inside the app (§11.6.3); left out where it can't be offered (the preview, people not signed in). */
	share?: RuntimeEnv['share'];
	/** Request higher access from disabled controls, for signed-in non-builders (or builder "Preview as"). */
	requestAccess?: RuntimeEnv['requestAccess'];
	notifications?: RuntimeEnv['notifications'];
}) {
	const env = useMemo(() => {
		const base = makeEnv(runtime, source, root);
		return {
			...base,
			peek: true,
			...(design ? { design } : {}),
			...(inspect ? { inspect } : {}),
			...(homePath ? { homePath } : {}),
			...(trailHref ? { trailHref } : {}),
			...(shareRoot ? { shareRoot } : {}),
			...(share ? { share } : {}),
			...(requestAccess ? { requestAccess } : {}),
			...(notifications ? { notifications } : {}),
		};
	}, [runtime, source, root, design, inspect, homePath, trailHref, shareRoot, share, requestAccess, notifications]);
	useAppEvents(source);
	return (
		<RuntimeProvider value={env}>
			<div className={cn('flex w-full overflow-hidden', framed ? 'h-full' : 'h-dvh')}>
				<AppRoot
					loadFont={loadFont}
					theme={runtime.app.theme}
					brand={runtime.brand}
					className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
				>
					<AccessRequestProvider>
						<PeekSequenceProvider>
							<div className="relative min-h-0 flex-1">
								<Shell runtime={runtime} root={root} />
							</div>
						</PeekSequenceProvider>
					</AccessRequestProvider>
				</AppRoot>
				{aside && (
					<aside className="h-full w-[380px] shrink-0 overflow-hidden border-l border-black/10" aria-label="Design">
						{aside}
					</aside>
				)}
				{overlay}
			</div>
		</RuntimeProvider>
	);
}

function firstViewOf(items: NavItem[]): { kind: 'view' | 'page'; name: string } | undefined {
	for (const i of items) {
		if (i.kind === 'view') return { kind: 'view', name: i.view };
		if (i.kind === 'page') return { kind: 'page', name: i.page };
		if (i.kind === 'group') {
			const v = firstViewOf(i.items);
			if (v) return v;
		}
	}
	return undefined;
}

/** The menu's width, as the person last set it, in px. */
const NAV_WIDTH = { min: 200, max: 420, initial: 256 };
const clampNav = (w: number) => Math.round(Math.min(NAV_WIDTH.max, Math.max(NAV_WIDTH.min, w)));
function useStoredWidth(): [number, (w: number) => void] {
	const [w, setW] = useState(() => {
		try {
			const s = Number(localStorage.getItem('sharable:sidebar-width'));
			return s ? clampNav(s) : NAV_WIDTH.initial;
		} catch {
			return NAV_WIDTH.initial;
		}
	});
	return [
		w,
		(next) => {
			const v = clampNav(next);
			setW(v);
			try {
				localStorage.setItem('sharable:sidebar-width', String(v));
			} catch {
				/* ignore */
			}
		},
	];
}

/**
 * The menu's right edge: drag it (or use the arrow keys) to make the menu wider or narrower; a double click puts it
 * back. Collapsing to icons stays the button at the menu's foot.
 */
function NavResizeHandle({
	width,
	onWidth,
	onResizing,
}: {
	width: number;
	onWidth: (w: number) => void;
	onResizing: (on: boolean) => void;
}) {
	const from = useRef<{ x: number; width: number } | null>(null);
	const end = () => {
		from.current = null;
		onResizing(false);
	};
	return (
		// biome-ignore lint/a11y/useSemanticElements: a vertical splitter has no element of its own; separator is its role
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label="Resize the menu"
			aria-valuenow={width}
			aria-valuemin={NAV_WIDTH.min}
			aria-valuemax={NAV_WIDTH.max}
			tabIndex={0}
			className="group absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none outline-none"
			onPointerDown={(e) => {
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				from.current = { x: e.clientX, width };
				onResizing(true);
			}}
			onPointerMove={(e) => {
				if (from.current) onWidth(from.current.width + e.clientX - from.current.x);
			}}
			onPointerUp={end}
			onPointerCancel={end}
			onDoubleClick={() => onWidth(NAV_WIDTH.initial)}
			onKeyDown={(e) => {
				if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
					e.preventDefault();
					onWidth(width + (e.key === 'ArrowLeft' ? -16 : 16));
				}
			}}
		>
			<span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors group-hover:bg-primary group-focus-visible:bg-ring group-active:bg-primary" />
		</div>
	);
}

function useStored(key: string, initial: boolean): [boolean, (v: boolean) => void] {
	const [v, setV] = useState(() => {
		try {
			const s = localStorage.getItem(key);
			return s === null ? initial : s === '1';
		} catch {
			return initial;
		}
	});
	return [
		v,
		(next) => {
			setV(next);
			try {
				localStorage.setItem(key, next ? '1' : '0');
			} catch {
				/* ignore */
			}
		},
	];
}

function Shell({ runtime, root }: { runtime: AppRuntime; root: string }) {
	const env = useRuntimeEnv();
	const location = useLocation();
	const peek = usePeek();
	const [collapsed, setCollapsed] = useStored('sharable:sidebar-collapsed', false);
	const [navWidth, setNavWidth] = useStoredWidth();
	const [resizing, setResizing] = useState(false);
	const [mobileNav, setMobileNav] = useState(false);
	usePrefetchWhenIdle();
	const [searching, setSearching] = useState(false);
	const [shortcuts, setShortcuts] = useState(false);
	useEffect(() => setMobileNav(false), [location.pathname]);

	// Keyboard: ⌘K search, ? shortcuts, ⌘Z undo (when not typing).
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement;
			const typing = Boolean(t.closest('input, textarea, select, [contenteditable="true"]'));
			const meta = e.metaKey || e.ctrlKey;
			if (meta && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				setSearching(true);
			} else if (!typing && e.key === '?' && !meta) {
				e.preventDefault();
				setShortcuts(true);
			} else if (!typing && meta && e.key.toLowerCase() === 'z' && !e.shiftKey) {
				e.preventDefault();
				void undoLast()
					.then((label) =>
						notify(label ? `Undone: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : 'Nothing to undo'),
					)
					.catch((err: Error) => notify("Couldn't undo that", { tone: 'danger', description: err.message }));
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	const firstView = firstViewOf(runtime.app.navigation);
	const home =
		runtime.app.home && runtime.pages[runtime.app.home]
			? `${root}/pg/${runtime.app.home}`
			: firstView
				? `${root}/${firstView.kind === 'page' ? 'pg' : 'v'}/${firstView.name}`
				: undefined;
	const logoSrc = runtime.app.theme?.logo ?? runtime.brand?.logo;
	// In the brand's colours, the badge is one of the logo's; an app with its own accent wears that.
	const badge =
		resolveTheme(runtime.app.theme, runtime.brand).accent === 'sharable' ? appBadgeColors(runtime.app.slug) : undefined;
	const sidebar = (inSheet: boolean) => {
		const narrow = collapsed && !inSheet;
		return (
			<nav aria-label="App" className="flex h-full flex-col gap-1">
				<div className={cn('flex h-14 shrink-0 items-center gap-2.5 px-3', narrow && 'justify-center px-0')}>
					<Link to={home ?? root} className="flex min-w-0 items-center gap-2.5">
						{logoSrc ? (
							<img src={logoSrc} alt="" className="size-8 shrink-0 rounded-control object-contain" />
						) : (
							<span
								className="flex size-8 shrink-0 items-center justify-center rounded-control bg-primary text-sm font-bold text-on-primary shadow-ui"
								style={badge ? { background: badge.bg, color: badge.fg } : undefined}
							>
								{runtime.app.name.slice(0, 1).toUpperCase()}
							</span>
						)}
						{!narrow && <span className="truncate text-[15px] font-semibold tracking-tight">{runtime.app.name}</span>}
					</Link>
					{inSheet && (
						<Button
							variant="ghost"
							size="icon-sm"
							className="ml-auto"
							aria-label="Close menu"
							onClick={() => setMobileNav(false)}
						>
							<IconX className="size-4" />
						</Button>
					)}
				</div>
				{env.design && !narrow && (
					<div className="px-3 pb-1">
						<DesignMenuHandle />
					</div>
				)}
				<div className="flex-1 overflow-y-auto px-2 pb-2">
					<NavList items={runtime.app.navigation} root={root} narrow={narrow} />
				</div>
				{!inSheet && (
					<div
						className={cn(
							'flex shrink-0 items-center border-t border-line p-2',
							narrow ? 'justify-center' : 'justify-between',
						)}
					>
						{!narrow && (
							<button
								type="button"
								onClick={() => setShortcuts(true)}
								className="flex items-center gap-1.5 rounded-control px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
							>
								<IconKeyboard className="size-3.5" /> Shortcuts
							</button>
						)}
						<Tooltip label={narrow ? 'Expand menu' : 'Collapse menu'} side="right">
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={narrow ? 'Expand menu' : 'Collapse menu'}
								onClick={() => setCollapsed(!collapsed)}
							>
								{narrow ? <IconChevronsRight className="size-4" /> : <IconChevronsLeft className="size-4" />}
							</Button>
						</Tooltip>
					</div>
				)}
			</nav>
		);
	};

	return (
		<div className="flex h-full bg-bg">
			<div
				data-ui-nav=""
				className={cn(
					'relative hidden shrink-0 border-r bg-subtle md:block',
					!resizing && 'transition-[width] duration-200 motion-reduce:transition-none',
					collapsed && 'w-16',
				)}
				style={collapsed ? undefined : { width: navWidth }}
			>
				{sidebar(false)}
				{!collapsed && <NavResizeHandle width={navWidth} onWidth={setNavWidth} onResizing={setResizing} />}
			</div>
			{mobileNav && (
				<div className="fixed inset-0 z-50 md:hidden">
					<button
						type="button"
						aria-label="Close menu"
						className="absolute inset-0 animate-fade bg-overlay"
						onClick={() => setMobileNav(false)}
					/>
					<div
						data-ui-nav=""
						className="absolute inset-y-0 left-0 w-72 max-w-[85vw] animate-panel-left border-r bg-subtle shadow-ui-lg"
					>
						{sidebar(true)}
					</div>
				</div>
			)}
			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-14 shrink-0 animate-fade items-center gap-2 border-b border-line bg-bg/80 px-3 backdrop-blur sm:px-5">
					<Button
						variant="ghost"
						size="icon"
						className="md:hidden"
						aria-label="Menu"
						onClick={() => setMobileNav(true)}
					>
						<IconMenu2 className="size-5" />
					</Button>
					<span className="truncate font-semibold md:hidden">{runtime.app.name}</span>
					<button
						type="button"
						onClick={() => setSearching(true)}
						className="ml-auto flex size-9 shrink-0 items-center justify-center gap-2 rounded-control text-muted transition-colors hover:bg-hover hover:text-fg sm:h-9 sm:w-full sm:max-w-xs sm:justify-start sm:border sm:border-line sm:bg-surface sm:px-3 sm:text-sm sm:shadow-ui sm:hover:border-line-strong sm:hover:bg-surface md:ml-0"
					>
						<IconSearch className="size-4 shrink-0" />
						<span className="flex-1 text-left max-sm:sr-only">Search…</span>
						<Kbd className="max-sm:hidden">⌘K</Kbd>
					</button>
					<div className="flex shrink-0 items-center md:ml-auto">
						<Suspense fallback={<CopyLinkButton />}>
							<ShareLinkButton />
						</Suspense>
						<Suspense fallback={null}>
							<NotificationsButton />
						</Suspense>
					</div>
				</header>
				<main className="min-w-0 flex-1 overflow-y-auto" id="main">
					{/* `route` (§7.9.3): the page comes in from the side moved towards; the shell stays still. */}
					<div
						key={location.pathname}
						className={cn(
							'px-4 py-5 sm:px-6 sm:py-6',
							peek.current && 'xl:pr-[calc(min(560px,92vw)+1.5rem)]',
							navDir > 0 ? 'animate-from-right' : navDir < 0 ? 'animate-from-left' : 'animate-enter',
						)}
					>
						<Suspense fallback={<RouteLoading />}>
							<Routes>
								<Route index element={home ? <Navigate to={home} replace /> : <NothingYet />} />
								<Route path="v/:view" element={<ViewRoute />} />
								<Route path="pg/:page" element={<PageRoute />} />
								<Route path="r/:rt/new" element={<RecordRoute kind="new" />} />
								<Route path="r/:rt/:id" element={<RecordRoute kind="detail" />} />
								<Route path="r/:rt/:id/edit" element={<RecordRoute kind="edit" />} />
							</Routes>
						</Suspense>
					</div>
				</main>
			</div>
			{peek.current && (
				<Suspense fallback={null}>
					<PeekPanel />
				</Suspense>
			)}
			{searching && (
				<Suspense fallback={null}>
					<Search open={searching} onOpenChange={setSearching} root={root} />
				</Suspense>
			)}
			{shortcuts && (
				<Suspense fallback={null}>
					<Shortcuts open={shortcuts} onOpenChange={setShortcuts} />
				</Suspense>
			)}
			{runtime.showBadge && !env.design && <SharableRemixBadge appName={runtime.app.name} appSlug={runtime.app.slug} />}
		</div>
	);
}

/** Build the UTM-tagged Remix sign-up URL for the Free-tier badge on published apps. */
export function buildRemixBadgeUrl(appName: string, appSlug: string): string {
	const cleanName = appName.trim().slice(0, 80);
	const params = new URLSearchParams({
		prompt: cleanName ? `Build an app like ${cleanName}` : 'Build an internal app for my team',
		utm_source: 'app_badge',
		utm_medium: 'product',
		utm_campaign: 'remix',
		ref: appSlug.slice(0, 60),
	});
	return `https://app.sharable.work/sign-up?${params.toString()}`;
}

function SharableRemixBadge({ appName, appSlug }: { appName: string; appSlug: string }) {
	const href = buildRemixBadgeUrl(appName, appSlug);
	return (
		<a
			href={href}
			target="_blank"
			rel="noopener noreferrer"
			aria-label="Built with Sharable - Remix this app"
			className="fixed right-3.5 bottom-3.5 z-30 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs font-medium text-fg shadow-ui backdrop-blur transition-all hover:-translate-y-0.5 hover:border-line-strong hover:shadow-ui-lg print:hidden"
		>
			<svg width="14" height="14" viewBox="0 0 32 32" fill="none" aria-hidden="true">
				<path d="M16 3C19.5 8 19.5 13 16 15C12.5 13 12.5 8 16 3Z" fill="var(--chip-red-dot, currentColor)" />
				<path d="M29 16C24 19.5 19 19.5 17 16C19 12.5 24 12.5 29 16Z" fill="var(--chip-orange-dot, currentColor)" />
				<path d="M16 29C12.5 24 12.5 19 16 17C19.5 19 19.5 24 16 29Z" fill="var(--chip-blue-dot, currentColor)" />
				<path d="M3 16C8 12.5 13 12.5 15 16C13 19.5 8 19.5 3 16Z" fill="var(--chip-green-dot, currentColor)" />
			</svg>
			<span>Built with Sharable</span>
			<span className="text-muted">·</span>
			<span className="font-semibold text-accent">Remix →</span>
		</a>
	);
}

function DesignMenuHandle() {
	const env = useRuntimeEnv();
	const target: DesignTarget = { kind: 'menu' };
	return (
		<button
			type="button"
			onClick={() => env.design?.select(target)}
			className="w-full rounded-control border border-dashed px-2 py-1 text-xs font-medium"
			style={{
				borderColor: 'var(--chip-orange-dot)',
				color: 'var(--chip-orange-fg)',
				background: 'var(--chip-orange-bg)',
			}}
		>
			Edit menu
		</button>
	);
}

/**
 * `route` (§7.9.3): the new page comes in from the side moved towards: down the menu from the right, up the menu
 * from the left (anything else rises in). The menu's highlight glides from the item it left.
 */
let navDir: 1 | -1 | 0 = 0;
let lastHighlight: DOMRect | undefined;

function noteDirection(e: MouseEvent<HTMLAnchorElement>) {
	const current = document.querySelector('nav [aria-current="page"]');
	navDir = current && current.getBoundingClientRect().top > e.currentTarget.getBoundingClientRect().top ? -1 : 1;
}

function NavHighlight() {
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const now = el.getBoundingClientRect();
		if (lastHighlight) glide(el, lastHighlight.top - now.top);
		lastHighlight = now;
		return () => {
			lastHighlight = el.getBoundingClientRect();
		};
	}, []);
	return (
		<span ref={ref} aria-hidden className="absolute inset-0 rounded-control bg-surface shadow-ui">
			<span className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-primary" />
		</span>
	);
}

function NavList({
	items,
	root,
	narrow,
	depth = 0,
}: {
	items: NavItem[];
	root: string;
	narrow: boolean;
	depth?: number;
}) {
	const { runtime } = useRuntimeEnv();
	const { pathname } = useLocation();
	const seen = new Map<string, number>();
	return (
		<ul className="flex flex-col gap-0.5">
			{items.map((item, i) => {
				const base =
					item.kind === 'view'
						? `view:${item.view}`
						: item.kind === 'page'
							? `page:${item.page}`
							: item.kind === 'group'
								? `group:${item.label}`
								: `link:${item.url}`;
				const n = seen.get(base) ?? 0;
				seen.set(base, n + 1);
				const key = n === 0 ? base : `${base}:${n}`;
				if (item.kind === 'group')
					return (
						<li key={key} className="mt-3 first:mt-0">
							{!narrow && (
								<p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{item.label}</p>
							)}
							<NavList items={item.items} root={root} narrow={narrow} depth={depth + 1} />
						</li>
					);
				const to =
					item.kind === 'view' ? `${root}/v/${item.view}` : item.kind === 'page' ? `${root}/pg/${item.page}` : item.url;
				const label =
					item.kind === 'view'
						? (item.label ?? runtime.views[item.view]?.view.label ?? item.view)
						: item.kind === 'page'
							? (item.label ?? runtime.pages[item.page]?.label ?? item.page)
							: item.label;
				const kind =
					item.kind === 'page' ? (runtime.pages[item.page]?.kind === 'dashboard' ? 'dashboard' : 'page') : item.kind;
				const icon = item.kind === 'link' ? undefined : item.icon;
				const active = item.kind !== 'link' && pathname.startsWith(to);
				const cls = cn(
					'press group relative flex h-9 items-center gap-2.5 rounded-control px-2 text-sm font-medium transition-colors',
					narrow && 'justify-center px-0',
					active ? 'text-fg' : 'text-muted hover:bg-hover hover:text-fg',
				);
				// The selected item's highlight is one piece that glides to the new item when the page changes.
				const body = (
					<>
						{active && <NavHighlight />}
						<span className={cn('relative', active ? 'text-accent' : 'text-muted group-hover:text-fg')}>
							<NavIcon name={icon} kind={kind} />
						</span>
						{!narrow && <span className="relative truncate">{label}</span>}
						{!narrow && item.kind === 'link' && <IconExternalLink className="relative ml-auto size-3.5 opacity-60" />}
					</>
				);
				const safeHref = item.kind === 'link' && /^https?:\/\//i.test(to) ? to : undefined;
				const link =
					item.kind === 'link' ? (
						safeHref ? (
							<a href={safeHref} target="_blank" rel="noreferrer" className={cls}>
								{body}
							</a>
						) : (
							<span className={cls}>{body}</span>
						)
					) : (
						<Link to={to} className={cls} aria-current={active ? 'page' : undefined} onClick={noteDirection}>
							{body}
						</Link>
					);
				return (
					<li key={key} className="animate-enter" style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}>
						{narrow ? (
							<Tooltip label={label} side="right">
								{link}
							</Tooltip>
						) : (
							link
						)}
					</li>
				);
			})}
		</ul>
	);
}

function RouteLoading() {
	return (
		<div className="flex flex-col gap-4" role="status" aria-busy aria-label="Loading" data-route-loading>
			<span className="h-6 w-48 animate-shimmer rounded bg-hover" />
			<span className="h-64 w-full animate-shimmer rounded-ui bg-hover" />
		</div>
	);
}

function NothingYet() {
	return <p className="py-16 text-center text-sm text-muted">This app has nothing to show yet.</p>;
}

function ViewRoute() {
	const { view = '' } = useParams();
	const env = useRuntimeEnv();
	const resolved = env.runtime.views[view];
	if (resolved?.view.kind !== 'list')
		return <p className="py-16 text-center text-sm text-muted">This list isn't available to you.</p>;
	return <ListView key={view} resolved={resolved} />;
}

function PageRoute() {
	const { page = '' } = useParams();
	const p = useRuntimeEnv().runtime.pages[page];
	if (!p) return <p className="py-16 text-center text-sm text-muted">This page isn't available.</p>;
	return <PageView key={page} page={p} />;
}

function RecordRoute({ kind }: { kind: 'new' | 'detail' | 'edit' }) {
	const { rt = '', id } = useParams();
	if (kind === 'new') return <FormView recordType={rt} />;
	if (kind === 'edit') return <FormView recordType={rt} id={id} />;
	return <DetailView key={id} recordType={rt} id={id ?? ''} />;
}

/** While an app loads: its shape, not a spinner (§7.9.4). */
export function AppLoading() {
	return (
		<AppRoot className="h-dvh">
			<div className="flex h-dvh" role="status" aria-busy aria-label="Loading">
				<div className="hidden w-64 shrink-0 flex-col gap-3 border-r border-line bg-subtle p-4 md:flex">
					<div className="flex items-center gap-2.5">
						<span className="size-8 animate-shimmer rounded-control bg-hover" />
						<span className="h-4 w-28 animate-shimmer rounded bg-hover" />
					</div>
					{[0, 1, 2, 3].map((i) => (
						<span key={i} className="mt-2 h-4 w-36 animate-shimmer rounded bg-hover" />
					))}
				</div>
				<div className="flex flex-1 flex-col gap-4 p-6">
					<span className="h-6 w-48 animate-shimmer rounded bg-hover" />
					<span className="h-9 w-72 animate-shimmer rounded-control bg-hover" />
					<span className="h-80 w-full animate-shimmer rounded-ui bg-hover" />
				</div>
			</div>
		</AppRoot>
	);
}

/** When an app can't open: what happened, in words, and what to do (§7.9.4). */
export function AppProblem({ title, message, action }: { title: string; message?: string; action?: ReactNode }) {
	return (
		<AppRoot className="h-dvh">
			<div className="flex h-dvh items-center justify-center p-6">
				<div className="flex max-w-md flex-col items-center gap-3 text-center">
					<span className="flex size-12 items-center justify-center rounded-full bg-danger-soft text-danger-text">
						<IconX className="size-6" />
					</span>
					<h1 className="text-lg font-semibold">{title}</h1>
					{message && <p className="text-sm text-muted">{message}</p>}
					{action}
				</div>
			</div>
		</AppRoot>
	);
}
