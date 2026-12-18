/**
 * Settings beside what they change (§7.8): design mode opens a block's, a page's or the Add tile's settings in a small
 * popover next to it, so the page keeps its full width and the builder's eye stays on the part being changed. It sits
 * beside the part when there's room, and over its right edge when the part is as wide as the page. It follows the part
 * as the page scrolls, and closes on Esc or a click elsewhere on the page.
 *
 * The Studio's editors are Mantine, so this is too, outside the app's theme. Mantine's own dropdowns (a Select's
 * options, a date picker) open in portals of their own: clicks in them are part of the popover, not outside it.
 */
import { CloseButton, Paper, ScrollArea } from '@mantine/core';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { POPOVER_WIDTH, placePopover } from './place-popover.ts';

const EDGE = 8;

export function DesignPopover({
	anchor,
	label,
	onClose,
	children,
}: {
	anchor: HTMLElement;
	label: string;
	onClose: () => void;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [at, setAt] = useState<{ top: number; left: number } | null>(null);
	const close = useRef(onClose);
	close.current = onClose;

	// Follow the part: on scroll anywhere, on resize, and when either changes size.
	useLayoutEffect(() => {
		let frame = 0;
		const place = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				if (!anchor.isConnected) return close.current();
				const h = ref.current?.offsetHeight ?? 0;
				setAt(placePopover(anchor.getBoundingClientRect(), h, { width: innerWidth, height: innerHeight }));
			});
		};
		place();
		const ro = new ResizeObserver(place);
		ro.observe(anchor);
		if (ref.current) ro.observe(ref.current);
		addEventListener('scroll', place, true);
		addEventListener('resize', place);
		return () => {
			cancelAnimationFrame(frame);
			ro.disconnect();
			removeEventListener('scroll', place, true);
			removeEventListener('resize', place);
		};
	}, [anchor]);

	// Esc, or a click outside the popover, the part and Mantine's dropdowns, closes it; focus goes back where it was.
	useEffect(() => {
		const before = document.activeElement as HTMLElement | null;
		ref.current?.focus({ preventScroll: true });
		const inside = (t: EventTarget | null) =>
			t instanceof Node &&
			(ref.current?.contains(t) ||
				anchor.contains(t) ||
				(t instanceof Element && Boolean(t.closest('[data-portal], [data-sonner-toaster]'))));
		const down = (e: PointerEvent) => {
			if (!inside(e.target)) close.current();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			// Esc in one of Mantine's open dropdowns closes that first.
			if (document.querySelector('[data-portal] [data-combobox-dropdown], [data-portal] [role="listbox"]')) return;
			close.current();
			if (before?.isConnected) before.focus({ preventScroll: true });
		};
		document.addEventListener('pointerdown', down, true);
		document.addEventListener('keydown', key);
		return () => {
			document.removeEventListener('pointerdown', down, true);
			document.removeEventListener('keydown', key);
		};
	}, [anchor]);

	return createPortal(
		<Paper
			ref={ref}
			role="dialog"
			aria-label={label}
			tabIndex={-1}
			withBorder
			shadow="lg"
			radius="md"
			data-design-popover
			style={{
				position: 'fixed',
				top: at?.top ?? 0,
				left: at?.left ?? 0,
				width: POPOVER_WIDTH,
				maxWidth: `calc(100vw - ${EDGE * 2}px)`,
				zIndex: 250,
				visibility: at ? 'visible' : 'hidden',
				outline: 'none',
				display: 'flex',
				flexDirection: 'column',
				maxHeight: 'min(70vh, calc(100dvh - 16px))',
			}}
		>
			<CloseButton
				size="sm"
				aria-label="Close settings"
				onClick={onClose}
				style={{ position: 'absolute', top: 10, right: 10, zIndex: 1 }}
			/>
			<ScrollArea.Autosize mah="min(70vh, calc(100dvh - 16px))" type="auto">
				<div style={{ padding: 16, paddingRight: 40 }}>{children}</div>
			</ScrollArea.Autosize>
		</Paper>,
		document.body,
	);
}
