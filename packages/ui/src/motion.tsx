/**
 * Motion (§7.9.3): named presets, never per-view timings. The theme's motion level scales them; a system that asks
 * for reduced motion gets fades only, and no celebrations. Only transform and opacity animate.
 */
import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { cn } from './cn.ts';

function subscribeReduced(cb: () => void) {
	const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
	mq.addEventListener('change', cb);
	return () => mq.removeEventListener('change', cb);
}

/** Whether the system asks for reduced motion. */
export function useReducedMotion(): boolean {
	return useSyncExternalStore(
		subscribeReduced,
		() => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
		() => false,
	);
}

export type MotionLevel = 'subtle' | 'standard' | 'lively';

const MotionCtx = createContext<MotionLevel>('standard');
export const MotionLevelProvider = MotionCtx.Provider;

/** Distances and springiness per level. */
const LEVEL = {
	subtle: { distance: 0.75, bounce: 0, time: 0.9 },
	standard: { distance: 1, bounce: 0.2, time: 1 },
	lively: { distance: 1.3, bounce: 0.4, time: 1.1 },
} as const;

/** The presets' timings in seconds (§7.9.3); the CSS in styles.css uses the same. */
export const PRESETS = {
	enter: { duration: 0.26, rise: 12, stagger: 0.03, total: 0.4 },
	exit: { duration: 0.16 },
	layout: { duration: 0.32 },
	panel: { duration: 0.3, distance: 24 },
	highlight: { duration: 0.9 },
	count: { duration: 0.5 },
	draw: { duration: 0.6 },
} as const;

export interface MotionSettings {
	level: MotionLevel;
	reduced: boolean;
	/** How far things move, 0 when reduced. */
	distance: number;
	bounce: number;
	/** Multiplies every duration. */
	time: number;
	celebrate: boolean;
}

export function useMotionSettings(): MotionSettings {
	const level = useContext(MotionCtx);
	const reduced = useReducedMotion();
	const l = LEVEL[level];
	return {
		level,
		reduced,
		distance: reduced ? 0 : l.distance,
		bounce: reduced ? 0 : l.bounce,
		time: l.time,
		celebrate: level === 'lively' && !reduced,
	};
}

/** `enter`: fade in and rise; `index` staggers a list, capped so the whole list is in within 300 ms. */
export function enterMotion(m: MotionSettings, index = 0, animateIn = true) {
	const p = PRESETS.enter;
	const delay = Math.min(index * p.stagger, p.total - p.duration);
	return {
		initial: animateIn ? { opacity: 0, y: p.rise * m.distance } : false,
		animate: { opacity: 1, y: 0 },
		exit: { opacity: 0, transition: { duration: PRESETS.exit.duration } },
		transition: { duration: p.duration, delay: Math.max(0, delay), ease: [0.2, 0, 0, 1] as const },
	} as const;
}

/** `layout`: reordering and moving between columns. */
export function layoutTransition(m: MotionSettings) {
	return m.reduced ? { duration: 0 } : { type: 'spring' as const, duration: PRESETS.layout.duration, bounce: m.bounce };
}

/** `panel`: side panels, menus and dialogs, from a side. */
export function panelMotion(m: MotionSettings, from: 'right' | 'bottom' | 'top' = 'right') {
	const d = PRESETS.panel.distance * m.distance;
	const offset = from === 'right' ? { x: d } : from === 'bottom' ? { y: d } : { y: -d };
	return {
		initial: { opacity: 0, ...offset },
		animate: { opacity: 1, x: 0, y: 0 },
		exit: { opacity: 0, ...offset, transition: { duration: PRESETS.exit.duration } },
		transition: { duration: PRESETS.panel.duration, ease: [0.2, 0, 0, 1] as const },
	} as const;
}

/**
 * Fades and rises in on mount (the `enter` preset, in CSS: no animation library in the runtime's bundle). Pass
 * `animateIn={false}` for things that arrive by scrolling or paging.
 */
