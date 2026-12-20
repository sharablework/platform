/**
 * Shared split-pane chrome for the workspace home and the Build with AI screen (§10.9): both keep the left pane
 * at the same user-chosen width so moving between them never jumps.
 */
import { useEffect, useRef, useState } from 'react';

export interface Conversation {
	id: string;
	title: string;
	app_slug: string | null;
	updated_at: string;
}

const WIDTH_KEY = 'sharable.buildChatWidth';
const MIN_WIDTH = 340;
const DEFAULT_WIDTH = 440;
const maxWidth = () => Math.max(MIN_WIDTH, Math.min(760, window.innerWidth - 420));
const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, w)));

function savedWidth(): number {
	try {
		const w = Number(localStorage.getItem(WIDTH_KEY));
		return w ? clampWidth(w) : DEFAULT_WIDTH;
	} catch {
		return DEFAULT_WIDTH;
	}
}

export function useBuildPaneWidth(): [number, (w: number) => void] {
	const [width, setWidth] = useState(savedWidth);
	useEffect(() => {
		try {
			localStorage.setItem(WIDTH_KEY, String(width));
		} catch {
			// Private windows may refuse: the width just isn't kept.
		}
	}, [width]);
	return [width, setWidth];
}

/** The handle between the left pane and the main card: drag it, or use the arrow keys; a double click puts it back. */
export function ResizeHandle({
	width,
	onWidth,
	onDragging,
	collapsed = false,
	label = 'Resize the chat',
}: {
	width: number;
	onWidth: (w: number) => void;
	onDragging?: (dragging: boolean) => void;
	collapsed?: boolean;
	label?: string;
}) {
	const from = useRef<{ x: number; width: number } | null>(null);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a vertical splitter has no element of its own; separator is its role
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={label}
			aria-valuenow={width}
			aria-valuemin={MIN_WIDTH}
			aria-valuemax={maxWidth()}
			aria-hidden={collapsed || undefined}
			tabIndex={collapsed ? -1 : 0}
			data-collapsed={collapsed || undefined}
			className="sharable-resize"
			onPointerDown={(e) => {
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				from.current = { x: e.clientX, width };
				onDragging?.(true);
			}}
			onPointerMove={(e) => {
				if (from.current) onWidth(clampWidth(from.current.width + e.clientX - from.current.x));
			}}
			onPointerUp={() => {
				from.current = null;
				onDragging?.(false);
			}}
			onPointerCancel={() => {
				from.current = null;
				onDragging?.(false);
			}}
			onDoubleClick={() => onWidth(clampWidth(DEFAULT_WIDTH))}
			onKeyDown={(e) => {
				if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
					e.preventDefault();
					onWidth(clampWidth(width + (e.key === 'ArrowLeft' ? -24 : 24)));
				}
			}}
		/>
	);
}
