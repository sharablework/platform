// biome-ignore-all lint/a11y/noStaticElementInteractions: 3D CAD canvas; HUD and keyboard Esc provide accessible navigation
// biome-ignore-all lint/a11y/useKeyWithClickEvents: as above
/**
 * Unified 3D Spatial Inspect World: one continuous 3D camera space linking the live end-user app and its multi-floor
 * architecture (`Screens & Summaries → Engine Room → Data Storage → External Systems`).
 *
 * - Turning Inspect ON (or clicking "Back to 3D" / "Play in 3D") smoothly leans the live screen back in 3D space
 *   and lands it onto Floor 1 while neighbouring screens and Floors 2–4 emerge beneath it.
 * - Clicking the live screen on Floor 1 (or turning Inspect OFF) smoothly flies that screen forward off the stack
 *   until it fills the viewport 1:1, then hands off seamlessly to native sharp rendering.
 * - Clicking any floor zooms face-forward onto that floor (while gently spreading the other floors so all remain
 *   visible and directly clickable); clicking empty canvas or pressing Esc zooms back out to the full overview.
 * - Only real captured data flows (write transactions) appear as curved port-to-port flow lines passing visibly
 *   through each block; clicking any flow line or dot plays that transaction step-by-step.
 */

import type {
	Machine,
	MachineActivity,
	MachineBlock,
	TrailDetail,
	TrailSummary,
	TrailWindow,
} from '@sharablework/metadata';
import { Button, Chip, cn, Text, useReducedMotion, useTheme } from '@sharablework/ui';
import {
	IconAlertTriangle,
	IconArrowDownRight,
	IconArrowLeft,
	IconArrowUpRight,
	IconBooks,
	IconMinus,
	IconPlus,
	IconSettings,
	IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	type ArchDependencyGraph,
	type ArchFloorId,
	type ArchNode,
	blockFloor,
	buildArchitecture,
	dependenciesOfArch,
	isWriteTrail,
	resolveArchNode,
	resolveHotspotTarget,
	type TransactionHop,
	transactionPath,
} from './architecture.ts';
import { InspectHud } from './InspectHud.tsx';
import { BlockIcon } from './icons.tsx';
import { KIND_WORDS } from './kinds.ts';
import { findBlock, neighboursOf, operationWords } from './layout.ts';

export interface MachineApi {
	machine(): Promise<Machine>;
	activity(window: TrailWindow): Promise<MachineActivity>;
	trails(f: {
		window: TrailWindow;
		outcome?: 'stopped';
		block?: string;
		q?: string;
	}): Promise<{ items: TrailSummary[] }>;
	trail(id: string): Promise<TrailDetail>;
}

export type InspectViewMode = 'in-room' | 'building' | 'screens' | 'engine' | 'vaults' | 'external';
type FocusMode = 'building' | 'screens' | 'engine' | 'vaults' | 'external';
type FlightPhase = 'flat' | 'to-3d' | 'in-3d' | 'to-flat';

/** Interactive data-flow button/action/component inside the live app screen on Floor 1. */
export interface ScreenHotspot {
	id: string;
	blockRef: string;
	label: string;
	role: string;
	focus?: 'submit-button' | 'action' | 'component' | 'view';
	/** Normalized 0..1 rectangle inside the live viewport. */
	rect: { x: number; y: number; w: number; h: number };
}

export interface InspectEditorOptions {
	node?: ArchNode;
	focus?: ScreenHotspot['focus'];
	focusLabel?: string;
	onOpenBlock?: (ref: string) => void;
}

export interface ActiveScreenInfo {
	ref?: string;
	label?: string;
	/** Normalized (0..1) center points of `[data-inspect-ref]` elements inside the live app iframe. */
	anchors?: Record<string, { x: number; y: number }>;
	/** Normalized rectangles of interactive buttons/actions/components inside the live screen. */
	hotspots?: ScreenHotspot[];
}

export interface LiveTrailPulse {
	id: string;
	ok: boolean;
	message?: string;
	at: number;
}

export interface InspectJumpRequest {
	ref?: string;
	label?: string;
	trailId?: string;
	seq: number;
}

interface Cam {
	rx: number;
	rz: number;
	scale: number;
	tx: number;
	ty: number;
	tz: number;
}

interface CapturedSegment {
	from: string;
	to: string;
	trail: TrailSummary;
	trailIds: Set<string>;
	failed: boolean;
}

interface CapturedChain {
	trail: TrailSummary;
	nodeIds: string[];
	failed: boolean;
}

interface Pt {
	x: number;
	y: number;
}

interface NodeAnchors {
	top: Pt;
	bottom: Pt;
	left: Pt;
	right: Pt;
	center: Pt;
	inList: boolean;
}

type PortDir = 'down' | 'up' | 'left' | 'right';

interface CubicCurve {
	p0: Pt;
	c1: Pt;
	c2: Pt;
	p3: Pt;
	d: string;
}

const FLOOR_RANK: Record<ArchFloorId, number> = {
	screens: 1,
	engine: 2,
	vaults: 3,
	external: 4,
};

function readPort(el: HTMLElement, name: 'top' | 'bottom' | 'left' | 'right', vr: DOMRect, fallback: Pt): Pt {
	const p = el.querySelector<HTMLElement>(`:scope > [data-port="${name}"]`);
	if (!p) return fallback;
	const r = p.getBoundingClientRect();
	return { x: r.left + r.width / 2 - vr.left, y: r.top + r.height / 2 - vr.top };
}

function inBounds(pt: Pt, vr: DOMRect): boolean {
	return pt.x >= -2 && pt.y >= -2 && pt.x <= vr.width + 2 && pt.y <= vr.height + 2;
}

function pickSegmentPorts(
	a: NodeAnchors,
	b: NodeAnchors,
	floorA: ArchFloorId,
	floorB: ArchFloorId,
): { start: Pt; end: Pt; startDir: PortDir; endDir: PortDir } {
	const fa = FLOOR_RANK[floorA];
	const fb = FLOOR_RANK[floorB];
	if (fb > fa) {
		// Floor 1's right-hand screen list is tightly stacked vertically: exit from the left accent edge when the target
		// sits to the left so the port belongs unmistakably to that specific screen row.
		if (a.inList && b.top.x < a.left.x + 24) {
			return { start: a.left, end: b.top, startDir: 'left', endDir: 'down' };
		}
		return { start: a.bottom, end: b.top, startDir: 'down', endDir: 'down' };
	}
	if (fb < fa) {
		// Floor 1's right-hand screen list is tightly stacked vertically: arrive cleanly on the left accent edge
		// when coming up from the left so the arrowhead belongs unmistakably to that specific screen row.
		if (b.inList && a.top.x < b.left.x + 24) {
			return { start: a.top, end: b.left, startDir: 'up', endDir: 'right' };
		}
		return { start: a.top, end: b.bottom, startDir: 'up', endDir: 'up' };
	}
	const dx = b.center.x - a.center.x;
	const dy = b.center.y - a.center.y;
	// Same-floor blocks that wrapped onto separate rows connect cleanly top/bottom rather than tight sideways loops.
	if (Math.abs(dy) > Math.abs(dx) * 1.25 && Math.abs(dy) > 28) {
		return dy >= 0
			? { start: a.bottom, end: b.top, startDir: 'down', endDir: 'down' }
			: { start: a.top, end: b.bottom, startDir: 'up', endDir: 'up' };
	}
	if (dx >= 0) {
		return { start: a.right, end: b.left, startDir: 'right', endDir: 'right' };
	}
	return { start: a.left, end: b.right, startDir: 'left', endDir: 'left' };
}

function buildSegmentCurve(start: Pt, end: Pt, startDir: PortDir, endDir: PortDir): CubicCurve {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	let c1: Pt;
	let c2: Pt;
	if (startDir === 'down' && endDir === 'down') {
		const pull = Math.min(Math.max(14, Math.abs(dy) * 0.48), Math.max(0, dy));
		c1 = { x: start.x, y: start.y + pull };
		c2 = { x: end.x, y: end.y - pull };
	} else if (startDir === 'left' && endDir === 'down') {
		c1 = { x: start.x + dx * 0.52, y: start.y };
		c2 = { x: end.x, y: start.y + dy * 0.46 };
	} else if (startDir === 'up' && endDir === 'right') {
		c1 = { x: start.x, y: start.y + dy * 0.56 };
		c2 = { x: start.x + dx * 0.48, y: end.y };
	} else if (startDir === 'up' && endDir === 'up') {
		const pull = Math.min(Math.max(14, Math.abs(dy) * 0.48), Math.max(0, -dy));
		c1 = { x: start.x, y: start.y - pull };
		c2 = { x: end.x, y: end.y + pull };
	} else {
		const midX = (start.x + end.x) / 2;
		c1 = { x: midX, y: start.y };
		c2 = { x: midX, y: end.y };
	}
	const d = `M${start.x.toFixed(1)},${start.y.toFixed(1)} C${c1.x.toFixed(1)},${c1.y.toFixed(1)} ${c2.x.toFixed(1)},${c2.y.toFixed(1)} ${end.x.toFixed(1)},${end.y.toFixed(1)}`;
	return { p0: start, c1, c2, p3: end, d };
}

function cubicAt(c: CubicCurve, t: number): Pt {
	const o = 1 - t;
	return {
		x: o * o * o * c.p0.x + 3 * o * o * t * c.c1.x + 3 * o * t * t * c.c2.x + t * t * t * c.p3.x,
		y: o * o * o * c.p0.y + 3 * o * o * t * c.c1.y + 3 * o * t * t * c.c2.y + t * t * t * c.p3.y,
	};
}

/** Small crisp directional arrowhead tucked just ahead of the entry port socket. */
function entryChevronPath(end: Pt, dir: PortDir): string {
	const tipOff = 4.5;
	const back = 5.2;
	const wing = 3.8;
	if (dir === 'down') {
		const ty = end.y - tipOff;
		return `M${(end.x - wing).toFixed(1)},${(ty - back).toFixed(1)} L${end.x.toFixed(1)},${ty.toFixed(1)} L${(end.x + wing).toFixed(1)},${(ty - back).toFixed(1)}`;
	}
	if (dir === 'up') {
		const ty = end.y + tipOff;
		return `M${(end.x - wing).toFixed(1)},${(ty + back).toFixed(1)} L${end.x.toFixed(1)},${ty.toFixed(1)} L${(end.x + wing).toFixed(1)},${(ty + back).toFixed(1)}`;
	}
	if (dir === 'right') {
		const tx = end.x - tipOff;
		return `M${(tx - back).toFixed(1)},${(end.y - wing).toFixed(1)} L${tx.toFixed(1)},${end.y.toFixed(1)} L${(tx - back).toFixed(1)},${(end.y + wing).toFixed(1)}`;
	}
	const tx = end.x + tipOff;
	return `M${(tx + back).toFixed(1)},${(end.y - wing).toFixed(1)} L${tx.toFixed(1)},${end.y.toFixed(1)} L${(tx + back).toFixed(1)},${(end.y + wing).toFixed(1)}`;
}

/** Zero-size edge anchors projected cleanly by the browser's 3D CSS matrix so flow ports sit exact on tilted edges. */
function NodePorts() {
	return (
		<>
			<span data-port="top" aria-hidden="true" className="pointer-events-none absolute top-0 left-1/2 size-0" />
			<span data-port="bottom" aria-hidden="true" className="pointer-events-none absolute bottom-0 left-1/2 size-0" />
			<span data-port="left" aria-hidden="true" className="pointer-events-none absolute top-1/2 left-0 size-0" />
			<span data-port="right" aria-hidden="true" className="pointer-events-none absolute top-1/2 right-0 size-0" />
		</>
	);
}

interface ConfigViewState {
	blockRef: string;
	nodeId?: string;
	focus?: ScreenHotspot['focus'];
	focusLabel?: string;
}

const MIN_SCALE = 0.45;
const MAX_SCALE = 2.4;
const HUD_DEFAULT_W = 320;
const HUD_MIN_W = 260;
const HUD_MAX_W = 640;

const FLOOR_LABEL: Record<ArchFloorId, string> = {
	screens: 'Floor 1 · Screens & Summaries',
	engine: 'Floor 2 · Engine Room',
	vaults: 'Floor 3 · Data Storage',
	external: 'Floor 4 · External Systems',
};

const FLOOR_SHORT_LABEL: Record<ArchFloorId, string> = {
	screens: 'Floor 1 · Screens',
	engine: 'Floor 2 · Engine Room',
	vaults: 'Floor 3 · Data Storage',
	external: 'Floor 4 · External',
};

/** Blocks whose Studio editor opens with its own tinted Floor 2 identity card at the top of the modal body. */
function hasHeroIdentityCard(block: MachineBlock): boolean {
	return (
		block.kind === 'action' ||
		block.kind === 'automation' ||
		block.kind === 'endpoint' ||
		block.kind === 'component' ||
		block.kind === 'dataRule'
	);
}

/** Physical geometry of the multi-floor building (fixed so the structure stays rigid during camera flights). */
const BOARD_W = 580;
const BOARD_PAD = 12;
const SLOT_W = 342;
const FL0_DX = -14;
const FL0_DY = -20;
const FL1_DY = 4;
const FL2_DX = 14;
const FL2_DY = 28;
const FL3_DX = 28;
const FL3_DY = 52;
const Z_FLOOR_1 = 220;
const Z_FLOOR_2 = 0;
const Z_FLOOR_3 = -150;
const Z_FLOOR_4 = -300;
/** Center of the live screen slot in `scene` coordinates (for pixel-exact flat ↔ 3D camera flights). */
const SLOT_CX = BOARD_PAD + SLOT_W / 2 - BOARD_W / 2 + FL0_DX; // -121
const SLOT_CY = FL0_DY; // -20

const FLIGHT_OUT_MS = 700;
const FLIGHT_IN_MS = 620;
const LIVE_OPEN_MS = 400;
const LIVE_CLOSE_MS = 420;
const LIVE_HEADER_H = 40;
const LIVE_PAD_Y = 20;
const ZOOM_PAD = 32;
const EASE = 'cubic-bezier(.22,.82,.22,1)';

const PRESETS: Record<FocusMode, Cam> = {
	building: { rx: 42, rz: -14, scale: 1.06, tx: 0, ty: 34, tz: 0 },
	screens: { rx: 15, rz: -5, scale: 1.08, tx: 14, ty: -36, tz: -Z_FLOOR_1 },
	engine: { rx: 15, rz: -5, scale: 1.12, tx: 0, ty: 12, tz: -Z_FLOOR_2 },
	vaults: { rx: 15, rz: -5, scale: 1.12, tx: -14, ty: 75, tz: -Z_FLOOR_3 },
	external: { rx: 15, rz: -5, scale: 1.06, tx: -12, ty: 82, tz: -Z_FLOOR_4 },
};

/** Exact camera that puts Floor 1's live screen slot 1:1 on the viewport (or inside the `ZOOM_PAD` buffer) at 0° tilt. */
function flatCameraFor(vp: { w: number; h: number }, inset = 0): Cam {
	const targetW = Math.max(320, vp.w - inset * 2);
	const scale = Math.max(0.5, targetW / SLOT_W);
	return {
		rx: 0,
		rz: 0,
		scale,
		tx: -SLOT_CX * scale,
		ty: -SLOT_CY * scale,
		tz: -Z_FLOOR_1,
	};
}

/** Golden Hour sunlit pastel gradient stages for the 4 architectural floors (light & dark). */
const FLOOR_COLORS = {
	screens: {
		light: {
			face: 'linear-gradient(135deg, #f8ebff 0%, #ffeff8 54%, #f4ebff 100%)',
			edge: '#e3c0f0',
			ink: '#6a1e78',
			stripe: '#a8329b',
		},
		dark: {
			face: 'linear-gradient(135deg, #2e153d 0%, #2b1536 54%, #241436 100%)',
			edge: '#5d3175',
			ink: '#eab2fa',
			stripe: '#d98ef5',
		},
	},
	engine: {
		light: {
			face: 'linear-gradient(135deg, #fff3cf 0%, #ffefe0 54%, #ffebf2 100%)',
			edge: '#f0cb83',
			ink: '#7a4800',
			stripe: '#efa020',
		},
		dark: {
			face: 'linear-gradient(135deg, #3a2611 0%, #3d211b 54%, #3a1929 100%)',
			edge: '#704d21',
			ink: '#ffd88f',
			stripe: '#ffc96b',
		},
	},
	vaults: {
		light: {
			face: 'linear-gradient(135deg, #d8fbe8 0%, #e4fcef 60%, #edfef5 100%)',
			edge: '#90e3be',
			ink: '#0d613b',
			stripe: '#1cc47b',
		},
		dark: {
			face: 'linear-gradient(135deg, #0f3324 0%, #123329 58%, #102e26 100%)',
			edge: '#24634b',
			ink: '#80f2c0',
			stripe: '#42e69e',
		},
	},
	external: {
		light: {
			face: 'linear-gradient(135deg, #d8f2ff 0%, #e3f5ff 58%, #ebf2ff 100%)',
			edge: '#8fd7f5',
			ink: '#095b78',
			stripe: '#18b6de',
		},
		dark: {
			face: 'linear-gradient(135deg, #102a3d 0%, #132d42 58%, #152b45 100%)',
			edge: '#245e78',
			ink: '#82e4fc',
			stripe: '#57d8f8',
		},
	},
} as const;

