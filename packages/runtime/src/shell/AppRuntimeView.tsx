/**
 * The app shell (§7.9.6): the app's name, logo and accent lead a sidebar that collapses to icons on wide screens and
 * becomes a menu on phones. ⌘K searches records, pages and actions; `?` lists the shortcuts; ⌘Z undoes the last
 * change. The record opened from a list shows in the peek panel beside it. In a preview, the Studio's design panel sits
 * beside the app (outside its theme); the builder's bar is the Studio's, around the app, not part of it (§7.8).
 */

import { type NavItem, resolveTheme } from '@sharablework/metadata';
import { type AppRuntime, api, type ListPage, type RecordSource } from '@sharablework/renderer';
import {
	AppRoot,
	Button,
	type CommandGroup,
	CommandMenu,
	cn,
	Dialog,
	DialogContent,
	glide,
	Kbd,
	notify,
	Tooltip,
} from '@sharablework/ui';
import { loadFont } from '@sharablework/ui/fonts';
import { appBadgeColors } from '@sharablework/ui/theme';
import {
	IconChevronsLeft,
	IconChevronsRight,
	IconExternalLink,
	IconKeyboard,
	IconMenu2,
	IconPlus,
	IconSearch,
	IconX,
} from '@tabler/icons-react';
import { useQueries } from '@tanstack/react-query';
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
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { CopyLinkButton } from '../actions/CopyLink.tsx';
import { NotificationsButton } from '../actions/Notifications.tsx';
import { type DesignTarget, makeEnv, type RuntimeEnv, RuntimeProvider, useRuntimeEnv } from '../env.tsx';
import { ListView } from '../list/ListView.tsx';
import { undoLast } from '../mutations.ts';
import { PeekSequenceProvider, usePeek } from '../peek.tsx';
import { recordTitle } from '../util.ts';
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
const loadFieldEditor = () => import('../fields/FieldEditor.tsx');
const PageView = lazy(() => loadPage().then((m) => ({ default: m.PageView })));
const DetailView = lazy(() => loadDetail().then((m) => ({ default: m.DetailView })));
const FormView = lazy(() => loadForm().then((m) => ({ default: m.FormView })));
const PeekPanel = lazy(() => loadPeek().then((m) => ({ default: m.PeekPanel })));
const ShareLinkButton = lazy(() => loadShare().then((m) => ({ default: m.ShareLinkButton })));