export function Appear({
	index = 0,
	animateIn = true,
	className,
	children,
	as = 'div',
}: {
	index?: number;
	animateIn?: boolean;
	className?: string;
	children: ReactNode;
	as?: 'div' | 'li' | 'section';
}) {
	const C = as;
	const p = PRESETS.enter;
	const delay = Math.max(0, Math.min(index * p.stagger, p.total - p.duration));
	return (
		<C
			className={cn(animateIn && 'animate-enter', className)}
			style={animateIn ? { animationDelay: `${delay * 1000}ms` } : undefined}
		>
			{children}
		</C>
	);
}

/** `count`: a number counts up to its new value. */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
	const m = useMotionSettings();
	const [shown, setShown] = useState(m.reduced ? value : 0);
	const from = useRef(m.reduced ? value : 0);
	useEffect(() => {
		if (m.reduced) {
			setShown(value);
			from.current = value;
			return;
		}
		const start = performance.now();
		const a = from.current;
		const ms = PRESETS.count.duration * 1000;
		let frame = 0;
		const tick = (now: number) => {
			const t = Math.min(1, (now - start) / ms);
			const eased = 1 - (1 - t) ** 3;
			setShown(a + (value - a) * eased);
			if (t < 1) frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		from.current = value;
		return () => cancelAnimationFrame(frame);
	}, [value, m.reduced]);
	const display = shown === value ? value : Number.isInteger(value) ? Math.round(shown) : shown;
	return <span className="tabular">{format(display)}</span>;
}

let lastCelebration = 0;

/** `celebrate`: one short burst of confetti, at most once a minute, lively themes only (the caller checks). */
export function celebrate(origin?: { x: number; y: number }, colors: string[] = []): void {
	if (typeof window === 'undefined' || Date.now() - lastCelebration < 60_000) return;
	if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
	lastCelebration = Date.now();
	const canvas = document.createElement('canvas');
	const dpr = window.devicePixelRatio || 1;
	canvas.width = window.innerWidth * dpr;
	canvas.height = window.innerHeight * dpr;
	Object.assign(canvas.style, {
		position: 'fixed',
		inset: '0',
		width: '100%',
		height: '100%',
		pointerEvents: 'none',
		zIndex: '9999',
	});
	document.body.appendChild(canvas);
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		canvas.remove();
		return;
	}
	const ox = (origin?.x ?? window.innerWidth / 2) * dpr;
	const oy = (origin?.y ?? window.innerHeight / 3) * dpr;
	const palette = colors.length ? colors : ['#6366f1', '#14b8a6', '#f59e0b', '#f43f5e', '#8b5cf6'];
	const bits = Array.from({ length: 90 }, (_, i) => {
		const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9;
		const speed = (6 + Math.random() * 8) * dpr;
		return {
			x: ox,
			y: oy,
			vx: Math.cos(angle) * speed,
			vy: Math.sin(angle) * speed,
			r: Math.random() * Math.PI,
			vr: (Math.random() - 0.5) * 0.4,
			w: (4 + Math.random() * 5) * dpr,
			h: (6 + Math.random() * 8) * dpr,
			color: palette[i % palette.length],
		};
	});
	const start = performance.now();
	const frame = (now: number) => {
		const t = now - start;
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		for (const b of bits) {
			b.vy += 0.35 * dpr;
			b.vx *= 0.985;
			b.x += b.vx;
			b.y += b.vy;
			b.r += b.vr;
			ctx.save();
			ctx.globalAlpha = Math.max(0, 1 - t / 1400);
			ctx.translate(b.x, b.y);
			ctx.rotate(b.r);
			ctx.fillStyle = b.color;
			ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
			ctx.restore();
		}
		if (t < 1400) requestAnimationFrame(frame);
		else canvas.remove();
	};
	requestAnimationFrame(frame);
}