function nodeIconKind(n: ArchNode) {
	if (n.kind === 'rule' || n.kind === 'formula') return 'dataType' as const;
	return n.kind;
}

function escapeXml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function trailShortLabel(t: TrailSummary): string {
	const what = t.recordTitle ? `“${t.recordTitle}”` : 'record';
	return `${operationWords(t.operation)} ${what}`;
}

export function InspectWorld({
	api,
	queryKey,
	inspecting,
	activeScreen,
	latestTrail,
	jumpRequest,
	renderEditor,
	onNavigateScreen,
	onScrollScreen,
	children,
}: {
	api: MachineApi;
	queryKey: readonly unknown[];
	inspecting: boolean;
	activeScreen?: ActiveScreenInfo;
	latestTrail?: LiveTrailPulse;
	jumpRequest?: InspectJumpRequest;
	renderEditor?: (block: MachineBlock, opts?: InspectEditorOptions) => ReactNode;
	/** Called when the user clicks a Screen tile on Floor 1 to switch the live app to that screen. */
	onNavigateScreen?: (ref: string) => void;
	/** Called when the user scrolls inside Floor 1's active live screen so off-screen actions/controls can be reached. */
	onScrollScreen?: (dx: number, dy: number) => void;
	/** The live preview iframe — kept at a fixed DOM position so it never remounts. */
	children: ReactNode;
}) {
	const { scheme } = useTheme();
	const reduced = useReducedMotion();
	const [phase, setPhase] = useState<FlightPhase>(inspecting ? 'in-3d' : 'flat');
	const [viewMode, setViewMode] = useState<InspectViewMode>(inspecting ? 'building' : 'in-room');
	const [cam, setCam] = useState<Cam>(PRESETS.building);
	const [smooth, setSmooth] = useState(true);
	const [selectedId, setSelectedId] = useState<string | undefined>();
	const [hudOpen, setHudOpen] = useState(true);
	const [hudW, setHudW] = useState(HUD_DEFAULT_W);
	const [resizingHud, setResizingHud] = useState(false);
	const [vpSize, setVpSize] = useState({ w: 960, h: 680 });
	const [hoveredHotspot, setHoveredHotspot] = useState<ScreenHotspot | undefined>();
	const [hoveredNodeId, setHoveredNodeId] = useState<string | undefined>();
	const [pinnedNodeId, setPinnedNodeId] = useState<string | undefined>();
	// Full-screen Studio configuration state (2nd click on a 3D block, or clicking a live-view button/action hotspot)
	const [configView, setConfigView] = useState<ConfigViewState | undefined>();
	const [configHistory, setConfigHistory] = useState<ConfigViewState[]>([]);
	const [configShown, setConfigShown] = useState(false);
	const configTimerRef = useRef<{ raf1?: number; raf2?: number; close?: ReturnType<typeof setTimeout> }>({});
	// Zoomed Live View modal state: lifts directly out of Floor 1's exact 3D slot in the shared perspective space
	// and glides back into the exact same 3D coordinates while keeping the background 3D stack stationary.
	const [liveModalPhase, setLiveModalPhase] = useState<'closed' | 'entering' | 'open' | 'closing'>('closed');
	const [iframeFrameMode, setIframeFrameMode] = useState<'viewport' | 'modal'>('viewport');
	const liveModalPhaseRef = useRef(liveModalPhase);
	liveModalPhaseRef.current = liveModalPhase;
	const liveModalOpen = liveModalPhase !== 'closed';
	const liveModalShown = liveModalPhase === 'open';
	const liveModalTimerRef = useRef<{ raf1?: number; raf2?: number; close?: ReturnType<typeof setTimeout> }>({});
	const hudWRef = useRef(hudW);
	hudWRef.current = hudW;
	const hudOpenRef = useRef(hudOpen);
	hudOpenRef.current = hudOpen;

	// Transaction isolation & step-by-step playback state
	const [isolatedTrailId, setIsolatedTrailId] = useState<string | undefined>();
	const [hopIndex, setHopIndex] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [cameraFollow, setCameraFollow] = useState(true);
	const hopStartedRef = useRef(performance.now());

	const viewportRef = useRef<HTMLDivElement>(null);
	const fl0Ref = useRef<HTMLDivElement>(null);
	const fl1Ref = useRef<HTMLDivElement>(null);
	const fl2Ref = useRef<HTMLDivElement>(null);
	const fl3Ref = useRef<HTMLDivElement>(null);
	const liveSlotRef = useRef<HTMLDivElement>(null);
	const scrollListRef = useRef<HTMLDivElement>(null);
	const pipesRef = useRef<SVGSVGElement>(null);
	const hoveredTrailIdRef = useRef<string | undefined>(undefined);
	const dragRef = useRef<{ x: number; y: number; rx: number; rz: number; moved: boolean } | null>(null);
	const trailClickRef = useRef<{ id: string; x: number; y: number } | null>(null);
	const [dragging, setDragging] = useState(false);
	const [boardHeights, setBoardHeights] = useState({ h1: 260, h2: 120, h3: 110, h4: 96 });
	const hasFloor4Ref = useRef(false);
	const flightTimers = useRef<{ raf1?: number; raf2?: number; settle?: ReturnType<typeof setTimeout> }>({});
	const phaseRef = useRef(phase);
	phaseRef.current = phase;
	const vpSizeRef = useRef(vpSize);
	vpSizeRef.current = vpSize;
	const heightsRef = useRef(boardHeights);
	heightsRef.current = boardHeights;
	const last3DCamRef = useRef<Cam>(PRESETS.building);
	if (phase === 'in-3d') last3DCamRef.current = cam;

	const clearFlight = useCallback(() => {
		if (flightTimers.current.raf1) cancelAnimationFrame(flightTimers.current.raf1);
		if (flightTimers.current.raf2) cancelAnimationFrame(flightTimers.current.raf2);
		if (flightTimers.current.settle) clearTimeout(flightTimers.current.settle);
		flightTimers.current = {};
	}, []);

	const clearConfigTimers = useCallback(() => {
		if (configTimerRef.current.raf1) cancelAnimationFrame(configTimerRef.current.raf1);
		if (configTimerRef.current.raf2) cancelAnimationFrame(configTimerRef.current.raf2);
		if (configTimerRef.current.close) clearTimeout(configTimerRef.current.close);
		configTimerRef.current = {};
	}, []);

	const clearLiveModalTimers = useCallback(() => {
		if (liveModalTimerRef.current.raf1) cancelAnimationFrame(liveModalTimerRef.current.raf1);
		if (liveModalTimerRef.current.raf2) cancelAnimationFrame(liveModalTimerRef.current.raf2);
		if (liveModalTimerRef.current.close) clearTimeout(liveModalTimerRef.current.close);
		liveModalTimerRef.current = {};
	}, []);

	useEffect(() => () => clearFlight(), [clearFlight]);
	useEffect(() => () => clearConfigTimers(), [clearConfigTimers]);
	useEffect(() => () => clearLiveModalTimers(), [clearLiveModalTimers]);

	const finishCloseLiveModal = useCallback(() => {
		clearLiveModalTimers();
		setSmooth(false);
		setLiveModalPhase('closed');
	}, [clearLiveModalTimers]);

	const openLiveModal = useCallback(() => {
		clearLiveModalTimers();
		setPlaying(false);
		setHoveredHotspot(undefined);
		setHoveredNodeId(undefined);
		setPinnedNodeId(undefined);
		setIframeFrameMode('modal');

		if (reduced) {
			setLiveModalPhase('open');
			return;
		}
		// Frame 0: mount modal at Floor 1's exact 3D slot coordinates with transition='none' (zero jump/shunt).
		setLiveModalPhase('entering');
		liveModalTimerRef.current.raf1 = requestAnimationFrame(() => {
			liveModalTimerRef.current.raf2 = requestAnimationFrame(() => {
				setLiveModalPhase('open');
			});
		});
	}, [clearLiveModalTimers, reduced]);

	const closeLiveModal = useCallback(() => {
		const cur = liveModalPhaseRef.current;
		if (cur === 'closed' || cur === 'closing') return;
		clearLiveModalTimers();
		if (reduced || cur === 'entering') {
			finishCloseLiveModal();
			return;
		}
		// Glide smoothly back into Floor 1's exact 3D slot; `onTransitionEnd` hands off once settled,
		// with a safety timeout fallback in case the transition event is skipped (e.g. backgrounded tab).
		setLiveModalPhase('closing');
		liveModalTimerRef.current.close = setTimeout(() => {
			finishCloseLiveModal();
		}, LIVE_CLOSE_MS + 80);
	}, [clearLiveModalTimers, finishCloseLiveModal, reduced]);

	const openConfig = useCallback(
		(next: ConfigViewState) => {
			clearConfigTimers();
			setPlaying(false);
			setHoveredHotspot(undefined);
			setHoveredNodeId(undefined);
			setConfigHistory([]);
			setConfigView(next);
			if (reduced) {
				setConfigShown(true);
				return;
			}
			setConfigShown(false);
			configTimerRef.current.raf1 = requestAnimationFrame(() => {
				configTimerRef.current.raf2 = requestAnimationFrame(() => {
					setConfigShown(true);
				});
			});
		},
		[clearConfigTimers, reduced],
	);

	/** Jump to another block from inside an already-open configuration modal without flashing/re-tilting. */
	const navigateConfig = useCallback(
		(next: ConfigViewState) => {
			clearConfigTimers();
			setConfigView((prev) => {
				if (prev && prev.blockRef !== next.blockRef) {
					setConfigHistory((hist) => [...hist, prev]);
				}
				return next;
			});
			setConfigShown(true);
		},
		[clearConfigTimers],
	);

	const stepBackConfig = useCallback(() => {
		setConfigHistory((hist) => {
			const prev = hist.at(-1);
			if (!prev) return hist;
			setConfigView(prev);
			return hist.slice(0, -1);
		});
	}, []);

	const closeConfig = useCallback(() => {
		clearConfigTimers();
		setConfigHistory([]);
		if (reduced) {
			setConfigShown(false);
			setConfigView(undefined);
			return;
		}
		setConfigShown(false);
		configTimerRef.current.close = setTimeout(() => {
			setConfigView(undefined);
		}, 340);
	}, [clearConfigTimers, reduced]);

	// Measure the constant-width viewport so flat ↔ 3D camera flights align pixel-for-pixel.
	useEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const measure = () => {
			const w = el.clientWidth;
			const h = el.clientHeight;
			if (w > 0 && h > 0) setVpSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const presetFor = useCallback((mode: FocusMode, withHud: boolean, customHudW?: number): Cam => {
		const base = PRESETS[mode];
		const { w, h } = vpSizeRef.current;
		const { h1, h2, h3, h4 } = heightsRef.current;
		const hasF4 = hasFloor4Ref.current;
		const panelW = customHudW ?? hudWRef.current;
		const hudTakesSpace = withHud && w > 640;
		const openW = hudTakesSpace ? Math.max(320, w - panelW) : w;
		const shiftX = hudTakesSpace ? -Math.round(panelW / 2) : 0;

		if (mode === 'building') {
			// Fit all floors generously inside the open canvas without clipping even when Floor 2 has multiple rows or Floor 4 is present.
			const estH = Math.max(520, (h1 + h2 + h3 + (hasF4 ? h4 + 44 : 0)) * 0.85 + 88);
			const fit = Math.min((openW * 0.86) / 660, (h * 0.86) / estH);
			const scale = Math.max(0.64, Math.min(1.24, fit));
			const buildingTy = hasF4 ? -6 : base.ty;
			return { ...base, scale, tx: shiftX, ty: Math.round(buildingTy * (scale / base.scale)) };
		}

		// Face-forward single-layer focus: zoom cleanly onto that floor with comfortable horizontal margin so Floor 1 never clips.
		const fit = Math.min((openW * 0.82) / 620, (h * (mode === 'screens' ? 0.58 : 0.52)) / 280);
		const scale = Math.max(0.76, Math.min(1.14, fit));
		return {
			...base,
			scale,
			tx: Math.round(shiftX + base.tx * scale),
			ty: Math.round(base.ty * scale),
		};
	}, []);

	const handleHudResizeStart = useCallback((e: React.PointerEvent<HTMLElement>) => {
		e.preventDefault();
		e.stopPropagation();
		const startX = e.clientX;
		const startW = hudWRef.current;
		setResizingHud(true);
		setSmooth(false);
		const onMove = (ev: PointerEvent) => {
			const maxW = Math.min(HUD_MAX_W, Math.max(HUD_MIN_W, vpSizeRef.current.w - 320));
			const next = Math.max(HUD_MIN_W, Math.min(maxW, Math.round(startW + (startX - ev.clientX))));
			if (next === hudWRef.current) return;
			const delta = next - hudWRef.current;
			hudWRef.current = next;
			setHudW(next);
			setCam((c) => ({ ...c, tx: Math.round(c.tx - delta / 2) }));
		};
		const onUp = () => {
			setResizingHud(false);
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
	}, []);

	const resetHudWidth = useCallback(() => {
		const delta = HUD_DEFAULT_W - hudWRef.current;
		hudWRef.current = HUD_DEFAULT_W;
		setHudW(HUD_DEFAULT_W);
		setSmooth(true);
		setCam((c) => ({ ...c, tx: Math.round(c.tx - delta / 2) }));
	}, []);

	/** Smooth 3D flight from the flat live screen → tilting back and landing onto the 3D stack! */
	const flyTo3D = useCallback(
		(target: FocusMode, openHud?: boolean, startInset = 0) => {
			clearFlight();
			const withHud = openHud ?? hudOpenRef.current;
			if (openHud !== undefined) {
				hudOpenRef.current = openHud;
				setHudOpen(openHud);
			}
			setViewMode(target);
			if (phaseRef.current === 'in-3d' || reduced) {
				setSmooth(!reduced);
				setPhase('in-3d');
				setCam(presetFor(target, withHud));
				return;
			}
			// Frame 0: enter 3D scene at the EXACT flat fullscreen (or buffered) camera (zero visual jump).
			setIframeFrameMode('viewport');
			setSmooth(false);
			setPhase('to-3d');
			setCam(flatCameraFor(vpSizeRef.current, startInset));
			// Frame 2: animate smoothly into the 3D building pose!
			flightTimers.current.raf1 = requestAnimationFrame(() => {
				flightTimers.current.raf2 = requestAnimationFrame(() => {
					setSmooth(true);
					setPhase('in-3d');
					setCam(presetFor(target, withHud));
				});
			});
		},
		[clearFlight, presetFor, reduced],
	);

	/** Smooth 3D flight from the 3D stack → lifting off and expanding forward to the live view (with optional buffer)! */
	const flyToFlat = useCallback(
		(inset = 0) => {
			clearFlight();
			setViewMode('in-room');
			if (phaseRef.current === 'flat' || reduced) {
				setSmooth(false);
				setPhase('flat');
				return;
			}
			setSmooth(true);
			setPhase('to-flat');
			setCam(flatCameraFor(vpSizeRef.current, inset));
			flightTimers.current.settle = setTimeout(() => {
				setSmooth(false);
				setPhase('flat');
			}, FLIGHT_IN_MS + 30);
		},
		[clearFlight, reduced],
	);

	// Flipping Inspect ON smoothly leans the live app back onto the 3D stack; flipping OFF smoothly glides it forward!
	const prevInspecting = useRef(inspecting);
	useEffect(() => {
		if (inspecting === prevInspecting.current) return;
		prevInspecting.current = inspecting;
		if (inspecting) {
			flyTo3D('building', true, 0);
		} else {
			setIsolatedTrailId(undefined);
			setHoveredNodeId(undefined);
			setPinnedNodeId(undefined);
			setPlaying(false);
			setConfigShown(false);
			setConfigHistory([]);
			setConfigView(undefined);
			clearLiveModalTimers();
			setLiveModalPhase('closed');
			setIframeFrameMode('viewport');
			flyToFlat(0);
		}
	}, [inspecting, flyTo3D, flyToFlat, clearLiveModalTimers]);

	// Keep queries active while inspecting or mid-flight back to flat.
	const active3DData = inspecting || phase !== 'flat';
	const machineQuery = useQuery({
		queryKey: [...queryKey, 'machine', latestTrail?.id ?? ''],
		queryFn: () => api.machine(),
		enabled: active3DData,
		placeholderData: keepPreviousData,
	});
	const activityQuery = useQuery({
		queryKey: [...queryKey, 'activity', 'day', latestTrail?.id ?? ''],
		queryFn: () => api.activity('day'),
		enabled: active3DData,
		refetchInterval: inspecting ? 15_000 : false,
		placeholderData: keepPreviousData,
	});
	const trailsQuery = useQuery({
		queryKey: [...queryKey, 'trails', 'day', latestTrail?.id ?? ''],
		queryFn: () => api.trails({ window: 'day' }),
		enabled: active3DData,
		refetchInterval: inspecting ? 15_000 : false,
		placeholderData: keepPreviousData,
	});

	// Only write/change transactions (no list/get reads for now).
	const writeTrails = useMemo(() => (trailsQuery.data?.items ?? []).filter(isWriteTrail), [trailsQuery.data?.items]);
	const recentWrites = useMemo(() => writeTrails.slice(0, 12), [writeTrails]);

	const model = useMemo(
		() =>
			machineQuery.data
				? buildArchitecture(machineQuery.data, activityQuery.data, writeTrails, activeScreen?.ref)
				: undefined,
		[machineQuery.data, activityQuery.data, writeTrails, activeScreen?.ref],
	);

	// Fetch exact step-by-step details for recent write flows so "All" mode ONLY shows real captured data flows
	// (and clicking any flow line plays it immediately from cache with zero latency).
	const recentDetailQueries = useQueries({
		queries: recentWrites.map((t) => ({
			queryKey: [...queryKey, 'inspect-trail', t.id],
			queryFn: () => api.trail(t.id),
			enabled: active3DData,
			staleTime: 60_000,
		})),
	});

	const recentDetails = useMemo(
		() => recentDetailQueries.map((q) => q.data).filter((d): d is TrailDetail => Boolean(d)),
		[recentDetailQueries],
	);

	const { capturedSegments, capturedChains, flowingNodeIds } = useMemo(() => {
		if (!model || !recentDetails.length) {
			return {
				capturedSegments: [] as CapturedSegment[],
				capturedChains: [] as CapturedChain[],
				flowingNodeIds: new Set<string>(),
			};
		}
		const segMap = new Map<string, CapturedSegment>();
		const chainKeys = new Set<string>();
		const chains: CapturedChain[] = [];
		const activeNodes = new Set<string>();

		for (const detail of recentDetails) {
			const trailHops = transactionPath(model, detail);
			const chainNodes: string[] = [];
			for (const h of trailHops) {
				if (chainNodes.at(-1) !== h.nodeId) chainNodes.push(h.nodeId);
				if (!h.fromNodeId) continue;
				activeNodes.add(h.fromNodeId);
				activeNodes.add(h.nodeId);
				const key = `${h.fromNodeId}>${h.nodeId}`;
				const existing = segMap.get(key);
				const failed = h.step.outcome === 'stopped' || detail.outcome !== 'ok';
				if (existing) {
					existing.trailIds.add(detail.id);
					if (failed) existing.failed = true;
				} else {
					segMap.set(key, {
						from: h.fromNodeId,
						to: h.nodeId,
						trail: detail,
						trailIds: new Set([detail.id]),
						failed,
					});
				}
			}
			if (chainNodes.length >= 2) {
				const ck = chainNodes.join('>');
				if (!chainKeys.has(ck)) {
					chainKeys.add(ck);
					chains.push({
						trail: detail,
						nodeIds: chainNodes,
						failed: detail.outcome !== 'ok',
					});
				}
			}
		}
		return {
			capturedSegments: [...segMap.values()],
			capturedChains: chains,
			flowingNodeIds: activeNodes,
		};
	}, [model, recentDetails]);

	// Fetch the full step-by-step detail of the isolated transaction (shares cache with `recentDetailQueries`).
	const isolatedTrailQuery = useQuery({
		queryKey: [...queryKey, 'inspect-trail', isolatedTrailId],
		queryFn: () => api.trail(isolatedTrailId ?? ''),
		enabled: active3DData && Boolean(isolatedTrailId),
		staleTime: 60_000,
	});

	const hops: TransactionHop[] = useMemo(
		() => (model && isolatedTrailQuery.data ? transactionPath(model, isolatedTrailQuery.data) : []),
		[model, isolatedTrailQuery.data],
	);

	const isolatedNodeIds = useMemo(() => new Set(hops.map((h) => h.nodeId)), [hops]);

	/** Isolate one transaction in 3D and start playing from Step 1 automatically! */
	const startTransaction = useCallback(
		(trailId: string) => {
			clearLiveModalTimers();
			setLiveModalPhase('closed');
			setHoveredNodeId(undefined);
			setPinnedNodeId(undefined);
			setIsolatedTrailId(trailId);
			setHopIndex(0);
			hopStartedRef.current = performance.now();
			setPlaying(true);
			setCameraFollow(true);
			hudOpenRef.current = true;
			setHudOpen(true);
			if (phaseRef.current !== 'in-3d') flyTo3D('building', true, 0);
			else {
				setSmooth(!reduced);
				setCam(presetFor(viewMode === 'in-room' ? 'building' : viewMode, true));
			}
		},
		[clearLiveModalTimers, flyTo3D, presetFor, reduced, viewMode],
	);

	const exitIsolation = useCallback(() => {
		setIsolatedTrailId(undefined);
		setPlaying(false);
		setHopIndex(0);
		flyTo3D('building');
	}, [flyTo3D]);

	/**
	 * Focus a floor layer face-forward. When following a data flow, also select the matching entry on that floor
	 * in the right-hand transaction log so exploring floors in 3D and stepping the log stay in lockstep.
	 */
	const focusFloor = useCallback(
		(floor: ArchFloorId) => {
			setPlaying(false);
			setCameraFollow(false);
			setHoveredNodeId(undefined);
			setPinnedNodeId(undefined);
			flyTo3D(floor);
			if (isolatedTrailId && hops.length > 0) {
				const current = hops[Math.min(hopIndex, hops.length - 1)];
				if (current?.floor === floor) {
					setSelectedId(current.nodeId);
					return;
				}
				const idx = hops.findIndex((h) => h.floor === floor);
				if (idx >= 0) {
					setHopIndex(idx);
					setSelectedId(hops[idx].nodeId);
				}
			}
		},
		[flyTo3D, isolatedTrailId, hops, hopIndex],
	);

	/**
	 * Select a Floor 2–4 block in 3D space:
	 * - 1st click pins its dependency arrows highlighted and opens Data & Flow in the right pane (staying in full
	 *   overview when clicked from overview so all floors and arrows stay visible while looking around);
	 * - clicking a different block switches the pinned arrows to that block;
	 * - clicking the same pinned block again opens full-screen Studio Configuration!
	 */
	const jumpToNode = useCallback(
		(nodeId: string, autoCamera = true, allowConfigure = false) => {
			if (!model) return;
			const target = model.nodesById[nodeId];
			if (!target) return;
			setPlaying(false);
			setCameraFollow(false);
			const alreadyPinned = !isolatedTrailId
				? pinnedNodeId === target.id
				: selectedId === target.id && (viewMode === target.floor || viewMode === 'building');
			if (allowConfigure && alreadyPinned && renderEditor) {
				openConfig({ blockRef: target.blockRef, nodeId: target.id });
				return;
			}
			const hudWasClosed = !hudOpenRef.current;
			hudOpenRef.current = true;
			setHudOpen(true);
			setSelectedId(target.id);
			if (!isolatedTrailId && target.floor !== 'screens') {
				setPinnedNodeId(target.id);
			}
			if (isolatedTrailId && hops.length > 0) {
				const current = hops[Math.min(hopIndex, hops.length - 1)];
				if (current?.nodeId !== target.id) {
					const idx = hops.findIndex((h) => h.nodeId === target.id);
					if (idx >= 0) setHopIndex(idx);
				}
			}
			if (autoCamera) {
				if (viewMode === 'building') {
					if (hudWasClosed) {
						setSmooth(!reduced);
						setCam(presetFor('building', true));
					}
				} else if (viewMode !== target.floor) {
					flyTo3D(target.floor, true);
				} else if (hudWasClosed) {
					setSmooth(!reduced);
					setCam(presetFor(target.floor, true));
				}
			}
		},
		[
			model,
			pinnedNodeId,
			selectedId,
			viewMode,
			renderEditor,
			openConfig,
			flyTo3D,
			presetFor,
			reduced,
			isolatedTrailId,
			hops,
			hopIndex,
		],
	);

	// When an isolated transaction starts, switch Floor 1's live screen to the screen that actually initiated it.
	const syncedTrailRef = useRef<string | undefined>(undefined);
	useEffect(() => {
		if (!isolatedTrailId || !hops.length || !model) {
			syncedTrailRef.current = undefined;
			return;
		}
		if (syncedTrailRef.current === isolatedTrailId) return;
		const first = hops[0];
		const firstNode = first ? model.nodesById[first.nodeId] : undefined;
		syncedTrailRef.current = isolatedTrailId;
		if (firstNode?.floor === 'screens' && firstNode.id !== model.originId && firstNode.kind !== 'query') {
			onNavigateScreen?.(firstNode.blockRef);
		}
	}, [isolatedTrailId, hops, model, onNavigateScreen]);

	// Synchronize selected node + camera floor whenever `hopIndex` advances during playback or log clicks.
	// Note: intentionally NOT dependent on `viewMode` so manually clicking another floor never fights the user!
	useEffect(() => {
		if (!isolatedTrailId || !hops.length) return;
		const hop = hops[Math.min(hopIndex, hops.length - 1)];
		if (!hop) return;
		hopStartedRef.current = performance.now();
		setSelectedId(hop.nodeId);
		if (cameraFollow && phaseRef.current === 'in-3d') {
			flyTo3D(hop.floor);
		}
	}, [isolatedTrailId, hops, hopIndex, cameraFollow, flyTo3D]);

	// Auto-advance playback steps at a comfortable reading interval (1.8s per step).
	const stepDurationMs = 1800;
	useEffect(() => {
		if (!playing || !isolatedTrailId || !hops.length) return;
		if (hopIndex >= hops.length - 1) {
			setPlaying(false);
			return;
		}
		const timer = setTimeout(() => {
			setHopIndex((i) => Math.min(hops.length - 1, i + 1));
		}, stepDurationMs);
		return () => clearTimeout(timer);
	}, [playing, isolatedTrailId, hops.length, hopIndex, stepDurationMs]);

	// Handle "Inspect" or "See why" clicks originating inside the live preview iframe.
	const lastSeq = useRef(0);
	useEffect(() => {
		if (!jumpRequest || jumpRequest.seq === lastSeq.current || !inspecting) return;
		lastSeq.current = jumpRequest.seq;
		if (jumpRequest.trailId) {
			startTransaction(jumpRequest.trailId);
			return;
		}
		if (!model) {
			flyTo3D('building');
			return;
		}
		const resolved = resolveArchNode(model, jumpRequest.ref ?? model.originId);
		if (resolved) {
			setSelectedId(resolved);
			hudOpenRef.current = true;
			setHudOpen(true);
			const floor = model.nodesById[resolved]?.floor ?? 'screens';
			flyTo3D(floor, true);
		} else {
			flyTo3D('building', true);
		}
	}, [jumpRequest, inspecting, model, flyTo3D, startTransaction]);

	// Esc steps back cleanly: full-screen config → zoomed live view → exit isolated transaction → unpin / return to overview.
	useEffect(() => {
		if (!inspecting) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			const t = e.target;
			if (t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"]')) return;
			if (configView) closeConfig();
			else if (liveModalOpen) closeLiveModal();
			else if (isolatedTrailId) exitIsolation();
			else if (pinnedNodeId || viewMode !== 'building') {
				setPinnedNodeId(undefined);
				if (viewMode !== 'building') flyTo3D('building');
			}
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [
		inspecting,
		configView,
		closeConfig,
		liveModalOpen,
		closeLiveModal,
		viewMode,
		pinnedNodeId,
		isolatedTrailId,
		exitIsolation,
		flyTo3D,
	]);

	const inScene3D = phase !== 'flat';
	const show3DWorld = phase === 'in-3d';

	const activeId = selectedId && model?.nodesById[selectedId] ? selectedId : model?.originId;
	const activeNode = activeId && model ? model.nodesById[activeId] : undefined;
	const configBlock = configView && machineQuery.data ? findBlock(machineQuery.data, configView.blockRef) : undefined;
	const configOpen = Boolean(configView && configBlock && renderEditor);
	const configNode =
		configView && model
			? ((configView.nodeId ? model.nodesById[configView.nodeId] : undefined) ??
				(() => {
					const resolved = resolveArchNode(model, configView.blockRef);
					return resolved ? model.nodesById[resolved] : undefined;
				})())
			: undefined;
	const configFloor: ArchFloorId = configNode?.floor ?? (configBlock ? blockFloor(configBlock) : 'engine');
	const prevConfigRef = configHistory.at(-1)?.blockRef;
	const prevConfigBlock = prevConfigRef && machineQuery.data ? findBlock(machineQuery.data, prevConfigRef) : undefined;
	const configWired = useMemo(() => {
		if (!configBlock || !machineQuery.data) return { uses: [], usedBy: [] };
		const raw = neighboursOf(machineQuery.data, configBlock.ref);
		const byFloor = (a: MachineBlock, b: MachineBlock) =>
			FLOOR_RANK[blockFloor(a)] - FLOOR_RANK[blockFloor(b)] || a.label.localeCompare(b.label);
		return {
			uses: [...raw.uses].sort(byFloor),
			usedBy: [...raw.usedBy].sort(byFloor),
		};
	}, [configBlock, machineQuery.data]);

	const hoveredHotspotTargetId = useMemo(
		() => (model && hoveredHotspot ? resolveHotspotTarget(model, hoveredHotspot.blockRef) : undefined),
		[model, hoveredHotspot],
	);

	// Floor 2–4 dependency arrows: pin-lock keeps a clicked block's arrows steady while moving the cursor/orbiting;
	// Floor 1 button hotspot hover still takes precedence while hovered, and isolated transaction replay stays uncluttered.
	const validPinnedId = !isolatedTrailId && pinnedNodeId && model?.nodesById[pinnedNodeId] ? pinnedNodeId : undefined;
	const validHoveredId =
		!isolatedTrailId && !validPinnedId && hoveredNodeId && model?.nodesById[hoveredNodeId] ? hoveredNodeId : undefined;
	const depFocusId = hoveredHotspot ? undefined : (validPinnedId ?? validHoveredId);
	const depMode: 'pinned' | 'hover' | undefined = depFocusId ? (validPinnedId ? 'pinned' : 'hover') : undefined;
	const activeDeps: ArchDependencyGraph | undefined = useMemo(
		() => (model && depFocusId ? dependenciesOfArch(model, depFocusId, activeScreen?.hotspots) : undefined),
		[model, depFocusId, activeScreen?.hotspots],
	);
	const activeDepHotspotIds = useMemo(() => new Set(activeDeps?.hotspotIds ?? []), [activeDeps]);

	// Keep hovered hotspot synchronized as the live screen scrolls or re-measures.
	useEffect(() => {
		setHoveredHotspot((cur) => {
			if (!cur) return undefined;
			return activeScreen?.hotspots?.find((h) => h.id === cur.id);
		});
	}, [activeScreen?.hotspots]);

	const onScrollScreenRef = useRef(onScrollScreen);
	onScrollScreenRef.current = onScrollScreen;
	const viewModeRef = useRef(viewMode);
	viewModeRef.current = viewMode;
	const iframeScaleRef = useRef(1);

	// Native NON-PASSIVE wheel + Safari gesture listeners:
	// - Scrolling inside Floor 1's active live screen scrolls the screen itself so off-screen actions can be inspected.
	// - Pinch (ctrlKey / metaKey) zooms smoothly like Google Maps without zooming the browser page.
	// - Two-finger scroll elsewhere pans freely around the 3D building.
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || !show3DWorld || configOpen || liveModalOpen) return;
		const onWheel = (e: WheelEvent) => {
			const target = e.target as HTMLElement | null;
			if (!e.ctrlKey && !e.metaKey && target?.closest('[data-scroll-list], [data-hud], [data-config-view]')) return;

			if (
				!e.ctrlKey &&
				!e.metaKey &&
				onScrollScreenRef.current &&
				(viewModeRef.current === 'building' || viewModeRef.current === 'screens') &&
				target?.closest('[data-live-room]')
			) {
				e.preventDefault();
				const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 300 : 1;
				const scaleBoost = Math.min(2.2, Math.max(1, 0.7 / Math.max(0.25, iframeScaleRef.current)));
				const dx = e.deltaX * unit * scaleBoost;
				const dy = e.deltaY * unit * scaleBoost;
				if (dx !== 0 || dy !== 0) {
					setHoveredHotspot(undefined);
					onScrollScreenRef.current(dx, dy);
				}
				return;
			}

			e.preventDefault();
			setSmooth(false);
			setCameraFollow(false);
			if (e.ctrlKey || e.metaKey || e.deltaMode !== 0) {
				const factor = Math.exp(-e.deltaY * (e.ctrlKey || e.metaKey ? 0.01 : 0.0025));
				setCam((c) => ({ ...c, scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, c.scale * factor)) }));
			} else {
				setCam((c) => ({
					...c,
					tx: Math.max(-520, Math.min(520, c.tx - e.deltaX * 0.85)),
					ty: Math.max(-420, Math.min(420, c.ty - e.deltaY * 0.85)),
				}));
			}
		};
		const onGesture = (e: Event) => {
			e.preventDefault();
		};
		el.addEventListener('wheel', onWheel, { passive: false });
		el.addEventListener('gesturestart', onGesture, { passive: false });
		el.addEventListener('gesturechange', onGesture, { passive: false });
		return () => {
			el.removeEventListener('wheel', onWheel);
			el.removeEventListener('gesturestart', onGesture);
			el.removeEventListener('gesturechange', onGesture);
		};
	}, [show3DWorld, configOpen, liveModalOpen]);

	// Keep ALL navigable screens on Floor 1 in a fixed, stable order so clicking a view never reorders the list!
	const f1Screens = useMemo(
		() => (model?.floors[0].nodes ?? []).filter((n) => n.kind === 'page' || n.kind === 'list' || n.kind === 'formView'),
		[model],
	);
	const f2Nodes = model?.floors[1].nodes ?? [];
	const f3Nodes = model?.floors[2].nodes ?? [];
	const f4Nodes = model?.floors.find((f) => f.id === 'external')?.nodes ?? [];
	const hasFloor4 = f4Nodes.length > 0;
	hasFloor4Ref.current = hasFloor4;

	// Re-fit the building overview camera once when Floor 4 appears after initial model load so all 4 floors center cleanly.
	const prevHasFloor4 = useRef(hasFloor4);
	useEffect(() => {
		if (hasFloor4 === prevHasFloor4.current) return;
		prevHasFloor4.current = hasFloor4;
		if (phaseRef.current === 'in-3d' && viewMode === 'building') {
			setSmooth(!reduced);
			setCam(presetFor('building', hudOpenRef.current));
		}
	}, [hasFloor4, viewMode, presetFor, reduced]);

	const stateRef = useRef({
		model,
		activeId,
		isolatedTrailId,
		hops,
		hopIndex,
		stepDurationMs,
		capturedSegments,
		capturedChains,
		hoveredHotspot,
		hoveredHotspotTargetId,
		activeDeps,
		depMode,
	});
	stateRef.current = {
		model,
		activeId,
		isolatedTrailId,
		hops,
		hopIndex,
		stepDurationMs,
		capturedSegments,
		capturedChains,
		hoveredHotspot,
		hoveredHotspotTargetId,
		activeDeps,
		depMode,
	};

	// Project SVG data flow lines only when settled/flying in `in-3d` (hidden while Live View modal is open).
	// Rendered ABOVE the 3D floor boards with exact 3D-projected edge ports, directional arrowheads, and subtle
	// through-block conduits so every line visibly passes THROUGH the exact blocks data flows through.
	useEffect(() => {
		if (!show3DWorld || liveModalOpen) {
			if (pipesRef.current) pipesRef.current.innerHTML = '';
			return;
		}
		let raf = 0;
		let anim = 0;
		const draw = (now: number) => {
			const svg = pipesRef.current;
			const vp = viewportRef.current;
			const st = stateRef.current;
			const m = st.model;
			if (svg && vp && m) {
				const vr = vp.getBoundingClientRect();
				const scrollBox = scrollListRef.current?.getBoundingClientRect();
				const anchors: Record<string, NodeAnchors> = {};

				// Anchor Floor 1's active live preview slot using its exact 3D edge ports.
				const liveEl = liveSlotRef.current;
				const liveRect = liveEl?.getBoundingClientRect();
				if (liveEl && liveRect && liveRect.width > 0 && liveRect.height > 0 && m.originId) {
					const center = {
						x: liveRect.left + liveRect.width / 2 - vr.left,
						y: liveRect.top + liveRect.height / 2 - vr.top,
					};
					anchors[m.originId] = {
						top: readPort(liveEl, 'top', vr, { x: center.x, y: liveRect.top - vr.top }),
						bottom: readPort(liveEl, 'bottom', vr, { x: center.x, y: liveRect.bottom - vr.top }),
						left: readPort(liveEl, 'left', vr, { x: liveRect.left - vr.left, y: center.y }),
						right: readPort(liveEl, 'right', vr, { x: liveRect.right - vr.left, y: center.y }),
						center,
						inList: false,
					};
				}

				for (const el of vp.querySelectorAll<HTMLElement>('[data-arch-node]')) {
					const id = el.dataset.archNode ?? '';
					if (!id || anchors[id]) continue;
					const r = el.getBoundingClientRect();
					if (r.width === 0 || r.height === 0) continue;
					const inList = Boolean(scrollBox && scrollListRef.current?.contains(el));
					if (inList && scrollBox) {
						if (r.top < scrollBox.top - 2 || r.bottom > scrollBox.bottom + 2) continue;
					}
					const center = { x: r.left + r.width / 2 - vr.left, y: r.top + r.height / 2 - vr.top };
					anchors[id] = {
						top: readPort(el, 'top', vr, { x: center.x, y: r.top - vr.top }),
						bottom: readPort(el, 'bottom', vr, { x: center.x, y: r.bottom - vr.top }),
						left: readPort(el, 'left', vr, { x: r.left - vr.left, y: center.y }),
						right: readPort(el, 'right', vr, { x: r.right - vr.left, y: center.y }),
						center,
						inList,
					};
				}

				const conduitPieces: string[] = [];
				const curvePieces: string[] = [];
				const portPieces: string[] = [];
				const pulsePieces: string[] = [];
				const drawnPorts = new Set<string>();

				const pushPort = (pt: Pt, stroke: string, kind: 'exit' | 'entry' | 'sink', opacity = 0.96, filled = false) => {
					const key = `${Math.round(pt.x)},${Math.round(pt.y)},${kind}`;
					if (drawnPorts.has(key)) return;
					drawnPorts.add(key);
					if (kind === 'sink') {
						portPieces.push(
							`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="7.5" fill="${stroke}" opacity="${(opacity * 0.2).toFixed(2)}" style="pointer-events:none" />`,
						);
					}
					portPieces.push(
						`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6" fill="${filled ? stroke : 'var(--ui-surface)'}" stroke="${stroke}" stroke-width="2" opacity="${opacity.toFixed(2)}" style="pointer-events:none" />`,
					);
				};

				if (st.isolatedTrailId && st.hops.length > 0) {
					const curIdx = Math.min(st.hopIndex, st.hops.length - 1);
					const segProgress = reduced
						? 1
						: Math.min(1, Math.max(0, (now - hopStartedRef.current) / Math.min(st.stepDurationMs * 0.65, 950)));

					// Track entry and exit ports on each node along the isolated path so pass-through nodes show a clear conduit.
					const nodeIn = new Map<string, { pt: Pt; stroke: string; opacity: number }>();
					const nodeOut = new Map<string, { pt: Pt; stroke: string; opacity: number }>();

					for (let i = 0; i < st.hops.length; i++) {
						const h = st.hops[i];
						if (!h.fromNodeId) continue;
						const a = anchors[h.fromNodeId];
						const b = anchors[h.nodeId];
						const na = m.nodesById[h.fromNodeId];
						const nb = m.nodesById[h.nodeId];
						if (!a || !b || !na || !nb) continue;
						const { start, end, startDir, endDir } = pickSegmentPorts(a, b, na.floor, nb.floor);
						if (!inBounds(start, vr) || !inBounds(end, vr)) continue;
						const curve = buildSegmentCurve(start, end, startDir, endDir);
						const failed = h.step.outcome === 'stopped';
						const isPast = i < curIdx;
						const isCurr = i === curIdx;
						const stroke = failed ? 'var(--ui-danger)' : 'var(--ui-ring)';
						const opacity = isCurr ? 0.98 : isPast ? 0.88 : 0.3;
						const width = isCurr ? 3 : isPast ? 2.4 : 1.6;

						nodeOut.set(h.fromNodeId, { pt: start, stroke, opacity });
						nodeIn.set(h.nodeId, { pt: end, stroke, opacity });

						// Surface casing keeps flow curves crisp over floor borders and headers.
						curvePieces.push(
							`<path d="${curve.d}" fill="none" stroke="var(--ui-surface)" stroke-width="${(width + 2.8).toFixed(1)}" opacity="${(opacity * 0.72).toFixed(2)}" stroke-linecap="round" style="pointer-events:none" />`,
						);
						curvePieces.push(
							`<path d="${curve.d}" fill="none" stroke="${stroke}" stroke-width="${width}" opacity="${opacity}"${!isPast && !isCurr ? ' stroke-dasharray="4 5"' : ''} stroke-linecap="round" style="pointer-events:none" />`,
						);
						if (isPast || isCurr) {
							curvePieces.push(
								`<path d="${entryChevronPath(end, endDir)}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" style="pointer-events:none" />`,
							);
						}

						pushPort(start, stroke, 'exit', opacity, isPast || isCurr);
						pushPort(end, stroke, i === st.hops.length - 1 ? 'sink' : 'entry', opacity);

						if (isCurr) {
							const tt = failed ? Math.min(segProgress, 0.88) : segProgress;
							const pt = cubicAt(curve, tt);
							pulsePieces.push(
								`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="10" fill="${stroke}" opacity="0.24" />` +
									`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="5" fill="${failed ? 'var(--ui-danger)' : '#ffffff'}" stroke="${stroke}" stroke-width="2.4" />`,
							);
						}
					}

					// Subtle through-block conduit linking entry port → exit port across every pass-through block.
					for (const [nodeId, entry] of nodeIn) {
						const exit = nodeOut.get(nodeId);
						if (!exit) continue;
						const conduitOp = Math.min(entry.opacity, exit.opacity) * 0.48;
						conduitPieces.push(
							`<path d="M${entry.pt.x.toFixed(1)},${entry.pt.y.toFixed(1)} L${exit.pt.x.toFixed(1)},${exit.pt.y.toFixed(1)}" fill="none" stroke="${entry.stroke}" stroke-width="2" stroke-dasharray="3.5 3.5" opacity="${conduitOp.toFixed(2)}" stroke-linecap="round" style="pointer-events:none" />`,
						);
					}

					const curHop = st.hops[curIdx];
					if (curHop && !curHop.fromNodeId && anchors[curHop.nodeId]) {
						const pt = anchors[curHop.nodeId].bottom;
						if (inBounds(pt, vr)) {
							const failed = curHop.step.outcome === 'stopped';
							const stroke = failed ? 'var(--ui-danger)' : 'var(--ui-ring)';
							pulsePieces.push(
								`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="10" fill="${stroke}" opacity="0.24" />` +
									`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="5" fill="${failed ? 'var(--ui-danger)' : '#ffffff'}" stroke="${stroke}" stroke-width="2.4" />`,
							);
						}
					}
				} else {
					// "Show all" mode: render ONLY real captured write data flows — port-to-port with visible pass-through conduits!
					if (!reduced) anim = (anim + 0.0032) % 1;
					const hoveredTrail = hoveredTrailIdRef.current;
					const depOverlayActive = Boolean(st.activeDeps);

					// Pre-index entry & exit points per node across all visible segments to draw through-block conduits & sink halos.
					const nodeIn = new Map<string, { pt: Pt; stroke: string; hovered: boolean }>();
					const nodeOut = new Map<string, { pt: Pt; stroke: string; hovered: boolean }>();

					for (const seg of st.capturedSegments) {
						const a = anchors[seg.from];
						const b = anchors[seg.to];
						const na = m.nodesById[seg.from];
						const nb = m.nodesById[seg.to];
						if (!a || !b || !na || !nb) continue;
						const { start, end, startDir, endDir } = pickSegmentPorts(a, b, na.floor, nb.floor);
						if (!inBounds(start, vr) || !inBounds(end, vr)) continue;

						const isHovered = Boolean(!depOverlayActive && hoveredTrail && seg.trailIds.has(hoveredTrail));
						const isDimmed = depOverlayActive || Boolean(hoveredTrail && !isHovered);
						const stroke = seg.failed ? 'var(--ui-danger)' : 'var(--ui-ring)';
						const opacity = isHovered ? 1 : depOverlayActive ? 0.16 : isDimmed ? 0.25 : 0.88;
						const width = isHovered ? 3 : 2.2;

						const prevOut = nodeOut.get(seg.from);
						nodeOut.set(seg.from, { pt: start, stroke, hovered: Boolean(prevOut?.hovered || isHovered) });
						const prevIn = nodeIn.get(seg.to);
						nodeIn.set(seg.to, { pt: end, stroke, hovered: Boolean(prevIn?.hovered || isHovered) });

						const curve = buildSegmentCurve(start, end, startDir, endDir);
						const tip = escapeXml(`${trailShortLabel(seg.trail)} — click to play`);
						// Trimmed middle-section hit path (t = 0.14..0.86) plays the flow without intercepting block card clicks.
						const hitPts = [0.14, 0.32, 0.5, 0.68, 0.86].map((t) => {
							const p = cubicAt(curve, t);
							return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
						});
						const hitD = `M${hitPts[0]} L${hitPts.slice(1).join(' L')}`;

						const hitStyle = depOverlayActive ? 'pointer-events:none' : 'pointer-events:stroke;cursor:pointer';
						curvePieces.push(
							`<g data-trail-flow="${escapeXml(seg.trail.id)}" style="pointer-events:none">` +
								`<path d="${curve.d}" fill="none" stroke="var(--ui-surface)" stroke-width="${(width + 2.8).toFixed(1)}" opacity="${(opacity * 0.75).toFixed(2)}" stroke-linecap="round" style="pointer-events:none" />` +
								`<path d="${curve.d}" fill="none" stroke="${stroke}" stroke-width="${width}" opacity="${opacity}"${seg.failed ? ' stroke-dasharray="4 4"' : ''} stroke-linecap="round" style="pointer-events:none" />` +
								`<path d="${entryChevronPath(end, endDir)}" fill="none" stroke="${stroke}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" style="pointer-events:none" />` +
								`<path d="${hitD}" fill="none" stroke="transparent" stroke-width="18" stroke-linecap="round" style="${hitStyle}"><title>${tip}</title></path>` +
								`</g>`,
						);
					}

					// Pass-through conduits: connect top entry port → bottom exit port straight across intermediate cards!
					for (const [nodeId, entry] of nodeIn) {
						const exit = nodeOut.get(nodeId);
						if (!exit) continue;
						const dimmed = depOverlayActive || Boolean(hoveredTrail && !entry.hovered && !exit.hovered);
						const op = entry.hovered || exit.hovered ? 0.68 : depOverlayActive ? 0.08 : dimmed ? 0.14 : 0.44;
						conduitPieces.push(
							`<path d="M${entry.pt.x.toFixed(1)},${entry.pt.y.toFixed(1)} L${exit.pt.x.toFixed(1)},${exit.pt.y.toFixed(1)}" fill="none" stroke="${entry.stroke}" stroke-width="1.8" stroke-dasharray="3.5 3.5" opacity="${op.toFixed(2)}" stroke-linecap="round" style="pointer-events:none" />`,
						);
					}

					// Crisp edge-mounted port sockets on every connected origin, pass-through, and destination block.
					for (const [nodeId, exit] of nodeOut) {
						const isOrigin = !nodeIn.has(nodeId);
						const op = depOverlayActive ? 0.2 : hoveredTrail && !exit.hovered ? 0.3 : 0.96;
						pushPort(exit.pt, exit.stroke, 'exit', op, isOrigin);
					}
					for (const [nodeId, entry] of nodeIn) {
						const isSink = !nodeOut.has(nodeId);
						const op = depOverlayActive ? 0.2 : hoveredTrail && !entry.hovered ? 0.3 : 0.96;
						pushPort(entry.pt, entry.stroke, isSink ? 'sink' : 'entry', op, false);
					}

					// Continuous multi-hop animated pulse traveling along each full captured flow chain (including through blocks!).
					if (!reduced) {
						st.capturedChains.forEach((chain, chainIdx) => {
							type StepSeg =
								| { kind: 'curve'; curve: CubicCurve; weight: number }
								| { kind: 'through'; from: Pt; to: Pt; weight: number };
							const steps: StepSeg[] = [];
							let lastEntry: Pt | undefined;
							for (let i = 0; i < chain.nodeIds.length - 1; i++) {
								const fromId = chain.nodeIds[i];
								const toId = chain.nodeIds[i + 1];
								const a = anchors[fromId];
								const b = anchors[toId];
								const na = m.nodesById[fromId];
								const nb = m.nodesById[toId];
								if (!a || !b || !na || !nb) continue;
								const { start, end, startDir, endDir } = pickSegmentPorts(a, b, na.floor, nb.floor);
								if (!inBounds(start, vr) || !inBounds(end, vr)) continue;
								if (lastEntry) {
									steps.push({ kind: 'through', from: lastEntry, to: start, weight: 0.35 });
								}
								steps.push({ kind: 'curve', curve: buildSegmentCurve(start, end, startDir, endDir), weight: 1 });
								lastEntry = end;
							}
							if (steps.length === 0) return;
							const totalW = steps.reduce((sum, s) => sum + s.weight, 0);
							const u = (anim + chainIdx * 0.37) % 1;
							const targetW = (chain.failed ? Math.min(u * 1.15, 0.94) : u) * totalW;
							let acc = 0;
							let activeStep = steps[steps.length - 1];
							let localT = 1;
							for (const s of steps) {
								if (targetW <= acc + s.weight) {
									activeStep = s;
									localT = Math.max(0, Math.min(1, (targetW - acc) / s.weight));
									break;
								}
								acc += s.weight;
							}
							const stroke = chain.failed ? 'var(--ui-danger)' : 'var(--ui-ring)';
							const isDimmed = depOverlayActive || Boolean(hoveredTrail && hoveredTrail !== chain.trail.id);
							const op = depOverlayActive ? 0.16 : isDimmed ? 0.25 : 1;
							if (activeStep.kind === 'through') {
								const px = activeStep.from.x + (activeStep.to.x - activeStep.from.x) * localT;
								const py = activeStep.from.y + (activeStep.to.y - activeStep.from.y) * localT;
								pulsePieces.push(
									`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.2" fill="${chain.failed ? 'var(--ui-danger)' : '#ffffff'}" stroke="${stroke}" stroke-width="1.8" opacity="${(op * 0.6).toFixed(2)}" style="pointer-events:none" />`,
								);
							} else {
								const p = cubicAt(activeStep.curve, localT);
								const dotHit =
									!depOverlayActive && localT > 0.14 && localT < 0.86
										? 'pointer-events:auto;cursor:pointer'
										: 'pointer-events:none';
								pulsePieces.push(
									`<g data-trail-flow="${escapeXml(chain.trail.id)}" style="pointer-events:none">` +
										`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="8" fill="${stroke}" opacity="${(op * 0.2).toFixed(2)}" style="pointer-events:none" />` +
										`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.2" fill="${chain.failed ? 'var(--ui-danger)' : '#ffffff'}" stroke="${stroke}" stroke-width="2.2" opacity="${(op * 0.98).toFixed(2)}" style="${dotHit}" />` +
										`</g>`,
								);
							}
						});
					}
				}

				// Interactive hover connection line from a hovered Floor 1 button/control to its target block on Floor 2 (or another floor).
				if (st.hoveredHotspot && st.hoveredHotspotTargetId) {
					let hEl: HTMLElement | undefined;
					for (const candidate of vp.querySelectorAll<HTMLElement>('[data-live-hotspot-id]')) {
						if (candidate.dataset.liveHotspotId === st.hoveredHotspot.id) {
							hEl = candidate;
							break;
						}
					}
					const targetAnchor = anchors[st.hoveredHotspotTargetId];
					const targetNode = m.nodesById[st.hoveredHotspotTargetId];
					if (hEl && targetAnchor && targetNode) {
						const hr = hEl.getBoundingClientRect();
						if (hr.width > 0 && hr.height > 0) {
							const hCenter = { x: hr.left + hr.width / 2 - vr.left, y: hr.top + hr.height / 2 - vr.top };
							const hAnchors: NodeAnchors = {
								top: readPort(hEl, 'top', vr, { x: hCenter.x, y: hr.top - vr.top }),
								bottom: readPort(hEl, 'bottom', vr, { x: hCenter.x, y: hr.bottom - vr.top }),
								left: readPort(hEl, 'left', vr, { x: hr.left - vr.left, y: hCenter.y }),
								right: readPort(hEl, 'right', vr, { x: hr.right - vr.left, y: hCenter.y }),
								center: hCenter,
								inList: false,
							};
							const { start, end, startDir, endDir } = pickSegmentPorts(
								hAnchors,
								targetAnchor,
								'screens',
								targetNode.floor,
							);
							if (inBounds(start, vr) && inBounds(end, vr)) {
								const curve = buildSegmentCurve(start, end, startDir, endDir);
								const stroke = 'var(--ui-accent-text)';
								curvePieces.push(
									`<g data-hotspot-wire="${escapeXml(st.hoveredHotspot.blockRef)}" data-hotspot-target="${escapeXml(st.hoveredHotspotTargetId)}" style="pointer-events:none">` +
										`<path d="${curve.d}" fill="none" stroke="var(--ui-surface)" stroke-width="6" opacity="0.88" stroke-linecap="round" style="pointer-events:none" />` +
										`<path d="${curve.d}" fill="none" stroke="${stroke}" stroke-width="2.8" opacity="0.98" stroke-linecap="round" style="pointer-events:none" />` +
										`<path d="${entryChevronPath(end, endDir)}" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.98" style="pointer-events:none" />` +
										`</g>`,
								);
								pushPort(start, stroke, 'exit', 1, true);
								pushPort(end, stroke, 'sink', 1, false);
								if (!reduced) {
									const pt = cubicAt(curve, (now * 0.0007) % 1);
									pulsePieces.push(
										`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="8.5" fill="${stroke}" opacity="0.22" style="pointer-events:none" />` +
											`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.2" fill="#ffffff" stroke="${stroke}" stroke-width="2.2" style="pointer-events:none" />`,
									);
								}
							}
						}
					}
				}

				// Interactive dependency arrows for a hovered or pinned Floor 2–4 block:
				// radiates up to Floor 1 screens/action buttons, sideways to rules/workflows/data flows, and down to data storage.
				if (st.activeDeps && st.activeDeps.edges.length > 0) {
					const hotspotAnchors: Record<string, NodeAnchors> = {};
					for (const hEl of vp.querySelectorAll<HTMLElement>('[data-live-hotspot-id]')) {
						const hid = hEl.dataset.liveHotspotId ?? '';
						if (!hid || hotspotAnchors[hid]) continue;
						const hr = hEl.getBoundingClientRect();
						if (hr.width === 0 || hr.height === 0) continue;
						const hCenter = { x: hr.left + hr.width / 2 - vr.left, y: hr.top + hr.height / 2 - vr.top };
						hotspotAnchors[hid] = {
							top: readPort(hEl, 'top', vr, { x: hCenter.x, y: hr.top - vr.top }),
							bottom: readPort(hEl, 'bottom', vr, { x: hCenter.x, y: hr.bottom - vr.top }),
							left: readPort(hEl, 'left', vr, { x: hr.left - vr.left, y: hCenter.y }),
							right: readPort(hEl, 'right', vr, { x: hr.right - vr.left, y: hCenter.y }),
							center: hCenter,
							inList: false,
						};
					}

					const depStroke = 'var(--ui-accent-text)';
					const depMode = st.depMode ?? 'hover';
					const depNodeIn = new Map<string, Pt>();
					const depNodeOut = new Map<string, Pt>();
					const depOutgoingCount = new Map<string, number>();
					for (const e of st.activeDeps.edges) {
						depOutgoingCount.set(e.from, (depOutgoingCount.get(e.from) ?? 0) + 1);
					}

					st.activeDeps.edges.forEach((edge, idx) => {
						const fromAnchor = anchors[edge.from];
						const fromNode = m.nodesById[edge.from];
						const toNode = m.nodesById[edge.to];
						if (!fromAnchor || !fromNode || !toNode) return;
						const toAnchor = (edge.toHotspotId ? hotspotAnchors[edge.toHotspotId] : undefined) ?? anchors[edge.to];
						if (!toAnchor) return;

						const { start, end, startDir, endDir } = pickSegmentPorts(
							fromAnchor,
							toAnchor,
							fromNode.floor,
							toNode.floor,
						);
						if (!inBounds(start, vr) || !inBounds(end, vr)) return;

						const curve = buildSegmentCurve(start, end, startDir, endDir);
						const isDirect = edge.hop === 'direct';
						const width = isDirect ? 2.6 : 2.1;
						const opacity = isDirect ? 0.98 : 0.82;
						const chevronWidth = isDirect ? 2.1 : 1.9;

						if (edge.from !== st.activeDeps?.focusId) depNodeOut.set(edge.from, start);
						if (!edge.toHotspotId) depNodeIn.set(edge.to, end);

						const hotspotAttr = edge.toHotspotId ? ` data-dep-hotspot-target="${escapeXml(edge.toHotspotId)}"` : '';
						curvePieces.push(
							`<g data-dep-wire="${escapeXml(edge.from)}>${escapeXml(edge.to)}" data-dep-dir="${edge.direction}" data-dep-mode="${depMode}"${hotspotAttr} style="pointer-events:none">` +
								`<path d="${curve.d}" fill="none" stroke="var(--ui-surface)" stroke-width="${(width + 3).toFixed(1)}" opacity="${(opacity * 0.85).toFixed(2)}" stroke-linecap="round" style="pointer-events:none" />` +
								`<path d="${curve.d}" fill="none" stroke="${depStroke}" stroke-width="${width}" opacity="${opacity}" stroke-linecap="round" style="pointer-events:none" />` +
								`<path d="${entryChevronPath(end, endDir)}" fill="none" stroke="${depStroke}" stroke-width="${chevronWidth}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" style="pointer-events:none" />` +
								`</g>`,
						);

						const isFocusOrigin = edge.from === st.activeDeps?.focusId;
						const isTerminal = Boolean(edge.toHotspotId) || !depOutgoingCount.has(edge.to);
						pushPort(start, depStroke, 'exit', opacity, isFocusOrigin);
						pushPort(end, depStroke, isTerminal ? 'sink' : 'entry', opacity, false);

						if (!reduced && isDirect) {
							const pt = cubicAt(curve, (now * 0.00055 + idx * 0.19) % 1);
							pulsePieces.push(
								`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="7.5" fill="${depStroke}" opacity="0.2" style="pointer-events:none" />` +
									`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6" fill="#ffffff" stroke="${depStroke}" stroke-width="2" style="pointer-events:none" />`,
							);
						}
					});

					// Subtle dashed conduit through intermediate blocks on transitive dependency chains.
					for (const [nodeId, entryPt] of depNodeIn) {
						const exitPt = depNodeOut.get(nodeId);
						if (!exitPt) continue;
						conduitPieces.push(
							`<path d="M${entryPt.x.toFixed(1)},${entryPt.y.toFixed(1)} L${exitPt.x.toFixed(1)},${exitPt.y.toFixed(1)}" fill="none" stroke="${depStroke}" stroke-width="1.8" stroke-dasharray="3.5 3.5" opacity="0.52" stroke-linecap="round" style="pointer-events:none" />`,
						);
					}
				}
				svg.innerHTML = [...conduitPieces, ...curvePieces, ...portPieces, ...pulsePieces].join('');
			}
			raf = requestAnimationFrame(draw);
		};
		raf = requestAnimationFrame(draw);
		return () => cancelAnimationFrame(raf);
	}, [show3DWorld, liveModalOpen, reduced]);

	// Measure actual rendered heights of all floors so non-overlapping vertical spacing adapts to any app size.
	const inBoard3D = inScene3D && !liveModalOpen;
	useEffect(() => {
		if (!inBoard3D) return;
		const measure = () => {
			const h1 = fl0Ref.current?.offsetHeight || 260;
			const h2 = fl1Ref.current?.offsetHeight || 120;
			const h3 = fl2Ref.current?.offsetHeight || 110;
			const h4 = fl3Ref.current?.offsetHeight || 96;
			setBoardHeights((prev) =>
				prev.h1 === h1 && prev.h2 === h2 && prev.h3 === h3 && prev.h4 === h4 ? prev : { h1, h2, h3, h4 },
			);
		};
		measure();
		const ro = new ResizeObserver(measure);
		if (fl0Ref.current) ro.observe(fl0Ref.current);
		if (fl1Ref.current) ro.observe(fl1Ref.current);
		if (fl2Ref.current) ro.observe(fl2Ref.current);
		if (fl3Ref.current) ro.observe(fl3Ref.current);
		return () => ro.disconnect();
	}, [inBoard3D, f2Nodes.length, f3Nodes.length, f4Nodes.length]);

	// Match Floor 1's live slot aspect ratio to the viewport so flat ↔ 3D scaling is 1:1 with zero stretch or jump.
	const slotH = Math.max(180, Math.min(276, Math.round((SLOT_W * vpSize.h) / Math.max(1, vpSize.w))));
	const iframeScale = SLOT_W / Math.max(1, vpSize.w);
	const flightMs = phase === 'to-flat' ? FLIGHT_IN_MS : FLIGHT_OUT_MS;

	// Size the zoomed Live View modal so its iframe body matches Floor 1's slot aspect ratio (uniform 3D ↔ modal scale
	// with zero stretch, zero iframe reflow on close, and crisp even integer bounds centered in the viewport).
	const maxModalW = Math.max(320, vpSize.w - ZOOM_PAD * 2);
	const maxModalBodyH = Math.max(180, vpSize.h - LIVE_PAD_Y * 2 - LIVE_HEADER_H);
	const slotAspect = SLOT_W / slotH;
	let rawModalW = maxModalW;
	let rawModalBodyH = maxModalBodyH;
	if (rawModalW / rawModalBodyH > slotAspect) {
		rawModalW = Math.max(320, rawModalBodyH * slotAspect);
	} else {
		rawModalBodyH = Math.max(180, rawModalW / slotAspect);
	}
	const modalW = Math.max(320, Math.round(rawModalW / 2) * 2);
	const modalBodyH = Math.max(180, Math.round(rawModalBodyH / 2) * 2);
	const modalH = modalBodyH + LIVE_HEADER_H;
	const modalDockSx = SLOT_W / modalW;
	const modalDockSy = slotH / modalBodyH;
	const modalInvScale = modalW / SLOT_W;

	const useModalFrameIn3D = iframeFrameMode === 'modal' && phase === 'in-3d';
	const boardIframeW = useModalFrameIn3D ? modalW : vpSize.w;
	const boardIframeH = useModalFrameIn3D ? modalBodyH : vpSize.h;
	const boardIframeSx = useModalFrameIn3D ? modalDockSx : iframeScale;
	const boardIframeSy = useModalFrameIn3D ? modalDockSy : iframeScale;
	iframeScaleRef.current = boardIframeSy;

	const zoomedLive = liveModalOpen;
	const showLiveBg3D = liveModalOpen && Boolean(model);
	const modalAnimate = !reduced && liveModalPhase !== 'entering';
	const modalDurationMs = liveModalPhase === 'closing' ? LIVE_CLOSE_MS : LIVE_OPEN_MS;
	const bgCam = last3DCamRef.current;

	const sceneStyle: CSSProperties = inBoard3D
		? {
				position: 'absolute',
				top: '50%',
				left: '50%',
				zIndex: 20,
				transformStyle: 'preserve-3d',
				transform: `translate(${cam.tx}px, ${cam.ty}px) scale(${cam.scale}) rotateX(${cam.rx}deg) rotateZ(${cam.rz}deg) translateZ(${cam.tz}px)`,
				transition: smooth && !reduced ? `transform ${flightMs}ms ${EASE}` : 'none',
			}
		: zoomedLive
			? {
					position: 'absolute',
					top: '50%',
					left: '50%',
					zIndex: 40,
					pointerEvents: 'none',
					transformStyle: 'preserve-3d',
					transform: liveModalShown
						? 'translate(0px, 0px) scale(1) rotateX(0deg) rotateZ(0deg) translateZ(0px)'
						: `translate(${bgCam.tx}px, ${bgCam.ty}px) scale(${bgCam.scale}) rotateX(${bgCam.rx}deg) rotateZ(${bgCam.rz}deg) translateZ(${bgCam.tz}px)`,
					transition: modalAnimate ? `transform ${modalDurationMs}ms ${EASE}` : 'none',
				}
			: {
					position: 'absolute',
					inset: 0,
					transform: 'none',
				};

	const bgSceneStyle: CSSProperties = {
		position: 'absolute',
		top: '50%',
		left: '50%',
		zIndex: 5,
		pointerEvents: 'none',
		transformStyle: 'preserve-3d',
		transform: `translate(${bgCam.tx}px, ${bgCam.ty}px) scale(${bgCam.scale}) rotateX(${bgCam.rx}deg) rotateZ(${bgCam.rz}deg) translateZ(${bgCam.tz}px)`,
	};

	const f1Colors = FLOOR_COLORS.screens[scheme];
	const f2Colors = FLOOR_COLORS.engine[scheme];
	const f3Colors = FLOOR_COLORS.vaults[scheme];
	const f4Colors = FLOOR_COLORS.external[scheme];

	// Compute exact non-overlapping vertical offsets from measured floor heights so floors NEVER cover each other's
	// labels or cards (whether Floor 2 has 1 row or 4 rows, and whether Floor 4 is present) and every layer is directly clickable.
	const { fl0ExtraY, fl1ExtraY, fl2ExtraY, fl3ExtraY } = useMemo(() => {
		if (!show3DWorld || viewMode === 'in-room') return { fl0ExtraY: 0, fl1ExtraY: 0, fl2ExtraY: 0, fl3ExtraY: 0 };
		const rxRad = (PRESETS[viewMode].rx * Math.PI) / 180;
		const sinX = Math.sin(rxRad);
		const cosX = Math.cos(rxRad);
		const gap = viewMode === 'building' ? 40 : 54;
		const y0Nat = -Z_FLOOR_1 * sinX + FL0_DY * cosX;
		const y1Nat = -Z_FLOOR_2 * sinX + FL1_DY * cosX;
		const y2Nat = -Z_FLOOR_3 * sinX + FL2_DY * cosX;
		const y3Nat = -Z_FLOOR_4 * sinX + FL3_DY * cosX;
		const d01 = ((boardHeights.h1 + boardHeights.h2) / 2) * cosX + gap;
		const d12 = ((boardHeights.h2 + boardHeights.h3) / 2) * cosX + gap;
		const d23 = ((boardHeights.h3 + boardHeights.h4) / 2) * cosX + gap;

		if (viewMode === 'screens') {
			const y1 = Math.max(y1Nat, y0Nat + d01);
			const y2 = Math.max(y2Nat, y1 + d12);
			const y3 = Math.max(y3Nat, y2 + d23);
			return {
				fl0ExtraY: 0,
				fl1ExtraY: Math.round((y1 - y1Nat) / cosX),
				fl2ExtraY: Math.round((y2 - y2Nat) / cosX),
				fl3ExtraY: Math.round((y3 - y3Nat) / cosX),
			};
		}
		if (viewMode === 'vaults') {
			const y1 = Math.min(y1Nat, y2Nat - d12);
			const y0 = Math.min(y0Nat, y1 - d01);
			const y3 = Math.max(y3Nat, y2Nat + d23);
			return {
				fl0ExtraY: Math.round((y0 - y0Nat) / cosX),
				fl1ExtraY: Math.round((y1 - y1Nat) / cosX),
				fl2ExtraY: 0,
				fl3ExtraY: Math.round((y3 - y3Nat) / cosX),
			};
		}
		if (viewMode === 'external') {
			const y2 = Math.min(y2Nat, y3Nat - d23);
			const y1 = Math.min(y1Nat, y2 - d12);
			const y0 = Math.min(y0Nat, y1 - d01);
			return {
				fl0ExtraY: Math.round((y0 - y0Nat) / cosX),
				fl1ExtraY: Math.round((y1 - y1Nat) / cosX),
				fl2ExtraY: Math.round((y2 - y2Nat) / cosX),
				fl3ExtraY: 0,
			};
		}
		// 'building' or 'engine': keep Floor 2 anchored at 0 and ensure Floors 1, 3, and 4 never overlap it or each other.
		const y0 = Math.min(y0Nat, y1Nat - d01);
		const y2 = Math.max(y2Nat, y1Nat + d12);
		const y3 = Math.max(y3Nat, y2 + d23);
		return {
			fl0ExtraY: Math.round((y0 - y0Nat) / cosX),
			fl1ExtraY: 0,
			fl2ExtraY: Math.round((y2 - y2Nat) / cosX),
			fl3ExtraY: Math.round((y3 - y3Nat) / cosX),
		};
	}, [show3DWorld, viewMode, boardHeights]);
	const canAnimateFloor = smooth && !reduced;

	const fl0Style: CSSProperties = inBoard3D
		? {
				position: 'absolute',
				top: 0,
				left: 0,
				width: BOARD_W,
				padding: BOARD_PAD,
				borderRadius: 10,
				background: show3DWorld ? f1Colors.face : 'transparent',
				boxShadow: show3DWorld
					? viewMode === 'screens'
						? `inset 0 0 0 1.5px ${f1Colors.stripe}`
						: `inset 0 0 0 1px ${f1Colors.edge}`
					: 'none',
				transform: `translate(calc(-50% + ${FL0_DX}px), calc(-50% + ${FL0_DY + fl0ExtraY}px)) translateZ(${Z_FLOOR_1}px)`,
				opacity: !show3DWorld
					? 1
					: viewMode === 'engine'
						? 0.45
						: viewMode === 'vaults'
							? 0.35
							: viewMode === 'external'
								? 0.3
								: 1,
				pointerEvents: show3DWorld ? 'auto' : 'none',
				cursor: show3DWorld && viewMode !== 'screens' ? 'pointer' : 'default',
				transition: canAnimateFloor
					? `transform ${flightMs}ms ${EASE}, opacity 380ms ease, background 360ms ease, box-shadow 360ms ease`
					: 'none',
			}
		: zoomedLive
			? {
					position: 'absolute',
					left: -modalW / 2,
					top: -modalH / 2,
					width: modalW,
					height: modalH,
					pointerEvents: liveModalShown ? 'auto' : 'none',
					display: 'flex',
					flexDirection: 'column',
					overflow: 'visible',
					opacity: 1,
					transform: liveModalShown
						? 'translate3d(0px, 0px, 0px) scale(1, 1) translateY(0px)'
						: `translate3d(${SLOT_CX}px, ${FL0_DY + fl0ExtraY}px, ${Z_FLOOR_1}px) scale(${modalDockSx.toFixed(6)}, ${modalDockSy.toFixed(6)}) translateY(${(-LIVE_HEADER_H / 2).toFixed(2)}px)`,
					transition: modalAnimate ? `transform ${modalDurationMs}ms ${EASE}` : 'none',
				}
			: {
					position: 'absolute',
					inset: 0,
				};

	const fl1Style: CSSProperties = {
		position: 'absolute',
		top: 0,
		left: 0,
		width: BOARD_W,
		padding: BOARD_PAD,
		borderRadius: 10,
		background: f2Colors.face,
		boxShadow: viewMode === 'engine' ? `inset 0 0 0 1.5px ${f2Colors.stripe}` : `inset 0 0 0 1px ${f2Colors.edge}`,
		transform: `translate(-50%, calc(-50% + ${FL1_DY + fl1ExtraY}px)) translateZ(${Z_FLOOR_2}px)`,
		opacity: !show3DWorld
			? 0
			: viewMode === 'screens' || viewMode === 'vaults'
				? 0.45
				: viewMode === 'external'
					? 0.38
					: 1,
		pointerEvents: show3DWorld ? 'auto' : 'none',
		cursor: viewMode !== 'engine' ? 'pointer' : 'default',
		transition: canAnimateFloor ? `transform ${flightMs}ms ${EASE}, opacity 420ms ease, box-shadow 300ms ease` : 'none',
	};

	const fl2Style: CSSProperties = {
		position: 'absolute',
		top: 0,
		left: 0,
		width: BOARD_W,
		padding: BOARD_PAD,
		borderRadius: 10,
		background: f3Colors.face,
		boxShadow: viewMode === 'vaults' ? `inset 0 0 0 1.5px ${f3Colors.stripe}` : `inset 0 0 0 1px ${f3Colors.edge}`,
		transform: `translate(calc(-50% + ${FL2_DX}px), calc(-50% + ${FL2_DY + fl2ExtraY}px)) translateZ(${Z_FLOOR_3}px)`,
		opacity: !show3DWorld
			? 0
			: viewMode === 'screens'
				? 0.35
				: viewMode === 'engine'
					? 0.5
					: viewMode === 'external'
						? 0.55
						: 1,
		pointerEvents: show3DWorld ? 'auto' : 'none',
		cursor: viewMode !== 'vaults' ? 'pointer' : 'default',
		transition: canAnimateFloor ? `transform ${flightMs}ms ${EASE}, opacity 420ms ease, box-shadow 300ms ease` : 'none',
	};

	const fl3Style: CSSProperties = {
		position: 'absolute',
		top: 0,
		left: 0,
		width: BOARD_W,
		padding: BOARD_PAD,
		borderRadius: 10,
		background: f4Colors.face,
		border: viewMode === 'external' ? `1.5px solid ${f4Colors.stripe}` : `1.5px dashed ${f4Colors.edge}`,
		transform: `translate(calc(-50% + ${FL3_DX}px), calc(-50% + ${FL3_DY + fl3ExtraY}px)) translateZ(${Z_FLOOR_4}px)`,
		opacity: !show3DWorld
			? 0
			: viewMode === 'screens'
				? 0.3
				: viewMode === 'engine'
					? 0.4
					: viewMode === 'vaults'
						? 0.55
						: 1,
		pointerEvents: show3DWorld ? 'auto' : 'none',
		cursor: viewMode !== 'external' ? 'pointer' : 'default',
		transition: canAnimateFloor
			? `transform ${flightMs}ms ${EASE}, opacity 420ms ease, border-color 300ms ease`
			: 'none',
	};

	const originLabel =
		activeScreen?.label ?? (model?.originId ? model.nodesById[model.originId]?.label : undefined) ?? 'Live screen';

	// Pulse bar shown only when the user stepped into the live room while Inspect is on.
	const recentSummary = useMemo(() => {
		if (latestTrail) {
			return latestTrail.ok
				? { ok: true, text: 'Latest change flowed cleanly through the stack.', id: latestTrail.id }
				: { ok: false, text: `Stopped: ${latestTrail.message ?? 'Refused by a rule'}`, id: latestTrail.id };
		}
		const first = writeTrails[0];
		if (first) {
			return first.outcome === 'ok'
				? { ok: true, text: `Last change: ${trailShortLabel(first)} (${first.durationMs} ms)`, id: first.id }
				: { ok: false, text: `Stopped: ${first.summary}`, id: first.id };
		}
		return { ok: true, text: 'Add or edit a record to trace it through the 3D building.', id: undefined };
	}, [latestTrail, writeTrails]);

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!show3DWorld || configOpen || liveModalOpen) return;
		if (
			(e.target as HTMLElement).closest(
				'button, input, [data-arch-node], [data-live-room], [data-ui-chrome], [data-trail-flow], [data-hud], [data-config-view]',
			)
		)
			return;
		dragRef.current = { x: e.clientX, y: e.clientY, rx: cam.rx, rz: cam.rz, moved: false };
	};
	const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!dragRef.current) return;
		const dx = e.clientX - dragRef.current.x;
		const dy = e.clientY - dragRef.current.y;
		if (!dragRef.current.moved) {
			if (Math.hypot(dx, dy) < 4) return;
			dragRef.current.moved = true;
			setSmooth(false);
			setCameraFollow(false);
			setDragging(true);
			e.currentTarget.setPointerCapture(e.pointerId);
		}
		setCam((c) => ({
			...c,
			rz: Math.max(-72, Math.min(44, (dragRef.current?.rz ?? c.rz) + dx * 0.35)),
			rx: Math.max(10, Math.min(82, (dragRef.current?.rx ?? c.rx) - dy * 0.35)),
		}));
	};
	const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		if (trailClickRef.current) {
			const { id, x, y } = trailClickRef.current;
			trailClickRef.current = null;
			if (Math.hypot(e.clientX - x, e.clientY - y) < 8) {
				startTransaction(id);
				return;
			}
		}
		const wasClick = dragRef.current && !dragRef.current.moved;
		dragRef.current = null;
		setDragging(false);
		if (wasClick && !(e.target as HTMLElement).closest('[data-floor], [data-hud], [data-trail-flow]')) {
			setPinnedNodeId(undefined);
			flyTo3D('building');
		}
	};

	const renderNode = (node: ArchNode, stripe: string, line: string, interactive = true) => {
		const isSelected = activeId === node.id;
		const isHotspotTarget = interactive && hoveredHotspotTargetId === node.id;
		const isDepFocus = interactive && activeDeps?.focusId === node.id;
		const depRel = interactive ? activeDeps?.relatedById[node.id] : undefined;
		const isDepRelated = Boolean(depRel);
		const isStuck = node.stopped > 0;
		const hasFlow = !isolatedTrailId && flowingNodeIds.has(node.id);
		const dimmed = Boolean(isolatedTrailId && hops.length > 0 && !isolatedNodeIds.has(node.id) && !isHotspotTarget);
		const depDimmed = Boolean(interactive && activeDeps && !isDepFocus && !isDepRelated && !isHotspotTarget);
		return (
			<button
				key={node.id}
				type="button"
				data-arch-node={interactive ? node.id : undefined}
				data-hotspot-target={isHotspotTarget ? 'true' : undefined}
				data-dep-focus={isDepFocus ? depMode : undefined}
				data-dep-related={depRel}
				onPointerEnter={
					interactive
						? () => {
								if (!liveModalOpen) setHoveredNodeId(node.id);
							}
						: undefined
				}
				onPointerLeave={
					interactive
						? () => {
								setHoveredNodeId((cur) => (cur === node.id ? undefined : cur));
							}
						: undefined
				}
				onClick={
					interactive
						? (e) => {
								e.stopPropagation();
								jumpToNode(node.id, true, true);
							}
						: undefined
				}
				className="relative flex min-w-[118px] flex-col gap-0.5 rounded-[6px] bg-surface px-2.5 py-1.5 text-left text-fg transition-[opacity,box-shadow]"
				style={{
					opacity: dimmed ? 0.22 : depDimmed ? 0.45 : 1,
					boxShadow:
						isHotspotTarget || isDepFocus
							? `inset 3.5px 0 0 var(--ui-accent-text), 0 0 0 2.2px var(--ui-accent-text), 0 0 0 6px color-mix(in oklch, var(--ui-accent-text) 18%, transparent)`
							: isDepRelated
								? `inset 3.5px 0 0 var(--ui-accent-text), 0 0 0 1.8px var(--ui-accent-text), 0 0 0 4px color-mix(in oklch, var(--ui-accent-text) 14%, transparent)`
								: isStuck
									? `inset 3.5px 0 0 var(--ui-danger), 0 0 0 1.8px var(--ui-danger)`
									: isSelected
										? `inset 3.5px 0 0 var(--ui-ring), 0 0 0 2px var(--ui-ring)`
										: hasFlow
											? `inset 3px 0 0 ${stripe}, inset 0 0 0 1px color-mix(in oklch, var(--ui-ring) 55%, ${line}), 0 0 0 2px color-mix(in oklch, var(--ui-ring) 14%, transparent), 0 4px 12px -6px ${scheme === 'dark' ? 'rgb(0 0 0 / 0.45)' : 'rgb(107 38 153 / 0.16)'}`
											: `inset 3px 0 0 ${stripe}, inset 0 0 0 1px ${line}, 0 3px 10px -5px ${scheme === 'dark' ? 'rgb(0 0 0 / 0.35)' : 'rgb(107 38 153 / 0.12)'}`,
				}}
			>
				<NodePorts />
				<div className="flex items-center gap-1.5">
					<BlockIcon kind={nodeIconKind(node)} size={13} className="shrink-0 opacity-75" />
					<span className="line-clamp-1 flex-1 text-[11px] leading-tight font-semibold">{node.label}</span>
					{node.shared && (
						<span title="Shared in the Library" className="shrink-0 text-muted opacity-80">
							<IconBooks size={11} />
						</span>
					)}
				</div>
				<span className="line-clamp-1 text-[9.5px] text-muted">{node.sub}</span>
				{isStuck ? (
					<span className="mt-0.5 inline-flex w-fit items-center gap-1 rounded-full bg-danger px-1.5 py-0.5 text-[9px] font-bold text-white">
						✕ {node.stopped} stuck
					</span>
				) : node.warnings?.length ? (
					<span
						title={node.warnings.join(' · ')}
						className="mt-0.5 inline-flex w-fit max-w-full items-center gap-1 rounded-full bg-warning/15 px-1.5 py-0.5 text-[9px] font-semibold text-warning"
					>
						<IconAlertTriangle size={10} className="shrink-0" />
						<span className="truncate">{node.warnings[0]}</span>
					</span>
				) : node.recordCount !== undefined ? (
					<span className="mt-0.5 inline-flex w-fit items-center rounded-full bg-subtle px-1.5 py-0.5 text-[9px] font-semibold text-muted tabular-nums">
						{node.recordCount.toLocaleString()} {node.recordCount === 1 ? 'row' : 'rows'}
					</span>
				) : node.passed > 0 ? (
					<span className="mt-0.5 inline-flex w-fit items-center rounded-full bg-success/15 px-1.5 py-0.5 text-[9px] font-semibold text-success">
						✓ {node.passed}
					</span>
				) : null}
			</button>
		);
	};

	const hudVisible =
		show3DWorld &&
		!configOpen &&
		(!liveModalOpen || liveModalPhase === 'closing') &&
		hudOpen &&
		Boolean(model && activeNode);
	const scaledIframeW = boardIframeW * boardIframeSx;
	const scaledIframeH = boardIframeH * boardIframeSy;
	const dockedSlotRadius = (8 * modalInvScale).toFixed(2);
	const dockedSlotShadow = `0 0 0 ${(2 * modalInvScale).toFixed(2)}px var(--ui-primary), 0 ${(4 * modalInvScale).toFixed(2)}px ${(6 * modalInvScale).toFixed(2)}px ${(-1 * modalInvScale).toFixed(2)}px rgb(0 0 0 / 0.1)`;

	return (
		<div
			ref={viewportRef}
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onPointerCancel={handlePointerUp}
			className={cn(
				'relative h-full w-full overflow-hidden',
				show3DWorld && (dragging ? 'cursor-grabbing select-none' : 'cursor-grab select-none'),
			)}
			style={
				inScene3D || zoomedLive
					? {
							perspective: '1700px',
							perspectiveOrigin: '50% 48%',
							touchAction: show3DWorld ? 'none' : undefined,
							background:
								scheme === 'dark'
									? 'radial-gradient(circle at 1px 1px, rgb(217 142 245 / 0.12) 1px, transparent 1.2px) 0 0 / 22px 22px, radial-gradient(60% 48% at 24% 18%, rgb(168 50 155 / 0.14), transparent 72%), radial-gradient(56% 44% at 78% 82%, rgb(44 205 245 / 0.1), transparent 72%), var(--ui-bg)'
									: 'radial-gradient(circle at 1px 1px, rgb(107 38 153 / 0.11) 1px, transparent 1.2px) 0 0 / 22px 22px, radial-gradient(62% 50% at 22% 16%, rgb(238 219 255 / 0.42), transparent 72%), radial-gradient(54% 46% at 80% 84%, rgb(204 239 255 / 0.36), transparent 72%), var(--ui-bg)',
						}
					: undefined
			}
		>
			{/* Stationary 3D architecture kept completely still behind the zoomed live view modal (pixel-matched to inBoard3D) */}
			{showLiveBg3D && (
				<div aria-hidden="true" style={bgSceneStyle}>
					<div
						style={{
							position: 'absolute',
							top: 0,
							left: 0,
							width: BOARD_W,
							padding: BOARD_PAD,
							borderRadius: 10,
							background: f1Colors.face,
							boxShadow:
								viewMode === 'screens' ? `inset 0 0 0 1.5px ${f1Colors.stripe}` : `inset 0 0 0 1px ${f1Colors.edge}`,
							transform: `translate(calc(-50% + ${FL0_DX}px), calc(-50% + ${FL0_DY + fl0ExtraY}px)) translateZ(${Z_FLOOR_1}px)`,
							opacity: viewMode === 'engine' ? 0.45 : viewMode === 'vaults' ? 0.35 : viewMode === 'external' ? 0.3 : 1,
						}}
					>
						<div
							className="absolute -top-5 left-1 rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase"
							style={{ color: f1Colors.ink }}
						>
							Floor 1 · Screens &amp; Summaries
						</div>
						<div className="grid grid-cols-[342px_minmax(0,1fr)] gap-2.5">
							<div
								className="rounded-[8px] border border-dashed border-primary/35 bg-subtle/50"
								style={{
									width: SLOT_W,
									height: slotH,
									opacity: liveModalShown ? 1 : 0,
									transition: reduced ? 'none' : 'opacity 200ms ease',
								}}
							/>
							<div className="flex flex-col gap-1.5 overflow-hidden pr-0.5" style={{ maxHeight: slotH }}>
								{f1Screens.map((n) => {
									const isCurrent = n.id === model?.originId;
									const dimmed = Boolean(isolatedTrailId && hops.length > 0 && !isolatedNodeIds.has(n.id));
									return (
										<div
											key={n.id}
											className={cn(
												'relative flex shrink-0 flex-col rounded-[6px] border px-2 py-1.5 text-left',
												isCurrent
													? 'border-primary bg-primary/10 ring-1 ring-primary/40'
													: activeId === n.id
														? 'border-ring bg-surface ring-2 ring-ring/40'
														: !isolatedTrailId && flowingNodeIds.has(n.id)
															? 'border-ring/60 bg-surface'
															: 'border-line bg-surface/95',
											)}
											style={{
												opacity: dimmed ? 0.22 : 1,
												borderLeftWidth: 3,
												borderLeftColor: isCurrent ? 'var(--ui-primary)' : f1Colors.stripe,
											}}
										>
											<span className="flex items-center gap-1.5 truncate text-[10.5px] font-semibold text-fg">
												{isCurrent && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
												<span className="truncate">{n.label}</span>
											</span>
											<span className="truncate text-[9px] text-muted">{n.sub}</span>
										</div>
									);
								})}
							</div>
						</div>
					</div>
					<div
						style={{
							position: 'absolute',
							top: 0,
							left: 0,
							width: BOARD_W,
							padding: BOARD_PAD,
							borderRadius: 10,
							background: f2Colors.face,
							boxShadow:
								viewMode === 'engine' ? `inset 0 0 0 1.5px ${f2Colors.stripe}` : `inset 0 0 0 1px ${f2Colors.edge}`,
							transform: `translate(-50%, calc(-50% + ${FL1_DY + fl1ExtraY}px)) translateZ(${Z_FLOOR_2}px)`,
							opacity: viewMode === 'screens' || viewMode === 'vaults' ? 0.45 : viewMode === 'external' ? 0.38 : 1,
						}}
					>
						<div
							className="absolute -top-5 left-1 rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase"
							style={{ color: f2Colors.ink }}
						>
							Floor 2 · Engine Room — rules, formulas &amp; automations
						</div>
						<div className="flex flex-wrap gap-2" style={{ minHeight: 72 }}>
							{f2Nodes.map((n) => renderNode(n, f2Colors.stripe, f2Colors.edge, false))}
						</div>
					</div>
					<div
						style={{
							position: 'absolute',
							top: 0,
							left: 0,
							width: BOARD_W,
							padding: BOARD_PAD,
							borderRadius: 10,
							background: f3Colors.face,
							boxShadow:
								viewMode === 'vaults' ? `inset 0 0 0 1.5px ${f3Colors.stripe}` : `inset 0 0 0 1px ${f3Colors.edge}`,
							transform: `translate(calc(-50% + ${FL2_DX}px), calc(-50% + ${FL2_DY + fl2ExtraY}px)) translateZ(${Z_FLOOR_3}px)`,
							opacity: viewMode === 'screens' ? 0.35 : viewMode === 'engine' ? 0.5 : viewMode === 'external' ? 0.55 : 1,
						}}
					>
						<div
							className="absolute -top-5 left-1 rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase"
							style={{ color: f3Colors.ink }}
						>
							Floor 3 · Data Storage
						</div>
						<div className="flex flex-wrap gap-2" style={{ minHeight: 68 }}>
							{f3Nodes.map((n) => renderNode(n, f3Colors.stripe, f3Colors.edge, false))}
						</div>
					</div>
					{hasFloor4 && (
						<div
							style={{
								position: 'absolute',
								top: 0,
								left: 0,
								width: BOARD_W,
								padding: BOARD_PAD,
								borderRadius: 10,
								background: f4Colors.face,
								border: viewMode === 'external' ? `1.5px solid ${f4Colors.stripe}` : `1.5px dashed ${f4Colors.edge}`,
								transform: `translate(calc(-50% + ${FL3_DX}px), calc(-50% + ${FL3_DY + fl3ExtraY}px)) translateZ(${Z_FLOOR_4}px)`,
								opacity: viewMode === 'screens' ? 0.3 : viewMode === 'engine' ? 0.4 : viewMode === 'vaults' ? 0.55 : 1,
							}}
						>
							<div
								className="absolute -top-5 left-1 rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase"
								style={{ color: f4Colors.ink }}
							>
								Floor 4 · External Systems — connected apps &amp; databases
							</div>
							<div className="flex flex-wrap gap-2" style={{ minHeight: 64 }}>
								{f4Nodes.map((n) => renderNode(n, f4Colors.stripe, f4Colors.edge, false))}
							</div>
						</div>
					)}
				</div>
			)}

			{/* Medium-width clickable 3D buffer around the zoomed live view — identical backdrop to Studio Configuration modals */}
			{showLiveBg3D && (
				<div
					data-zoom-backdrop
					onClick={closeLiveModal}
					className="absolute inset-0 z-15 cursor-pointer bg-subtle/45 backdrop-blur-[2px]"
					style={{
						opacity: liveModalShown ? 1 : 0,
						pointerEvents: liveModalShown ? 'auto' : 'none',
						transition: reduced ? 'none' : 'opacity 260ms ease',
					}}
				/>
			)}
			{/* ONE CONTINUOUS 3D SCENE: Floor 1 holds the ACTUAL live iframe at all times! */}
			<div style={sceneStyle}>
				{/* FLOOR 1: SCREENS & SUMMARIES (LIVE APP IS THE HERO ROOM) */}
				<div
					ref={fl0Ref}
					data-floor="screens"
					className={cn(zoomedLive && 'text-fg')}
					style={fl0Style}
					onTransitionEnd={
						liveModalPhase === 'closing'
							? (e) => {
									if (e.target === fl0Ref.current && e.propertyName === 'transform') {
										finishCloseLiveModal();
									}
								}
							: undefined
					}
					onClick={
						show3DWorld && !liveModalOpen
							? (e) => {
									e.stopPropagation();
									focusFloor('screens');
								}
							: undefined
					}
				>
					{inBoard3D && (
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								focusFloor('screens');
							}}
							className="pointer-events-auto absolute -top-5 left-1 cursor-pointer rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase hover:underline"
							style={{
								color: f1Colors.ink,
								opacity: show3DWorld ? 1 : 0,
								pointerEvents: show3DWorld ? 'auto' : 'none',
								transition: reduced ? 'none' : 'opacity 320ms ease',
							}}
						>
							Floor 1 · Screens &amp; Summaries
						</button>
					)}
					{zoomedLive && (
						<header
							data-zoom-header
							className="flex shrink-0 items-center justify-between gap-2 rounded-t-[14px] border-b border-line bg-surface px-3 text-fg"
							style={{
								height: LIVE_HEADER_H,
								opacity: liveModalShown ? 1 : 0,
								transition: modalAnimate
									? liveModalPhase === 'closing'
										? 'opacity 140ms ease'
										: 'opacity 240ms ease 80ms'
									: 'none',
							}}
						>
							<div className="flex min-w-0 items-center gap-2">
								<span className="font-mono text-[10px] font-semibold tracking-[0.08em] text-accent uppercase">
									Floor 1 · Live View
								</span>
								<span className="truncate text-sm font-semibold">{originLabel}</span>
							</div>
							<div className="flex items-center gap-2">
								{recentSummary.id && (
									<button
										type="button"
										onClick={() => startTransaction(recentSummary.id ?? '')}
										className="shrink-0 text-xs font-semibold text-accent hover:underline"
									>
										Play latest in 3D ↘
									</button>
								)}
								<Button
									size="icon-sm"
									variant="ghost"
									aria-label="Close and return to 3D view"
									onClick={closeLiveModal}
								>
									<IconX size={16} />
								</Button>
							</div>
						</header>
					)}
					<div
						className={cn(
							inBoard3D
								? 'grid grid-cols-[342px_minmax(0,1fr)] gap-2.5'
								: zoomedLive
									? 'min-h-0 flex-1 w-full'
									: 'h-full w-full',
						)}
					>
						{/* Live iframe slot — ALWAYS mounted here so flights between flat and 3D NEVER reload the app */}
						<div
							ref={liveSlotRef}
							data-live-room
							data-dep-related={
								model?.originId && activeDeps?.relatedById[model.originId]
									? activeDeps.relatedById[model.originId]
									: undefined
							}
							onClick={
								show3DWorld && !liveModalOpen
									? (e) => {
											e.stopPropagation();
											// Clicking Floor 1 from a lower focused floor moves to Floor 1 first; clicking when already on
											// Floor 1 (or overview) zooms just this view into a framed modal while the 3D stack stays still.
											if (viewMode === 'engine' || viewMode === 'vaults' || viewMode === 'external')
												focusFloor('screens');
											else openLiveModal();
										}
									: undefined
							}
							className={cn(
								'relative overflow-hidden bg-surface',
								inBoard3D
									? show3DWorld
										? model?.originId && activeDeps?.relatedById[model.originId] && activeDepHotspotIds.size === 0
											? 'cursor-pointer rounded-[8px] ring-2 ring-accent shadow-md'
											: 'cursor-pointer rounded-[8px] ring-2 ring-primary shadow-md'
										: 'rounded-none ring-0 shadow-none'
									: 'h-full w-full',
							)}
							style={
								inBoard3D
									? {
											width: SLOT_W,
											height: slotH,
											transition: canAnimateFloor ? 'border-radius 400ms ease, box-shadow 400ms ease' : 'none',
										}
									: zoomedLive
										? {
												borderRadius: liveModalShown
													? '0px 0px 14px 14px'
													: `${dockedSlotRadius}px ${dockedSlotRadius}px ${dockedSlotRadius}px ${dockedSlotRadius}px`,
												boxShadow: liveModalShown ? '0 0 0 0px transparent, 0 0 0 0px transparent' : dockedSlotShadow,
												transition: modalAnimate
													? `border-radius ${liveModalPhase === 'closing' ? 340 : 320}ms ${EASE}, box-shadow ${liveModalPhase === 'closing' ? 340 : 280}ms ${EASE}`
													: 'none',
											}
										: undefined
							}
						>
							{inBoard3D && <NodePorts />}
							{(inBoard3D || zoomedLive) && (
								<div
									className={cn(
										'pointer-events-none absolute top-0 left-0 z-20 flex items-center justify-between px-2 py-1 text-[10px] font-semibold transition-colors',
										inBoard3D ? 'right-0' : undefined,
										hoveredHotspot ? 'bg-accent text-white' : 'bg-primary/95 text-on-primary',
									)}
									style={
										zoomedLive
											? {
													width: SLOT_W,
													transform: `scale(${modalInvScale.toFixed(6)})`,
													transformOrigin: 'top left',
													opacity: liveModalShown ? 0 : 1,
													transition: modalAnimate
														? liveModalPhase === 'closing'
															? 'opacity 220ms ease 120ms'
															: 'opacity 160ms ease'
														: 'none',
												}
											: {
													opacity: show3DWorld ? 1 : 0,
													transition: reduced ? 'none' : 'opacity 300ms ease, background-color 150ms ease',
												}
									}
								>
									<span className="truncate">
										{hoveredHotspot ? `${hoveredHotspot.role}: “${hoveredHotspot.label}”` : originLabel}
									</span>
									<span className="shrink-0 opacity-95">
										{hoveredHotspot ? 'Click to configure' : 'Click to interact'}
									</span>
								</div>
							)}
							<div
								style={
									inBoard3D
										? {
												pointerEvents: 'none',
												width: boardIframeW,
												height: boardIframeH,
												transform: `scale(${boardIframeSx}, ${boardIframeSy})`,
												transformOrigin: 'top left',
											}
										: { width: '100%', height: '100%' }
								}
							>
								{children}
							</div>
							{/* Interactive data-flow button/action/component hotspots inside the live view on Floor 1 */}
							{show3DWorld &&
								!liveModalOpen &&
								(activeScreen?.hotspots ?? []).map((h) => {
									const isDepHotspot = activeDepHotspotIds.has(h.id);
									const interactiveHotspot = viewMode === 'building' || viewMode === 'screens';
									if (!interactiveHotspot && !isDepHotspot) return null;
									const isHovered = interactiveHotspot && hoveredHotspot?.id === h.id;
									const targetId = model ? resolveHotspotTarget(model, h.blockRef) : undefined;
									const targetNode = targetId && model ? model.nodesById[targetId] : undefined;
									return (
										<button
											key={h.id}
											type="button"
											data-live-hotspot={h.blockRef}
											data-live-hotspot-id={h.id}
											data-dep-hotspot={isDepHotspot ? 'true' : undefined}
											aria-label={`Configure ${h.label} ${h.role.toLowerCase()}`}
											onPointerEnter={interactiveHotspot ? () => setHoveredHotspot(h) : undefined}
											onPointerMove={
												interactiveHotspot ? () => setHoveredHotspot((cur) => (cur?.id === h.id ? cur : h)) : undefined
											}
											onPointerLeave={
												interactiveHotspot
													? () => setHoveredHotspot((cur) => (cur?.id === h.id ? undefined : cur))
													: undefined
											}
											onClick={
												interactiveHotspot
													? (e) => {
															e.stopPropagation();
															if (targetId) setSelectedId(targetId);
															if (renderEditor && machineQuery.data && findBlock(machineQuery.data, h.blockRef)) {
																openConfig({
																	blockRef: h.blockRef,
																	nodeId: targetId,
																	focus: h.focus,
																	focusLabel: h.label,
																});
															}
														}
													: undefined
											}
											className={cn(
												'group absolute z-15 rounded-[5px] transition-all',
												interactiveHotspot ? 'cursor-pointer' : 'pointer-events-none',
												isHovered || isDepHotspot
													? 'bg-accent/18 ring-2 ring-accent shadow-sm'
													: 'ring-1 ring-accent/45 hover:bg-accent/15 hover:ring-2 hover:ring-accent',
											)}
											style={{
												left: h.rect.x * scaledIframeW,
												top: h.rect.y * scaledIframeH,
												width: h.rect.w * scaledIframeW,
												height: h.rect.h * scaledIframeH,
											}}
										>
											<NodePorts />
											{isHovered && (
												<span className="pointer-events-none absolute -top-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[9px] font-semibold whitespace-nowrap text-white shadow-md">
													<IconSettings size={10} />
													{targetNode?.floor === 'engine' ? `Open “${targetNode.label}”` : `Configure “${h.label}”`}
												</span>
											)}
										</button>
									);
								})}
						</div>

						{/* All navigable screens on Floor 1 in a fixed, stable order (active screen stays highlighted in place) */}
						{inBoard3D && (
							<div
								ref={scrollListRef}
								data-scroll-list
								className="flex flex-col gap-1.5 overflow-y-auto pr-0.5"
								style={{
									maxHeight: slotH,
									opacity: show3DWorld ? 1 : 0,
									pointerEvents: show3DWorld ? 'auto' : 'none',
									transition: reduced ? 'none' : 'opacity 320ms ease',
								}}
							>
								{f1Screens.map((n) => {
									const isCurrent = n.id === model?.originId;
									const isHotspotTarget = hoveredHotspotTargetId === n.id;
									const depRel = activeDeps?.relatedById[n.id];
									const isDepRelated = Boolean(depRel);
									const readyToConfig = isCurrent && selectedId === n.id && Boolean(renderEditor);
									const dimmed = Boolean(
										isolatedTrailId && hops.length > 0 && !isolatedNodeIds.has(n.id) && !isHotspotTarget,
									);
									const depDimmed = Boolean(activeDeps && !isDepRelated && !isHotspotTarget && !isCurrent);
									return (
										<button
											key={n.id}
											type="button"
											data-arch-node={isCurrent ? undefined : n.id}
											data-hotspot-target={isHotspotTarget ? 'true' : undefined}
											data-dep-related={depRel}
											aria-current={isCurrent ? 'page' : undefined}
											onClick={(e) => {
												e.stopPropagation();
												setPinnedNodeId(undefined);
												if (readyToConfig) {
													openConfig({ blockRef: n.blockRef, nodeId: n.id });
													return;
												}
												setSelectedId(n.id);
												hudOpenRef.current = true;
												setHudOpen(true);
												if (isolatedTrailId && hops.length > 0) {
													setPlaying(false);
													setCameraFollow(false);
													const idx = hops.findIndex((h) => h.nodeId === n.id);
													if (idx >= 0) setHopIndex(idx);
												}
												if (!isCurrent) onNavigateScreen?.(n.blockRef);
												if (viewMode === 'engine' || viewMode === 'vaults' || viewMode === 'external')
													flyTo3D('screens', true);
												else {
													setSmooth(!reduced);
													setCam(presetFor(viewMode === 'in-room' ? 'building' : viewMode, true));
												}
											}}
											className={cn(
												'relative flex shrink-0 flex-col rounded-[6px] border px-2 py-1.5 text-left transition-colors hover:border-ring',
												isHotspotTarget || isDepRelated
													? 'border-accent bg-accent/10 ring-2 ring-accent'
													: isCurrent
														? 'border-primary bg-primary/10 ring-1 ring-primary/40'
														: activeId === n.id
															? 'border-ring bg-surface ring-2 ring-ring/40'
															: !isolatedTrailId && flowingNodeIds.has(n.id)
																? 'border-ring/60 bg-surface'
																: 'border-line bg-surface/95 hover:bg-surface',
											)}
											style={{
												opacity: dimmed ? 0.22 : depDimmed ? 0.45 : 1,
												borderLeftWidth: 3,
												borderLeftColor:
													isHotspotTarget || isDepRelated
														? 'var(--ui-accent-text)'
														: isCurrent
															? 'var(--ui-primary)'
															: f1Colors.stripe,
											}}
										>
											<NodePorts />
											<span className="flex items-center gap-1.5 truncate text-[10.5px] font-semibold text-fg">
												{isCurrent && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
												<span className="truncate">{n.label}</span>
											</span>
											<span className="truncate text-[9px] text-muted">{n.sub}</span>
										</button>
									);
								})}
							</div>
						)}
					</div>
					{zoomedLive && (
						<div
							aria-hidden="true"
							className="pointer-events-none absolute inset-0 z-30 rounded-[14px] border border-line shadow-2xl"
							style={{
								opacity: liveModalShown ? 1 : 0,
								transition: modalAnimate
									? liveModalPhase === 'closing'
										? 'opacity 180ms ease'
										: 'opacity 240ms ease 80ms'
									: 'none',
							}}
						/>
					)}
				</div>

				{/* FLOOR 2: ENGINE ROOM */}
				{inBoard3D && model && (
					<div
						ref={fl1Ref}
						data-floor="engine"
						style={fl1Style}
						onClick={(e) => {
							e.stopPropagation();
							focusFloor('engine');
						}}
					>
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								focusFloor('engine');
							}}
							className="pointer-events-auto absolute -top-5 left-1 cursor-pointer rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase hover:underline"
							style={{ color: f2Colors.ink }}
						>
							Floor 2 · Engine Room — rules, formulas &amp; automations
						</button>
						<div className="flex flex-wrap gap-2" style={{ minHeight: 72 }}>
							{f2Nodes.map((n) => renderNode(n, f2Colors.stripe, f2Colors.edge))}
						</div>
					</div>
				)}

				{/* FLOOR 3: DATA STORAGE */}
				{inBoard3D && model && (
					<div
						ref={fl2Ref}
						data-floor="vaults"
						style={fl2Style}
						onClick={(e) => {
							e.stopPropagation();
							focusFloor('vaults');
						}}
					>
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								focusFloor('vaults');
							}}
							className="pointer-events-auto absolute -top-5 left-1 cursor-pointer rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase hover:underline"
							style={{ color: f3Colors.ink }}
						>
							Floor 3 · Data Storage
						</button>
						<div className="flex flex-wrap gap-2" style={{ minHeight: 68 }}>
							{f3Nodes.map((n) => renderNode(n, f3Colors.stripe, f3Colors.edge))}
						</div>
					</div>
				)}

				{/* FLOOR 4: EXTERNAL SYSTEMS (shown whenever the app connects to external systems like Salesforce) */}
				{inBoard3D && model && hasFloor4 && (
					<div
						ref={fl3Ref}
						data-floor="external"
						style={fl3Style}
						onClick={(e) => {
							e.stopPropagation();
							focusFloor('external');
						}}
					>
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								focusFloor('external');
							}}
							className="pointer-events-auto absolute -top-5 left-1 cursor-pointer rounded px-1 font-mono text-[9.5px] font-bold tracking-[0.09em] uppercase hover:underline"
							style={{ color: f4Colors.ink }}
						>
							Floor 4 · External Systems — connected apps &amp; databases
						</button>
						<div className="flex flex-wrap gap-2" style={{ minHeight: 64 }}>
							{f4Nodes.map((n) => renderNode(n, f4Colors.stripe, f4Colors.edge))}
						</div>
					</div>
				)}
			</div>

			{/* Real-time 3D-projected SVG data flows (above the 3D floors so lines visibly enter, pass through, and exit each block!) */}
			{inScene3D && (
				<svg
					ref={pipesRef}
					onPointerOver={(e) => {
						const flow = (e.target as Element).closest?.('[data-trail-flow]');
						hoveredTrailIdRef.current = flow?.getAttribute('data-trail-flow') ?? undefined;
					}}
					onPointerOut={(e) => {
						const related = e.relatedTarget as Element | null;
						const flow = related?.closest?.('[data-trail-flow]');
						hoveredTrailIdRef.current = flow?.getAttribute('data-trail-flow') ?? undefined;
					}}
					onPointerDown={(e) => {
						const flow = (e.target as Element).closest?.('[data-trail-flow]');
						const id = flow?.getAttribute('data-trail-flow');
						if (id) {
							e.stopPropagation();
							trailClickRef.current = { id, x: e.clientX, y: e.clientY };
						}
					}}
					onClick={(e) => {
						const flow = (e.target as Element).closest?.('[data-trail-flow]');
						const id = flow?.getAttribute('data-trail-flow');
						if (id) {
							e.stopPropagation();
							trailClickRef.current = null;
							startTransaction(id);
						}
					}}
					className="pointer-events-none absolute inset-0 z-25 h-full w-full"
					style={{
						opacity: show3DWorld && !liveModalOpen ? 1 : 0,
						transition: reduced ? 'none' : 'opacity 260ms ease',
					}}
					role="presentation"
				/>
			)}

			{/* Minimal Zoom controls in bottom-right of 3D canvas */}
			{show3DWorld && !configOpen && (
				<div
					data-ui-chrome
					className="absolute bottom-3 z-30 flex items-center gap-1.5"
					style={{
						right: hudVisible ? hudW + 12 : 12,
						opacity: !liveModalOpen || liveModalPhase === 'closing' ? 1 : 0,
						pointerEvents: !liveModalOpen ? 'auto' : 'none',
						transition:
							reduced || resizingHud
								? 'none'
								: `right 360ms ${EASE}, opacity ${liveModalPhase === 'closing' ? '240ms ease 120ms' : '160ms ease'}`,
					}}
				>
					<Button
						size="icon-sm"
						variant="secondary"
						aria-label="Zoom out"
						onClick={() => {
							setSmooth(true);
							setCam((c) => ({ ...c, scale: Math.max(MIN_SCALE, c.scale * 0.84) }));
						}}
					>
						<IconMinus size={14} />
					</Button>
					<Button
						size="icon-sm"
						variant="secondary"
						aria-label="Zoom in"
						onClick={() => {
							setSmooth(true);
							setCam((c) => ({ ...c, scale: Math.min(MAX_SCALE, c.scale * 1.18) }));
						}}
					>
						<IconPlus size={14} />
					</Button>
					{!hudOpen && activeNode && (
						<Button
							size="sm"
							variant="secondary"
							onClick={() => {
								hudOpenRef.current = true;
								setHudOpen(true);
								if (viewMode !== 'in-room') {
									setSmooth(true);
									setCam(presetFor(viewMode, true));
								}
							}}
						>
							Data &amp; Flow
						</Button>
					)}
				</div>
			)}

			{/* Docked right-edge resizable Data & Flow HUD overlay (slides smoothly without resizing the 3D viewport!) */}
			{model && activeNode && (
				<div
					data-hud
					className="absolute top-0 right-0 bottom-0 z-35"
					style={{
						width: hudW,
						transform: hudVisible ? 'translateX(0)' : `translateX(${hudW + 16}px)`,
						opacity: hudVisible ? 1 : 0,
						pointerEvents: hudVisible && !liveModalOpen ? 'auto' : 'none',
						transition: reduced || resizingHud ? 'none' : `transform 420ms ${EASE}, opacity 280ms ease`,
					}}
				>
					<InspectHud
						model={model}
						node={activeNode}
						width={hudW}
						resizing={resizingHud}
						transactions={writeTrails}
						isolatedTrailId={isolatedTrailId}
						isolatedTrail={isolatedTrailQuery.data}
						isolatedLoading={isolatedTrailQuery.isPending}
						hops={hops}
						hopIndex={hopIndex}
						playing={playing}
						onSelectTransaction={startTransaction}
						onExitIsolation={exitIsolation}
						onTogglePlay={() => {
							if (hopIndex >= hops.length - 1) {
								setHopIndex(0);
								hopStartedRef.current = performance.now();
								setCameraFollow(true);
								setPlaying(true);
							} else {
								setPlaying((p) => !p);
							}
						}}
						onStep={(idx) => {
							setPlaying(false);
							setCameraFollow(true);
							setHopIndex(idx);
						}}
						onResizeStart={handleHudResizeStart}
						onResetWidth={resetHudWidth}
						onClose={() => {
							hudOpenRef.current = false;
							setHudOpen(false);
							if (viewMode !== 'in-room') {
								setSmooth(true);
								setCam(presetFor(viewMode, false));
							}
						}}
					/>
				</div>
			)}

			{/* Framed Studio Configuration view inside a medium 3D buffer — clicking the outer buffer or Close (×) returns to 3D */}
			{configView && configBlock && renderEditor && (
				<div
					data-config-backdrop
					onClick={(e) => {
						if (e.target === e.currentTarget) closeConfig();
					}}
					className="absolute inset-0 z-45 cursor-pointer bg-subtle/45 backdrop-blur-[2px]"
					style={{
						padding: ZOOM_PAD,
						opacity: configShown ? 1 : 0,
						transition: reduced ? 'none' : 'opacity 260ms ease',
					}}
				>
					<section
						data-config-view
						aria-label={`Configure ${configBlock.label}`}
						className="flex h-full w-full cursor-default flex-col overflow-hidden rounded-[14px] border border-line bg-surface text-fg shadow-2xl"
						style={{
							transform: configShown
								? 'perspective(1700px) scale(1) rotateX(0deg)'
								: 'perspective(1700px) scale(0.86) rotateX(10deg)',
							transition: reduced ? 'none' : `transform 360ms ${EASE}`,
						}}
					>
						<header
							className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4 text-fg"
							style={{ height: LIVE_HEADER_H }}
						>
							<div className="flex min-w-0 flex-1 items-center gap-2">
								{prevConfigBlock && (
									<button
										type="button"
										onClick={stepBackConfig}
										className="inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-0.5 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
										aria-label={`Back to ${prevConfigBlock.label}`}
									>
										<IconArrowLeft size={13} />
										<span className="max-w-[140px] truncate">{prevConfigBlock.label}</span>
									</button>
								)}
								{prevConfigBlock && <span className="text-muted/50">/</span>}
								<span
									className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.08em] uppercase"
									style={{ color: FLOOR_COLORS[configFloor][scheme].ink }}
								>
									<span
										className="size-2 rounded-full"
										style={{ background: FLOOR_COLORS[configFloor][scheme].stripe }}
									/>
									{FLOOR_LABEL[configFloor]}
								</span>
								{!hasHeroIdentityCard(configBlock) && (
									<>
										<span className="text-muted/50">/</span>
										<span className="inline-flex min-w-0 items-center gap-1.5">
											<BlockIcon kind={configBlock.kind} size={14} className="shrink-0 opacity-75" />
											<h2 className="truncate text-sm leading-tight font-semibold">{configBlock.label}</h2>
										</span>
									</>
								)}
								{configView.focusLabel && (
									<Chip color="indigo">
										{configView.focus === 'submit-button'
											? `Button: “${configView.focusLabel}”`
											: configView.focusLabel}
									</Chip>
								)}
								{configBlock.shared && <Chip color="indigo">Shared building block</Chip>}
							</div>
							<Button size="icon-sm" variant="ghost" aria-label="Close and return to 3D view" onClick={closeConfig}>
								<IconX size={16} />
							</Button>
						</header>

						<div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_288px]">
							<div data-bay-editor className="min-h-0 overflow-auto p-5">
								{renderEditor(configBlock, {
									node: configNode,
									focus: configView.focus,
									focusLabel: configView.focusLabel,
									onOpenBlock: (ref) => navigateConfig({ blockRef: ref }),
								})}
							</div>
							<aside
								aria-label="Dependencies"
								className="flex min-h-0 flex-col gap-3.5 overflow-auto border-line p-4 text-xs max-md:border-t md:border-l md:bg-subtle/40"
							>
								<div className="flex items-center justify-between gap-2">
									<span className="font-mono text-[10px] font-semibold tracking-[0.08em] text-muted uppercase">
										Dependencies
									</span>
									<span className="text-[11px] text-muted">Click to jump</span>
								</div>
								{configBlock.shared && configBlock.usedBy?.length ? (
									<Text size="xs" muted>
										Also in {configBlock.usedBy.join(', ')}. Changes apply there too.
									</Text>
								) : null}
								{configBlock.warnings?.map((w) => (
									<div
										key={w}
										className="flex gap-2 rounded-control border border-warning/40 bg-warning/10 px-2.5 py-2"
									>
										<IconAlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
										<span>{w}</span>
									</div>
								))}
								{configWired.usedBy.length > 0 && (
									<div>
										<div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold tracking-wider text-muted uppercase">
											<IconArrowUpRight size={12} />
											Used by
										</div>
										<div className="flex flex-col gap-1.5">
											{configWired.usedBy.map((b) => {
												const targetFloor = blockFloor(b);
												const fc = FLOOR_COLORS[targetFloor][scheme];
												const delta = FLOOR_RANK[targetFloor] - FLOOR_RANK[configFloor];
												const dir = delta < 0 ? '↑' : delta > 0 ? '↓' : '→';
												return (
													<button
														key={b.ref}
														type="button"
														onClick={() => navigateConfig({ blockRef: b.ref })}
														className="flex flex-col gap-1 rounded-[7px] border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-ring hover:bg-hover"
														style={{ borderLeftWidth: 3, borderLeftColor: fc.stripe }}
													>
														<div className="flex items-center gap-2">
															<BlockIcon kind={b.kind} size={14} className="shrink-0 opacity-75" />
															<span className="min-w-0 flex-1 truncate font-semibold">{b.label}</span>
														</div>
														<div className="flex flex-wrap items-center gap-1.5 pl-[22px] text-[10px]">
															<span
																className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono font-semibold"
																style={{ background: fc.face, color: fc.ink, border: `1px solid ${fc.edge}` }}
															>
																<span>{dir}</span>
																<span>{FLOOR_SHORT_LABEL[targetFloor]}</span>
															</span>
															<span className="text-muted">{KIND_WORDS[b.kind].one}</span>
														</div>
													</button>
												);
											})}
										</div>
									</div>
								)}
								{configWired.uses.length > 0 && (
									<div>
										<div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold tracking-wider text-muted uppercase">
											<IconArrowDownRight size={12} />
											Uses
										</div>
										<div className="flex flex-col gap-1.5">
											{configWired.uses.map((b) => {
												const targetFloor = blockFloor(b);
												const fc = FLOOR_COLORS[targetFloor][scheme];
												const delta = FLOOR_RANK[targetFloor] - FLOOR_RANK[configFloor];
												const dir = delta < 0 ? '↑' : delta > 0 ? '↓' : '→';
												return (
													<button
														key={b.ref}
														type="button"
														onClick={() => navigateConfig({ blockRef: b.ref })}
														className="flex flex-col gap-1 rounded-[7px] border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-ring hover:bg-hover"
														style={{ borderLeftWidth: 3, borderLeftColor: fc.stripe }}
													>
														<div className="flex items-center gap-2">
															<BlockIcon kind={b.kind} size={14} className="shrink-0 opacity-75" />
															<span className="min-w-0 flex-1 truncate font-semibold">{b.label}</span>
														</div>
														<div className="flex flex-wrap items-center gap-1.5 pl-[22px] text-[10px]">
															<span
																className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono font-semibold"
																style={{ background: fc.face, color: fc.ink, border: `1px solid ${fc.edge}` }}
															>
																<span>{dir}</span>
																<span>{FLOOR_SHORT_LABEL[targetFloor]}</span>
															</span>
															<span className="text-muted">{KIND_WORDS[b.kind].one}</span>
														</div>
													</button>
												);
											})}
										</div>
									</div>
								)}
								{configWired.usedBy.length === 0 && configWired.uses.length === 0 && (
									<Text size="xs" muted>
										Not linked to other blocks yet.
									</Text>
								)}
							</aside>
						</div>
					</section>
				</div>
			)}
		</div>
	);
}