function usePrefetchWhenIdle() {
	useEffect(() => {
		const go = () => {
			void loadPeek();
			void loadDetail();
			void loadForm();
			void loadPage();
			void loadShare();
			void loadFieldEditor();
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
			...(notifications ? { notifications } : {}),
		};
	}, [runtime, source, root, design, inspect, homePath, trailHref, shareRoot, share, notifications]);
	return (
		<RuntimeProvider value={env}>
			<div className={cn('flex w-full overflow-hidden', framed ? 'h-full' : 'h-dvh')}>
				<AppRoot
					loadFont={loadFont}
					theme={runtime.app.theme}
					brand={runtime.brand}
					className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
				>
					<PeekSequenceProvider>
						<div className="relative min-h-0 flex-1">
							<Shell runtime={runtime} root={root} />
						</div>
					</PeekSequenceProvider>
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
						<NotificationsButton />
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
			<Search open={searching} onOpenChange={setSearching} root={root} />
			<Shortcuts open={shortcuts} onOpenChange={setShortcuts} />
		</div>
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

/** ⌘K: pages and lists, "new" actions, and records across the app's data types (§7.9.6). */
function Search({ open, onOpenChange, root }: { open: boolean; onOpenChange: (o: boolean) => void; root: string }) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const peek = usePeek();
	const [text, setText] = useState('');
	const [debounced, setDebounced] = useState('');
	useEffect(() => {
		const t = setTimeout(() => setDebounced(text.trim()), 200);
		return () => clearTimeout(t);
	}, [text]);
	useEffect(() => {
		if (!open) setText('');
	}, [open]);
	const types = Object.values(env.runtime.recordTypes)
		.filter((rt) => rt.fields.some((f) => f.capabilities.search))
		.slice(0, 6);
	const results = useQueries({
		queries: types.map((rt) => ({
			queryKey: [env.source.key, rt.name, 'search', debounced, env.source.as ?? null],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				api.get<ListPage>(`${env.source.base}/${rt.name}?q=${encodeURIComponent(debounced)}&limit=5`, {
					signal,
					headers: env.source.as ? { 'sharable-preview-as': env.source.as } : {},
				}),
			enabled: open && debounced.length > 1,
		})),
	});
	const lower = text.toLowerCase();
	const places: CommandGroup['items'] = [];
	const walk = (items: NavItem[]) => {
		for (const i of items) {
			if (i.kind === 'group') walk(i.items);
			else if (i.kind === 'view') {
				const label = i.label ?? env.runtime.views[i.view]?.view.label ?? i.view;
				places.push({
					id: `v:${i.view}`,
					label,
					icon: <NavIcon name={i.icon} kind="view" />,
					onSelect: () => navigate(`${root}/v/${i.view}`),
				});
			} else if (i.kind === 'page') {
				const label = i.label ?? env.runtime.pages[i.page]?.label ?? i.page;
				places.push({
					id: `p:${i.page}`,
					label,
					icon: <NavIcon name={i.icon} kind={env.runtime.pages[i.page]?.kind === 'dashboard' ? 'dashboard' : 'page'} />,
					onSelect: () => navigate(`${root}/pg/${i.page}`),
				});
			}
		}
	};
	walk(env.runtime.app.navigation);
	const actions: CommandGroup['items'] = Object.values(env.runtime.recordTypes)
		.filter((rt) => rt.operations.create)
		.map((rt) => ({
			id: `new:${rt.name}`,
			label: `New ${rt.label.toLowerCase()}`,
			icon: <IconPlus />,
			onSelect: () => navigate(env.newPath(rt.name)),
		}));
	const records: CommandGroup['items'] = results.flatMap((r, i) =>
		(r.data?.items ?? []).map((row) => ({
			id: `r:${types[i].name}:${row.id}`,
			label: recordTitle(types[i], row),
			hint: types[i].label,
			icon: <NavIcon kind="view" />,
			onSelect: () => peek.open(types[i].name, row.id),
		})),
	);
	const match = (items: CommandGroup['items']) => items.filter((x) => !lower || x.label.toLowerCase().includes(lower));
	return (
		<CommandMenu
			open={open}
			onOpenChange={onOpenChange}
			search={text}
			onSearch={setText}
			loading={results.some((r) => r.isFetching)}
			groups={[
				{ heading: 'Records', items: records },
				{ heading: 'Go to', items: match(places) },
				{ heading: 'Create', items: match(actions) },
			]}
		/>
	);
}

const SHORTCUTS: [string, string[]][] = [
	['Search records, pages and actions', ['⌘', 'K']],
	['Undo the last change', ['⌘', 'Z']],
	['Move between cells', ['←', '↑', '→', '↓']],
	['Change the selected cell', ['Enter']],
	['Open the selected record', ['Space']],
	['Next or previous record', ['J', 'K']],
	['Close the record', ['Esc']],
	['Show these shortcuts', ['?']],
];

function Shortcuts({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent title="Keyboard shortcuts" size="sm">
				<ul className="flex flex-col divide-y divide-line">
					{SHORTCUTS.map(([what, keys]) => (
						<li key={what} className="flex items-center justify-between gap-4 py-2 text-sm">
							<span>{what}</span>
							<span className="flex gap-1">
								{keys.map((k) => (
									<Kbd key={k}>{k}</Kbd>
								))}
							</span>
						</li>
					))}
				</ul>
			</DialogContent>
		</Dialog>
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