/** The theme's spring for script animations, read from the element's CSS (set by the AppRoot). */
function springOf(el: Element): string {
	return getComputedStyle(el).getPropertyValue('--ui-spring').trim() || 'cubic-bezier(0.2, 0, 0, 1)';
}

function timeOf(el: Element): number {
	return Number(getComputedStyle(el).getPropertyValue('--ui-motion-time')) || 1;
}

const reducedNow = () =>
	typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/**
 * `layout` (FLIP, §7.9.3): items marked `data-flip="<key>"` inside `container` glide from where they were to where
 * they are now, whenever `trigger` changes (an order, a filter, a column). Positions are measured after every
 * render; items that are new simply appear (give them `animate-enter`). At most `max` items move.
 * Pass `skip` to record one item's new position without gliding it (e.g. a card the user just dropped there).
 */
export function useFlip(
	container: RefObject<HTMLElement | null>,
	trigger: unknown,
	max = 60,
	skip?: RefObject<string | null>,
): void {
	const last = useRef(new Map<string, { x: number; y: number }>());
	const lastTrigger = useRef(trigger);
	useLayoutEffect(() => {
		const el = container.current;
		if (!el) return;
		const box = el.getBoundingClientRect();
		const next = new Map<string, { x: number; y: number }>();
		const moves: [HTMLElement, number, number][] = [];
		const changed = lastTrigger.current !== trigger;
		lastTrigger.current = trigger;
		const skipped = changed && skip ? skip.current : null;
		if (changed && skip) skip.current = null;
		for (const item of el.querySelectorAll<HTMLElement>('[data-flip]')) {
			const r = item.getBoundingClientRect();
			const p = { x: r.left - box.left + el.scrollLeft, y: r.top - box.top + el.scrollTop };
			const key = item.dataset.flip ?? '';
			next.set(key, p);
			const was = last.current.get(key);
			if (changed && key !== skipped && was && (Math.abs(was.x - p.x) > 0.5 || Math.abs(was.y - p.y) > 0.5))
				moves.push([item, was.x - p.x, was.y - p.y]);
		}
		last.current = next;
		if (!moves.length || moves.length > max || reducedNow()) return;
		const easing = springOf(el);
		const duration = PRESETS.layout.duration * 1000 * timeOf(el);
		for (const [item, dx, dy] of moves)
			item.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration, easing, composite: 'add' });
	});
}

/** `layout` for one element whose position is known (a virtualized row): glide `by` px vertically into place. */
export function glide(el: Element, by: number): void {
	if (!by || reducedNow()) return;
	el.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], {
		duration: PRESETS.layout.duration * 1000 * timeOf(el),
		easing: springOf(el),
		composite: 'add',
	});
}

/** `refuse`: a short shake of an element (and nothing under reduced motion; the red tint says enough). */
export function shake(el: Element | null | undefined): void {
	if (!el || reducedNow()) return;
	const m = Number(getComputedStyle(el).getPropertyValue('--ui-motion')) || 1;
	el.animate(
		[0, -6, 5, -3, 2, 0].map((x) => ({ translate: `${x * m}px 0` })),
		{ duration: 320 * timeOf(el), easing: 'ease-in-out', composite: 'add' },
	);
}

/** Resolves when `ready()` is true, or after `ms` whatever happens (polled; rendering is paused meanwhile). */
function until(ready: () => boolean, ms: number): Promise<void> {
	const end = performance.now() + ms;
	return new Promise((done) => {
		const check = () => (ready() || performance.now() > end ? done() : setTimeout(check, 8));
		check();
	});
}

/**
 * Run a change inside a View Transition (§7.9.3). The router renders its changes a moment later, so the transition
 * waits until `ready()` says the new view is there (at most 250 ms) before animating to it. Without View
 * Transitions, or when the system asks for reduced motion and nothing is named, the change simply happens.
 */
