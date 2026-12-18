/**
 * Design mode's handles (§7.8), shown only while a builder edits the preview. "Edit" opens a part of the app in the
 * Studio's design panel; the gear opens settings in a popover beside the part, so the page keeps its full width.
 */

import { cn, Tooltip } from '@sharablework/ui';
import { IconPencil, IconRadar, IconSettings } from '@tabler/icons-react';
import { type ReactNode, useRef } from 'react';
import { type DesignTarget, sameTarget, useRuntimeEnv } from './env.tsx';

export function DesignHandle({ target, label = 'Edit' }: { target: DesignTarget; label?: string }) {
	const env = useRuntimeEnv();
	if (!env.design) return null;
	const active = sameTarget(env.design.target, target);
	return (
		<button
			type="button"
			onClick={(e) => {
				e.stopPropagation();
				env.design?.select(target);
			}}
			className={cn(
				'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors',
				active ? 'border-transparent text-white' : 'border-dashed hover:brightness-95',
			)}
			style={
				active
					? { background: 'var(--chip-orange-dot)' }
					: {
							borderColor: 'var(--chip-orange-dot)',
							color: 'var(--chip-orange-fg)',
							background: 'var(--chip-orange-bg)',
						}
			}
		>
			<IconPencil className="size-3" />
			{label}
		</button>
	);
}

/** A small settings button: opens the target's settings in a popover anchored to the button's parent. */
export function DesignGear({ target, label }: { target: DesignTarget; label: string }) {
	const env = useRuntimeEnv();
	const ref = useRef<HTMLButtonElement>(null);
	if (!env.design) return null;
	const active = sameTarget(env.design.target, target);
	return (
		<Tooltip label={label}>
			<button
				ref={ref}
				type="button"
				aria-label={label}
				aria-pressed={active}
				onClick={(e) => {
					e.stopPropagation();
					if (active) env.design?.select(undefined);
					else env.design?.select(target, ref.current ?? undefined);
				}}
				className={cn(
					'inline-flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors',
					active ? 'border-transparent text-white' : 'border-dashed hover:brightness-95',
				)}
				style={
					active
						? { background: 'var(--chip-orange-dot)' }
						: {
								borderColor: 'var(--chip-orange-dot)',
								color: 'var(--chip-orange-fg)',
								background: 'var(--chip-orange-bg)',
							}
				}
			>
				<IconSettings className="size-4" />
			</button>
		</Tooltip>
	);
}

/** Inspect mode's inline pill: sits beside headings without getting in the way of normal end-user clicks. */
export function InspectHandle({ blockRef, label }: { blockRef: string; label: string }) {
	const env = useRuntimeEnv();
	if (!env.inspect) return null;
	return (
		<button
			type="button"
			data-inspect-ref={blockRef}
			onClick={(e) => {
				e.stopPropagation();
				env.inspect?.open(blockRef, label);
			}}
			className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-transform hover:scale-105"
			style={{
				borderColor: 'var(--chip-sky-dot)',
				color: 'var(--chip-sky-fg)',
				background: 'var(--chip-sky-bg)',
			}}
		>
			<IconRadar className="size-3" />
			Inspect
		</button>
	);
}

/**
 * Inspect mode's non-blocking hover frame around a component on a page: end-user clicks inside work as normal, while
 * hovering softly outlines the piece in sky blue and offers an "Inspect" pill in the corner.
 */
export function InspectBox({ blockRef, label, children }: { blockRef?: string; label: string; children: ReactNode }) {
	const env = useRuntimeEnv();
	if (!env.inspect || !blockRef) return <>{children}</>;
	return (
		<div
			data-inspect-ref={blockRef}
			className="group/insp relative rounded-ui transition-shadow hover:ring-2 hover:ring-ring/70"
		>
			<button
				type="button"
				onClick={(e) => {
					e.stopPropagation();
					env.inspect?.open(blockRef, label);
				}}
				className="pointer-events-auto absolute -top-2.5 right-2 z-20 inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[11px] font-semibold opacity-0 shadow-sm transition-opacity group-hover/insp:opacity-100 focus-visible:opacity-100"
				style={{
					borderColor: 'var(--chip-sky-dot)',
					color: 'var(--chip-sky-fg)',
					background: 'var(--chip-sky-bg)',
				}}
			>
				<IconRadar className="size-3" />
				Inspect
			</button>
			{children}
		</div>
	);
}
