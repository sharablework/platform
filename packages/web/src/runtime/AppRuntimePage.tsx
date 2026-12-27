/**
 * An app in the Studio's bundle (§7.7): the published app for members who arrive from the workspace, and the preview
 * with design mode for its builders. The app itself is the runtime package (the UI kit, no Mantine); design mode's
 * panel is the Studio's, beside the app.
 */

import { Box, Group, Paper, Stack } from '@mantine/core';
import type { ActiveScreenInfo, InspectJumpRequest, LiveTrailPulse } from '@sharablework/machine';
import type { AppDef, GridLayout, PageDef } from '@sharablework/metadata';
import { ApiError, api, appSource, previewSource, useAppRuntime } from '@sharablework/renderer';
import {
	type AccessRequestAdapter,
	type AccessRequestContext,
	AppLoading,
	AppProblem,
	AppRuntimeView,
	type DesignTarget,
	type ShareAdapter,
	type ShareContext,
	type ShareOutcome,
} from '@sharablework/runtime';
import { Button } from '@sharablework/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import {
	BuilderBar,
	PREVIEW_COMMAND,
	PREVIEW_INSPECT,
	PREVIEW_SCREEN,
	PREVIEW_STATE,
	PREVIEW_TRAIL,
	type PreviewCommand,
	type PreviewState,
} from '../design/BuilderBar.tsx';
import { BuildInspectHost } from '../design/BuildInspectHost.tsx';
import { DesignPanel } from '../design/DesignPanel.tsx';
import { DesignPopover } from '../design/DesignPopover.tsx';
import { AddBlockPanel, BlockPanel, PageSettingsPanel } from '../design/PagePanels.tsx';
import { useSaveDefinition } from '../design/useDefinition.ts';
import { notificationsAdapter } from '../notifications-adapter.ts';
import { SignIn } from '../SignIn.tsx';
import { WorkspaceLogoLink } from '../WorkspaceChrome.tsx';
import { RequestAccess } from './RequestAccess.tsx';