export function viewTransition(
	update: () => void,
	opts: { ready?: () => boolean; before?: () => void; after?: () => void } = {},
): void {
	const doc = document as Document & {
		startViewTransition?: (cb: () => Promise<void> | void) => { finished: Promise<void> };
	};
	if (!doc.startViewTransition) {
		update();
		return;
	}
	const t = doc.startViewTransition(async () => {
		opts.before?.();
		flushSync(update);
		if (opts.ready) await until(opts.ready, 250);
	});
	if (opts.after) void t.finished.finally(opts.after);
}

/** `reveal`: becomes true once the element has scrolled into view (and stays true). */
export function useReveal<T extends Element>(): [RefObject<T | null>, boolean] {
	const ref = useRef<T>(null);
	const [shown, setShown] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el || shown) return;
		if (typeof IntersectionObserver === 'undefined') {
			setShown(true);
			return;
		}
		const io = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setShown(true);
					io.disconnect();
				}
			},
			{ rootMargin: '0px 0px -40px 0px' },
		);
		io.observe(el);
		return () => io.disconnect();
	}, [shown]);
	return [ref, shown];
}

/** `reveal`: enters when it scrolls into view, once; `index` staggers what is in view together. */
export function Reveal({
	index = 0,
	className,
	children,
}: {
	index?: number;
	className?: string;
	children: ReactNode;
}) {
	const [ref, shown] = useReveal<HTMLDivElement>();
	return (
		<div
			ref={ref}
			className={cn(className, shown ? 'animate-enter' : 'opacity-0')}
			style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
		>
			{children}
		</div>
	);
}

/** `expand`: grows to its content's height when open, and shrinks away when closed. */
export function Expand({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
	return (
		<div className={cn('expand', className)} data-open={open} inert={!open || undefined}>
			<div>{children}</div>
		</div>
	);
}

/** `confirm`: a check that draws itself in, pops and fades (beside something just saved). */
export function Confirm({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			aria-hidden
			className={cn('animate-confirm pointer-events-none size-4 text-success', className)}
			fill="none"
			stroke="currentColor"
			strokeWidth={2.2}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M3.5 8.5l3 3 6-7" className="animate-draw" />
		</svg>
	);
}

/**
 * `sparkle`: a small burst of dots from an element that just completed something. Lively themes only (the caller
 * checks `useMotionSettings().celebrate`); never under reduced motion.
 */
export function sparkle(el: Element | null | undefined, colors: string[] = []): void {
	if (!el || reducedNow()) return;
	const r = el.getBoundingClientRect();
	const host = document.createElement('div');
	Object.assign(host.style, {
		position: 'fixed',
		left: `${r.left + r.width / 2}px`,
		top: `${r.top + r.height / 2}px`,
		width: '0',
		height: '0',
		pointerEvents: 'none',
		zIndex: '9999',
	});
	document.body.appendChild(host);
	const palette = colors.length ? colors : ['var(--ui-primary)', 'var(--ui-success)', 'var(--ui-warning)'];
	const n = 10;
	let done = 0;
	for (let i = 0; i < n; i++) {
		const dot = document.createElement('span');
		const size = 4 + (i % 3);
		Object.assign(dot.style, {
			position: 'absolute',
			width: `${size}px`,
			height: `${size}px`,
			marginLeft: `${-size / 2}px`,
			marginTop: `${-size / 2}px`,
			borderRadius: '999px',
			background: palette[i % palette.length],
		});
		host.appendChild(dot);
		const angle = (i / n) * Math.PI * 2 + Math.random() * 0.4;
		const dist = 18 + Math.random() * 14;
		dot
			.animate(
				[
					{ translate: '0 0', scale: 0.4, opacity: 1 },
					{ translate: `${Math.cos(angle) * dist}px ${Math.sin(angle) * dist}px`, scale: 1, opacity: 0 },
				],
				{ duration: 520 + Math.random() * 160, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'forwards' },
			)
			.finished.then(() => {
				done += 1;
				if (done === n) host.remove();
			});
	}
}

export { AnimatePresence, LayoutGroup, motion } from 'motion/react';