/** `visitor`: opened without signing in (an app shared with anyone, or a public form). */
export function AppRuntimePage({ preview = false, visitor = false }: { preview?: boolean; visitor?: boolean }) {
	const { ws = '', app = '' } = useParams();
	const qc = useQueryClient();
	const [search] = useSearchParams();
	// "Preview as" (builders, preview only): `role:<name>` or `member:<id>`; the server narrows what the preview shows.
	const [previewAs, setPreviewAs] = useState<string | undefined>();
	// Design mode: builders, on the preview only. `?edit=1` turns it on; `?inspect=1` or `?trail=...` turns Inspect on.
	const initialTrail = search.get('trail') ?? undefined;
	const [designOn, setDesignOn] = useState(search.get('edit') === '1');
	const [inspectOn, setInspectOn] = useState(search.get('inspect') === '1' || Boolean(initialTrail));
	const [standaloneScreen, setStandaloneScreen] = useState<ActiveScreenInfo | undefined>();
	const [standaloneTrail, setStandaloneTrail] = useState<LiveTrailPulse | undefined>();
	const [standaloneJump, setStandaloneJump] = useState<InspectJumpRequest | undefined>(
		initialTrail ? { trailId: initialTrail, seq: 1 } : undefined,
	);
	const location = useLocation();
	const navigate = useNavigate();
	const [target, setTarget] = useState<DesignTarget | undefined>();
	// Settings for a part on the page open in a popover beside it (`anchor`); the rest in the panel beside the app.
	const [anchor, setAnchor] = useState<HTMLElement | undefined>();
	const [panelOpen, setPanelOpen] = useState(false);
	const q = useAppRuntime(ws, app, preview, previewAs);
	const runtime = q.data;
	const slug = runtime?.app.slug ?? app;
	const canDesign = preview && Boolean(runtime?.canBuild);
	const designing = canDesign && designOn && !previewAs;
	const inspecting = canDesign && inspectOn;
	const saveDefinition = useSaveDefinition(ws, slug, 'page');
	const saveAppDefinition = useSaveDefinition(ws, slug, 'app');
	// Refresh only the app's preview queries (and non-mutating draft definitions) in place so open tools like Theme
	// and the user's current screen/filters/scroll state survive live assistant builds without flashing.
	const refreshPreview = useCallback(() => {
		void qc.invalidateQueries({ queryKey: [`preview:${ws}:${slug}`] });
		if (app && app !== slug) void qc.invalidateQueries({ queryKey: [`preview:${ws}:${app}`] });
		void qc.invalidateQueries({
			queryKey: [`draft:${ws}`],
			predicate: (query) => qc.isMutating({ mutationKey: query.queryKey }) === 0,
		});
	}, [qc, ws, slug, app]);
	const select = useCallback((t: DesignTarget | undefined, at?: HTMLElement) => {
		setTarget(t);
		setAnchor(t ? at : undefined);
		if (t && !at) setPanelOpen(true);
	}, []);
	const design = useMemo(
		() =>
			designing
				? {
						target,
						select,
						savePage: (page: string, layout: GridLayout) => saveDefinition<PageDef>(page, { layout }),
					}
				: undefined,
		[designing, target, select, saveDefinition],
	);
	const source = useMemo(
		() =>
			runtime
				? preview
					? previewSource(ws, runtime.app.slug, previewAs)
					: appSource(ws, runtime.app.slug)
				: undefined,
		[runtime, preview, ws, previewAs],
	);
	// Share from inside the app (§11.6.3): the published app, for someone signed in. The server says what they may give.
	const share = useMemo<ShareAdapter | undefined>(() => {
		if (preview || visitor || !runtime || runtime.visitor) return undefined;
		const w = encodeURIComponent(ws);
		const a = encodeURIComponent(app);
		const base = `/api/w/${w}/apps/${a}/v1/_share`;
		const adminBase = `/api/admin/v1/w/${w}/apps/${a}`;
		return {
			context: () => api.get<ShareContext>(base),
			send: (input) => api.post<{ results: ShareOutcome[] }>(base, input),
			...(runtime.canBuild
				? {
						manage: {
							people: () => api.get(`${adminBase}/people`),
							requests: () => api.get(`${adminBase}/access-requests`),
							setLevel: (id, level) => api.patch(`${adminBase}/people/${encodeURIComponent(id)}`, { level }),
							remove: (id) => api.delete(`${adminBase}/people/${encodeURIComponent(id)}`),
							decide: (id, approve) => api.post(`${adminBase}/access-requests/${encodeURIComponent(id)}`, { approve }),
							removeRecord: (id) => api.delete(`${adminBase}/record-grants/${encodeURIComponent(id)}`),
						},
					}
				: {}),
		};
	}, [preview, visitor, runtime, ws, app]);
	// Request higher access from disabled controls inside the app: real requests for signed-in non-builders on
	// published apps, and an interactive preview simulation when a builder uses "Preview as" a non-builder role.
	const requestAccess = useMemo<AccessRequestAdapter | undefined>(() => {
		if (!runtime || visitor || runtime.visitor) return undefined;
		if (preview) {
			if (!previewAs || runtime.previewAsBuilder) return undefined;
			const levels =
				runtime.appRoles && runtime.appRoles.length > 0
					? runtime.appRoles.map((r) => ({ value: `role:${r.name}`, label: r.label, guests: true }))
					: [
							{ value: 'view', label: 'Can view', guests: true },
							{ value: 'edit', label: 'Can edit', guests: false },
						];
			return {
				preview: true,
				context: async () => ({
					app: runtime.app.name,
					workspace: ws,
					requested: false,
					levels,
				}),
				send: async () => undefined,
			};
		}
		if (runtime.canBuild) return undefined;
		const url = `/api/access-requests/${encodeURIComponent(ws)}/${encodeURIComponent(runtime.app.slug)}`;
		return {
			context: () => api.get<AccessRequestContext>(url),
			send: (input) => api.post(url, input).then(() => undefined),
		};
	}, [preview, previewAs, visitor, runtime, ws]);
	// The bell (§11.6.7): anyone signed in, members and guests; not in the preview.
	const notifications = useMemo(
		() => (!preview && runtime?.signedIn ? notificationsAdapter(ws) : undefined),
		[preview, runtime, ws],
	);
	const inspectAdapter = useMemo(
		() =>
			inspecting
				? inBuildFrame
					? {
							open: (ref: string, label: string) =>
								window.parent.postMessage({ type: PREVIEW_INSPECT, ref, label }, window.location.origin),
							openTrail: (trailId: string) =>
								window.parent.postMessage({ type: PREVIEW_INSPECT, trailId }, window.location.origin),
						}
					: {
							open: (ref: string, label: string) =>
								setStandaloneJump((prev) => ({ ref, label, seq: (prev?.seq ?? 0) + 1 })),
							openTrail: (trailId: string) => setStandaloneJump((prev) => ({ trailId, seq: (prev?.seq ?? 0) + 1 })),
						}
				: undefined,
		[inspecting],
	);

	// Forward live write trails (`sharable-trail`, excluding GET reads) to the 3D Inspect world.
	useEffect(() => {
		if (!preview) return;
		return api.onTrail((e) => {
			if (e.method === 'GET') return;
			const pulse: LiveTrailPulse = { id: e.id, ok: e.ok, message: e.message, at: Date.now() };
			if (inBuildFrame) window.parent.postMessage({ type: PREVIEW_TRAIL, trail: pulse }, window.location.origin);
			else setStandaloneTrail(pulse);
		});
	}, [preview]);

	// Report which screen is open and where inspectable components sit so 3D pipes anchor to them.
	useEffect(() => {
		if (!preview || !runtime) return;
		const rootPrefix = `/w/${ws}/p/${app}`;
		const rel = location.pathname.startsWith(rootPrefix) ? location.pathname.slice(rootPrefix.length) : '';
		let ref: string | undefined;
		let label: string | undefined;
		const pg = /^\/pg\/([^/]+)/.exec(rel)?.[1];
		const vw = /^\/v\/([^/]+)/.exec(rel)?.[1];
		const rcNew = /^\/r\/([^/]+)\/new/.exec(rel)?.[1];
		const rcDetail = /^\/r\/([^/]+)\/([^/]+)/.exec(rel);
		if (pg) {
			ref = `page:${pg}`;
			label = runtime.pages[pg]?.label ?? pg;
		} else if (vw) {
			ref = `view:${vw}`;
			label = runtime.views[vw]?.view.label ?? vw;
		} else if (rcNew) {
			const fv = Object.values(runtime.views).find((v) => v.view.kind === 'form' && v.recordType.name === rcNew);
			ref = fv ? `view:${fv.view.name}` : `recordType:${rcNew}`;
			label = fv?.view.label ?? runtime.recordTypes[rcNew]?.label ?? rcNew;
		} else if (rcDetail) {
			const rtName = rcDetail[1];
			const dv = Object.values(runtime.views).find((v) => v.view.kind === 'detail' && v.recordType.name === rtName);
			ref = dv ? `view:${dv.view.name}` : `recordType:${rtName}`;
			label = dv?.view.label ?? runtime.recordTypes[rtName]?.label ?? rtName;
		} else if (runtime.app.home && runtime.pages[runtime.app.home]) {
			ref = `page:${runtime.app.home}`;
			label = runtime.pages[runtime.app.home].label;
		} else {
			const firstPage = Object.values(runtime.pages)[0];
			const firstView = Object.values(runtime.views).find((v) => v.view.kind === 'list');
			if (firstPage) {
				ref = `page:${firstPage.name}`;
				label = firstPage.label;
			} else if (firstView) {
				ref = `view:${firstView.view.name}`;
				label = firstView.view.label;
			}
		}
		let lastJson = '';
		let raf = 0;
		const send = () => {
			const w = document.documentElement.clientWidth || window.innerWidth || 1;
			const h = document.documentElement.clientHeight || window.innerHeight || 1;
			const mainEl = document.getElementById('main');
			const mainRect = mainEl?.getBoundingClientRect();
			const anchors: Record<string, { x: number; y: number }> = {};
			for (const el of document.querySelectorAll<HTMLElement>('[data-inspect-ref]')) {
				const k = el.dataset.inspectRef;
				if (!k) continue;
				const r = el.getBoundingClientRect();
				if (r.width === 0 || r.height === 0) continue;
				anchors[k] = {
					x: Math.max(0.05, Math.min(0.95, (r.left + r.width / 2) / w)),
					y: Math.max(0.05, Math.min(0.95, (r.top + r.height / 2) / h)),
				};
			}
			const hotspots: NonNullable<ActiveScreenInfo['hotspots']> = [];
			let hi = 0;
			for (const el of document.querySelectorAll<HTMLElement>('[data-inspect-action]')) {
				const idx = hi++;
				const blockRef = el.dataset.inspectAction;
				if (!blockRef) continue;
				const r = el.getBoundingClientRect();
				if (r.width < 8 || r.height < 8) continue;
				const inMain = Boolean(mainEl && mainRect && mainEl.contains(el));
				const clipTop = inMain && mainRect ? Math.max(0, mainRect.top) : 0;
				const clipBottom = inMain && mainRect ? Math.min(h, mainRect.bottom) : h;
				const clipLeft = inMain && mainRect ? Math.max(0, mainRect.left) : 0;
				const clipRight = inMain && mainRect ? Math.min(w, mainRect.right) : w;
				const top = Math.max(clipTop, r.top);
				const bottom = Math.min(clipBottom, r.bottom);
				const left = Math.max(clipLeft, r.left);
				const right = Math.min(clipRight, r.right);
				if (right - left < 8 || bottom - top < 8) continue;
				const x = Math.max(0, Math.min(1, left / w));
				const y = Math.max(0, Math.min(1, top / h));
				const rw = Math.max(0.02, Math.min(1 - x, (right - left) / w));
				const rh = Math.max(0.02, Math.min(1 - y, (bottom - top) / h));
				const focusRaw = el.dataset.inspectFocus;
				const focus =
					focusRaw === 'submit-button' || focusRaw === 'action' || focusRaw === 'component' || focusRaw === 'view'
						? focusRaw
						: undefined;
				hotspots.push({
					id: `${blockRef}:${idx}`,
					blockRef,
					label: el.dataset.inspectLabel || el.textContent?.trim() || blockRef,
					role: el.dataset.inspectRole || 'Button',
					focus,
					rect: { x, y, w: rw, h: rh },
				});
			}
			const screen: ActiveScreenInfo = { ref, label, anchors, hotspots };
			const json = JSON.stringify(screen);
			if (json === lastJson) return;
			lastJson = json;
			if (inBuildFrame) window.parent.postMessage({ type: PREVIEW_SCREEN, screen }, window.location.origin);
			else setStandaloneScreen(screen);
		};
		const scheduleSend = () => {
			if (raf) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				send();
			});
		};
		scheduleSend();
		const timer1 = setTimeout(send, 120);
		const timer2 = setTimeout(send, 600);
		const timer3 = setTimeout(send, 1500);
		const onScroll = (e: Event) => {
			if (!inBuildFrame && e.target instanceof Element && e.target.id !== 'main' && !e.target.closest('#main')) return;
			scheduleSend();
		};
		window.addEventListener('resize', scheduleSend);
		window.addEventListener('scroll', onScroll, { capture: true, passive: true });
		let mo: MutationObserver | undefined;
		if (inspecting) {
			mo = new MutationObserver(scheduleSend);
			mo.observe(document.getElementById('main') ?? document.body, { childList: true, subtree: true });
		}
		return () => {
			if (raf) cancelAnimationFrame(raf);
			clearTimeout(timer1);
			clearTimeout(timer2);
			clearTimeout(timer3);
			window.removeEventListener('resize', scheduleSend);
			window.removeEventListener('scroll', onScroll, { capture: true });
			mo?.disconnect();
		};
	}, [preview, runtime, ws, app, location.pathname, inspecting]);

	if (q.isPending) return <AppLoading />;
	if (visitor && q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 404)) return <SignIn />;
	// Signed in, and the app isn't for them (yet): they can ask (§11.6.6).
	if (!preview && q.error instanceof ApiError && q.error.status === 404) return <RequestAccess ws={ws} app={app} />;
	if (q.error || !runtime || !source)
		return (
			<AppProblem
				title={previewAs ? "Can't preview the app as them" : "This app can't open"}
				message={q.error?.message}
				action={
					previewAs ? (
						<Button variant="secondary" onClick={() => setPreviewAs(undefined)}>
							Back to my own view
						</Button>
					) : undefined
				}
			/>
		);
	const setDesigning = (on: boolean) => {
		setDesignOn(on);
		if (on) setInspectOn(false);
		if (!on) {
			if (target) setPanelOpen(false);
			select(undefined);
		}
	};
	const setInspecting = (on: boolean) => {
		setInspectOn(on);
		if (on) {
			setDesignOn(false);
			select(undefined);
		}
	};
	const closePopover = () => select(undefined);
	const popover =
		designing && anchor && target ? (
			target.kind === 'block' ? (
				<DesignPopover anchor={anchor} label="Block settings" onClose={closePopover}>
					<BlockPanel
						key={`${target.page}-${target.row}-${target.cell}`}
						ws={ws}
						app={runtime.app.slug}
						page={target.page}
						row={target.row}
						cell={target.cell}
					/>
				</DesignPopover>
			) : target.kind === 'page' ? (
				<DesignPopover anchor={anchor} label="Page settings" onClose={closePopover}>
					<PageSettingsPanel key={target.page} ws={ws} app={runtime.app.slug} page={target.page} />
				</DesignPopover>
			) : target.kind === 'add' ? (
				<DesignPopover anchor={anchor} label="Add to the page" onClose={closePopover}>
					<AddBlockPanel ws={ws} app={runtime.app.slug} page={target.page} onAdded={closePopover} />
				</DesignPopover>
			) : undefined
		) : undefined;
	const trailHref = (trail: string) =>
		inBuildFrame
			? `/w/${ws}/build?app=${runtime.app.slug}&inspect=1&trail=${trail}`
			: `/w/${ws}/p/${runtime.app.slug}?inspect=1&trail=${trail}`;
	const themeOpen = canDesign && !inspecting && panelOpen && (Boolean(anchor) || !target || target.kind === 'look');
	const builder: PreviewState = {
		appLabel: runtime.app.name,
		environment: runtime.environment,
		canDesign,
		canBuild: Boolean(runtime.canBuild),
		designing,
		inspecting,
		panelOpen,
		themeOpen,
		previewAs,
		previewAsLabel: runtime.previewAs,
		roles: runtime.appRoles ?? [],
		members: runtime.members,
	};
	const navigateToBlock = (ref: string) => {
		const root = `/w/${ws}/p/${app}`;
		if (ref.startsWith('page:')) {
			navigate(`${root}/pg/${ref.slice(5)}`);
			return;
		}
		if (ref.startsWith('view:')) {
			const v = runtime.views[ref.slice(5)];
			if (!v) return;
			if (v.view.kind === 'list') navigate(`${root}/v/${v.view.name}`);
			else if (v.view.kind === 'form') navigate(`${root}/r/${v.recordType.name}/new`);
			else {
				const list = Object.values(runtime.views).find(
					(x) => x.view.kind === 'list' && x.recordType.name === v.recordType.name,
				);
				if (list) navigate(`${root}/v/${list.view.name}`);
			}
			return;
		}
		if (ref.startsWith('recordType:')) {
			const rtName = ref.slice(11);
			const list = Object.values(runtime.views).find((x) => x.view.kind === 'list' && x.recordType.name === rtName);
			if (list) navigate(`${root}/v/${list.view.name}`);
		}
	};

	const scrollActiveScreen = (dx: number, dy: number) => {
		const main = document.getElementById('main');
		if (main) {
			let scrolledY = false;
			let scrolledX = false;
			if (dy !== 0 && main.scrollHeight > main.clientHeight + 1) {
				main.scrollTop += dy;
				scrolledY = true;
			}
			if (dx !== 0 && main.scrollWidth > main.clientWidth + 1) {
				main.scrollLeft += dx;
				scrolledX = true;
			}
			if ((dy !== 0 && !scrolledY) || (dx !== 0 && !scrolledX)) {
				for (const child of main.querySelectorAll<HTMLElement>('*')) {
					const style = window.getComputedStyle(child);
					if (
						dy !== 0 &&
						!scrolledY &&
						(style.overflowY === 'auto' || style.overflowY === 'scroll') &&
						child.scrollHeight > child.clientHeight + 1
					) {
						child.scrollTop += dy;
						scrolledY = true;
					}
					if (
						dx !== 0 &&
						!scrolledX &&
						(style.overflowX === 'auto' || style.overflowX === 'scroll') &&
						child.scrollWidth > child.clientWidth + 1
					) {
						child.scrollLeft += dx;
						scrolledX = true;
					}
					if ((dy === 0 || scrolledY) && (dx === 0 || scrolledX)) break;
				}
			}
			if (scrolledY || scrolledX) return;
		}
		window.scrollBy(dx, dy);
	};

	const command = (c: PreviewCommand) => {
		if (c.kind === 'designing') setDesigning(c.on);
		else if (c.kind === 'inspecting') setInspecting(c.on);
		else if (c.kind === 'navigate') navigateToBlock(c.ref);
		else if (c.kind === 'scroll') scrollActiveScreen(c.dx, c.dy);
		else if (c.kind === 'previewAs') setPreviewAs(c.as);
		else if (c.kind === 'rename') saveAppDefinition<AppDef>(slug, { name: c.name });
		else if (c.kind === 'refresh') refreshPreview();
		else if (c.kind === 'panel') {
			setPanelOpen(c.open);
			if (c.open) {
				setInspectOn(false);
				select(undefined);
			}
		}
	};
	const view = (
		<AppRuntimeView
			runtime={runtime}
			source={source}
			root={`/w/${ws}/${preview ? 'p' : 'a'}/${app}`}
			shareRoot={`/w/${ws}/a/${app}`}
			share={share}
			requestAccess={requestAccess}
			notifications={notifications}
			homePath={runtime.visitor ? undefined : `/w/${ws}`}
			design={design}
			inspect={inspectAdapter}
			trailHref={canDesign ? trailHref : undefined}
			framed={preview && !inBuildFrame}
			overlay={popover}
			aside={
				canDesign && !inspecting && panelOpen ? (
					<DesignPanel
						ws={ws}
						app={runtime.app.slug}
						target={anchor ? undefined : target}
						onClose={() => {
							setPanelOpen(false);
							if (!anchor) select(undefined);
						}}
						onPreviewAs={setPreviewAs}
					/>
				) : undefined
			}
		/>
	);
	if (!preview) return view;
	// In the build page's frame, the build page draws the bar: tell it the state, and take its commands.
	if (inBuildFrame)
		return (
			<>
				<FrameBridge state={builder} onCommand={command} />
				{view}
			</>
		);
	// On its own: Sharable's bar on the canvas, and the app in a card below it, as on the build page.
	return (
		<Stack h="100dvh" gap={0} className="sharable-surround">
			<Group px="md" gap="md" wrap="nowrap">
				<WorkspaceLogoLink ws={ws} />
				<BuilderBar ws={ws} app={runtime.app.slug} state={builder} onCommand={command} showTheme />
			</Group>
			<Box px={12} pb={12} style={{ flex: 1, minHeight: 0 }}>
				<Paper withBorder radius={20} h="100%" className="sharable-preview-card" style={{ overflow: 'hidden' }}>
					{inspecting ? (
						<BuildInspectHost
							ws={ws}
							app={runtime.app.slug}
							inspecting={inspecting}
							activeScreen={standaloneScreen}
							latestTrail={standaloneTrail}
							jumpRequest={standaloneJump}
							onNavigateScreen={navigateToBlock}
							onScrollScreen={scrollActiveScreen}
						>
							{view}
						</BuildInspectHost>
					) : (
						view
					)}
				</Paper>
			</Box>
		</Stack>
	);
}

/** Inside the build page's frame (`?frame=build`): the build page draws the builder's bar. */
const inBuildFrame =
	typeof window !== 'undefined' &&
	window.parent !== window &&
	new URLSearchParams(window.location.search).get('frame') === 'build';

/** Tells the build page around the frame what the bar shows, and does what the builder chose there. */
function FrameBridge({ state, onCommand }: { state: PreviewState; onCommand: (c: PreviewCommand) => void }) {
	const json = JSON.stringify(state);
	useEffect(() => {
		window.parent.postMessage({ type: PREVIEW_STATE, state: JSON.parse(json) }, window.location.origin);
	}, [json]);
	const latest = useRef(onCommand);
	latest.current = onCommand;
	useEffect(() => {
		const on = (e: MessageEvent) => {
			if (e.origin !== window.location.origin || e.source !== window.parent) return;
			if (e.data?.type === PREVIEW_COMMAND) latest.current(e.data.command as PreviewCommand);
		};
		window.addEventListener('message', on);
		return () => window.removeEventListener('message', on);
	}, []);
	return null;
}
