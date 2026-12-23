/**
 * A page's grid in design mode (§7.8): the blocks as they look in the app, with the editing on them. Hovering a block
 * outlines it and shows a small toolbar: a grip to drag it elsewhere and a gear that opens its settings beside it.
 * Its bottom-right corner drags its width, in thirds; the blocks after it reflow as it changes. The grip and the corner
 * also work from the keyboard (arrow keys). Changes show at once and save in the background, with Undo.
 *
 * Its own module, loaded only in design mode, so the published app never downloads it.
 */
import {
	DndContext,
	type DragEndEvent,
	type DragMoveEvent,
	DragOverlay,
	type DragStartEvent,
	PointerSensor,
	pointerWithin,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from '@dnd-kit/core';
import {
	type Block,
	blockLabel,
	cellPosition,
	flatCells,
	type GridLayout,
	moveCell,
	type PageDef,
	resizeCell,
	snapSpan,
	spanWords,
	stepSpan,
} from '@sharablework/metadata';
import { cn, notifyUndo, Tooltip } from '@sharablework/ui';
import { IconArrowsHorizontal, IconGripVertical, IconPlus, IconSettings } from '@tabler/icons-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type DesignTarget, sameTarget, useRuntimeEnv } from '../env.tsx';

const spanClass = (span: number) =>
	(
		({
			1: 'sm:col-span-1',
			2: 'sm:col-span-2',
			3: 'sm:col-span-3',
			4: 'sm:col-span-4',
			5: 'sm:col-span-5',
			6: 'sm:col-span-6',
			7: 'sm:col-span-7',
			8: 'sm:col-span-8',
			9: 'sm:col-span-9',
			10: 'sm:col-span-10',
			11: 'sm:col-span-11',
		}) as Record<number, string>
	)[span] ?? 'sm:col-span-12';

/** Design mode's own colour, the same as its handles elsewhere, so editing never looks like part of the app. */
const DESIGN = 'var(--chip-orange-dot)';

type Drop = { index: number; side: 'before' | 'after'; axis: 'x' | 'y' };

export default function DesignGrid({
	page,
	renderBlock,
}: {
	page: PageDef;
	renderBlock: (block: Block, at: [number, number]) => ReactNode;
}) {
	const env = useRuntimeEnv();
	// What the builder just did shows at once; the page from the server takes over once it has the change.
	const [local, setLocal] = useState<{ base: GridLayout; next: GridLayout } | null>(null);
	const saved = local && local.base === page.layout ? local.next : page.layout;
	// The page as the server has it now, for an Undo clicked after it has caught up.
	const latest = useRef(page.layout);
	latest.current = page.layout;
	const [resizing, setResizing] = useState<{ index: number; span: number } | null>(null);
	const layout = resizing ? resizeCell(saved, resizing.index, resizing.span) : saved;
	const cells = flatCells(layout);
	const [dragging, setDragging] = useState<number | null>(null);
	const [drop, setDrop] = useState<Drop | null>(null);
	const [said, setSaid] = useState('');
	const [focus, setFocus] = useState<{ index: number; part: 'grip' | 'size' } | null>(null);
	const gridRef = useRef<HTMLDivElement>(null);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

	// Keyboard moves and resizes keep focus on the block that moved.
	useEffect(() => {
		if (!focus) return;
		gridRef.current?.querySelector<HTMLElement>(`[data-design-${focus.part}="${focus.index}"]`)?.focus();
		setFocus(null);
	}, [focus]);

	/** A block's settings no longer match its place once blocks move: close them. */
	const deselect = () => {
		const t = env.design?.target;
		if ((t?.kind === 'block' || t?.kind === 'add') && t.page === page.name) env.design?.select(undefined);
	};

	const commit = (next: GridLayout, words: string) => {
		if (next === saved) return;
		const before = saved;
		setLocal({ base: page.layout, next });
		setSaid(words);
		env.design?.savePage?.(page.name, next).catch(() => setLocal(null));
		notifyUndo(words, () => {
			setLocal({ base: latest.current, next: before });
			return env.design?.savePage?.(page.name, before);
		});
	};

	const move = (from: number, before: number) => {
		const next = moveCell(saved, from, before);
		if (next === saved) return null;
		deselect();
		const to = before > from ? before - 1 : before;
		commit(next, `Moved ${blockLabel(cells[from]?.block)} to position ${to + 1} of ${cells.length}.`);
		return to;
	};

	const onDragStart = (e: DragStartEvent) => {
		deselect();
		setDragging(Number(e.active.id));
	};
	const onDragMove = (e: DragMoveEvent) => {
		const over = e.over;
		if (!over) return setDrop(null);
		if (over.id === 'end') return setDrop({ index: cells.length, side: 'before', axis: 'x' });
		const index = Number(over.id);
		const start = e.activatorEvent as PointerEvent;
		const x = start.clientX + e.delta.x;
		const y = start.clientY + e.delta.y;
		const r = over.rect;
		// A block alone on its row: above or below it. Beside others: left or right of it.
		const { row } = cellPosition(layout, index);
		const axis = (layout.rows[row]?.cells.length ?? 1) === 1 ? 'y' : 'x';
		const side =
			axis === 'y' ? (y < r.top + r.height / 2 ? 'before' : 'after') : x < r.left + r.width / 2 ? 'before' : 'after';
		setDrop({ index, side, axis });
	};
	const onDragEnd = (e: DragEndEvent) => {
		const from = Number(e.active.id);
		if (drop && e.over) move(from, drop.side === 'before' ? drop.index : drop.index + 1);
		setDragging(null);
		setDrop(null);
	};

	/** The width of one of the 12 columns, gap included, in px. */
	const columnWidth = () => {
		const w = gridRef.current?.getBoundingClientRect().width ?? 0;
		return w / 12;
	};

	// Keyed by block, not by place, so a block that moves keeps its state (a number doesn't count up again).
	const keys = blockKeys(cells);
	return (
		<DndContext
			sensors={sensors}
			collisionDetection={pointerWithin}
			// Said in plain words; where a block lands is said by the grid's own message once it's saved.
			accessibility={{
				announcements: {
					onDragStart: ({ active }) => `Picked up ${blockLabel(cells[Number(active.id)]?.block)}.`,
					onDragOver: () => undefined,
					onDragEnd: () => undefined,
					onDragCancel: ({ active }) => `${blockLabel(cells[Number(active.id)]?.block)} was not moved.`,
				},
			}}
			onDragStart={onDragStart}
			onDragMove={onDragMove}
			onDragEnd={onDragEnd}
			onDragCancel={() => {
				setDragging(null);
				setDrop(null);
			}}
		>
			<div ref={gridRef} className="relative flex flex-col gap-4" data-design-grid>
				{resizing && <ColumnGuides />}
				{/* One grid for every block: it wraps them into rows as packRows does, and a block keeps its state moving
				    between rows. */}
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
					{cells.map((cell, index) => {
						const { row: ri, cell: ci } = cellPosition(layout, index);
						return (
							<DesignCell
								key={keys[index]}
								index={index}
								span={cell.span}
								label={blockLabel(cell.block)}
								target={{ kind: 'block', page: page.name, row: ri, cell: ci }}
								dragging={dragging === index}
								drop={drop && drop.index === index ? drop : null}
								resizingSpan={resizing?.index === index ? resizing.span : undefined}
								onMoveKey={(dir) => {
									const to = move(index, dir < 0 ? index - 1 : index + 2);
									if (to !== null) setFocus({ index: to, part: 'grip' });
								}}
								onResizeStart={() => {
									deselect();
									setResizing({ index, span: cell.span });
								}}
								onResizeTo={(columns) => setResizing({ index, span: snapSpan(columns) })}
								onResizeEnd={() => {
									if (resizing && resizing.index === index) {
										const next = resizeCell(saved, index, resizing.span);
										commit(next, `${blockLabel(cell.block)} is now ${spanWords(resizing.span)}.`);
									}
									setResizing(null);
								}}
								onResizeKey={(dir) => {
									deselect();
									const span = stepSpan(cell.span, dir);
									if (span === cell.span) return;
									commit(resizeCell(saved, index, span), `${blockLabel(cell.block)} is now ${spanWords(span)}.`);
									setFocus({ index, part: 'size' });
								}}
								columnWidth={columnWidth}
							>
								{cell.block ? (
									renderBlock(cell.block, [ri, ci])
								) : (
									<div className="h-full min-h-16 rounded-ui border border-dashed border-line" />
								)}
							</DesignCell>
						);
					})}
					<AddTile page={page.name} drop={drop?.index === cells.length} empty={cells.length === 0} />
				</div>
			</div>
			<DragOverlay dropAnimation={null}>
				{dragging !== null && (
					<div
						className="inline-flex items-center gap-2 rounded-full border bg-surface px-3 py-1.5 text-sm font-medium shadow-ui-lg"
						style={{ borderColor: DESIGN }}
					>
						<IconGripVertical className="size-4 text-muted" />
						{blockLabel(cells[dragging]?.block)}
					</div>
				)}
			</DragOverlay>
			<div aria-live="polite" className="sr-only">
				{said}
			</div>
		</DndContext>
	);
}

/** A key for each block that stays with it as it moves: what it shows, and which of the same it is. */
function blockKeys(cells: { block?: Block }[]): string[] {
	const seen = new Map<string, number>();
	return cells.map((c) => {
		const b = c.block;
		const id = !b
			? 'empty'
			: 'query' in b
				? `q:${b.query}`
				: b.kind === 'view'
					? `v:${b.view}`
					: b.kind === 'form'
						? `f:${b.formView}`
						: b.kind === 'image'
							? `i:${b.file}`
							: b.kind === 'embed'
								? `e:${b.url}`
								: b.kind === 'component'
									? `c:${b.component}`
									: b.kind === 'detail'
										? `d:${b.recordType}:${b.param}`
										: b.kind === 'actions'
											? `a:${b.items.map((x) => x.label).join(',')}`
											: b.kind === 'tabs'
												? `t:${b.tabs.map((x) => x.id).join(',')}`
												: b.kind === 'accordion'
													? `acc:${b.items.map((x) => x.id).join(',')}`
													: `m:${b.content}`;
		const n = seen.get(id) ?? 0;
		seen.set(id, n + 1);
		return `${id}#${n}`;
	});
}

function DesignCell({
	index,
	span,
	label,
	target,
	dragging,
	drop,
	resizingSpan,
	onMoveKey,
	onResizeStart,
	onResizeTo,
	onResizeEnd,
	onResizeKey,
	columnWidth,
	children,
}: {
	index: number;
	span: number;
	label: string;
	target: DesignTarget;
	dragging: boolean;
	drop: Drop | null;
	resizingSpan?: number;
	onMoveKey: (dir: 1 | -1) => void;
	onResizeStart: () => void;
	onResizeTo: (columns: number) => void;
	onResizeEnd: () => void;
	onResizeKey: (dir: 1 | -1) => void;
	columnWidth: () => number;
	children: ReactNode;
}) {
	const env = useRuntimeEnv();
	const ref = useRef<HTMLDivElement | null>(null);
	const drag = useDraggable({ id: String(index) });
	const dropZone = useDroppable({ id: String(index) });
	const selected = sameTarget(env.design?.target, target);
	const from = useRef<{ left: number } | null>(null);
	const resizing = resizingSpan !== undefined;
	return (
		<div
			ref={(el) => {
				ref.current = el;
				drag.setNodeRef(el);
				dropZone.setNodeRef(el);
			}}
			data-design-block={index}
			className={cn(
				'group/cell relative min-w-0 rounded-ui outline-offset-4 transition-opacity',
				spanClass(span),
				dragging && 'opacity-40',
				selected || resizing ? 'outline-2 outline-solid' : 'hover:outline-1 hover:outline-dashed',
			)}
			style={{ outlineColor: DESIGN }}
		>
			{/* The block's toolbar: on hover, on focus, and while it's selected. */}
			<div
				className={cn(
					'absolute -top-3 left-3 z-20 flex items-center gap-0.5 rounded-full border bg-surface p-0.5 shadow-ui transition-opacity',
					selected || resizing
						? 'opacity-100'
						: 'opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100',
				)}
				style={{ borderColor: DESIGN }}
			>
				<Tooltip label="Drag to move">
					<button
						type="button"
						ref={drag.setActivatorNodeRef}
						{...drag.listeners}
						{...drag.attributes}
						aria-roledescription="movable block"
						aria-label={`Move ${label}. Use the arrow keys to move it.`}
						// The arrow keys move it (below), not dnd-kit's keyboard dragging, whose instructions this would read.
						aria-describedby={undefined}
						data-design-grip={index}
						onKeyDown={(e) => {
							const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key] as 1 | -1 | undefined;
							if (!dir) return;
							e.preventDefault();
							onMoveKey(dir);
						}}
						className="inline-flex size-6 cursor-grab touch-none items-center justify-center rounded-full text-muted hover:bg-hover hover:text-fg active:cursor-grabbing"
					>
						<IconGripVertical className="size-3.5" />
					</button>
				</Tooltip>
				<Tooltip label="Settings">
					<button
						type="button"
						aria-label={`Settings for ${label}`}
						aria-pressed={selected}
						onClick={(e) => {
							e.stopPropagation();
							if (selected) env.design?.select(undefined);
							else env.design?.select(target, ref.current ?? undefined);
						}}
						className={cn(
							'inline-flex size-6 items-center justify-center rounded-full hover:bg-hover hover:text-fg',
							selected ? 'text-white' : 'text-muted',
						)}
						style={selected ? { background: DESIGN } : undefined}
					>
						<IconSettings className="size-3.5" />
					</button>
				</Tooltip>
			</div>
			{children}
			{/* Where a dragged block will land. */}
			{drop && (
				<div
					aria-hidden
					className={cn(
						'pointer-events-none absolute z-30 rounded-full',
						drop.axis === 'x'
							? cn('inset-y-0 w-1', drop.side === 'before' ? '-left-2.5' : '-right-2.5')
							: cn('inset-x-0 h-1', drop.side === 'before' ? '-top-2.5' : '-bottom-2.5'),
					)}
					style={{ background: DESIGN }}
				/>
			)}
			{/* The corner: drag to change the width, in thirds. Not on phones, where the page is one column. */}
			<button
				type="button"
				aria-label={`Width of ${label}: ${spanWords(span)}. Use the left and right arrow keys to change it.`}
				data-design-size={index}
				className={cn(
					'absolute -right-2 -bottom-2 z-20 hidden size-5 cursor-ew-resize touch-none items-center justify-center rounded-full border bg-surface shadow-ui transition-opacity sm:inline-flex',
					selected || resizing
						? 'opacity-100'
						: 'opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100',
				)}
				style={{ borderColor: DESIGN, color: DESIGN }}
				onPointerDown={(e) => {
					if (e.button !== 0) return;
					e.preventDefault();
					e.stopPropagation();
					e.currentTarget.setPointerCapture(e.pointerId);
					from.current = { left: ref.current?.getBoundingClientRect().left ?? e.clientX };
					onResizeStart();
				}}
				onPointerMove={(e) => {
					if (!from.current) return;
					const unit = columnWidth();
					if (unit > 0) onResizeTo((e.clientX - from.current.left) / unit);
				}}
				onPointerUp={() => {
					if (!from.current) return;
					from.current = null;
					onResizeEnd();
				}}
				onPointerCancel={() => {
					if (!from.current) return;
					from.current = null;
					onResizeEnd();
				}}
				onKeyDown={(e) => {
					const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key] as 1 | -1 | undefined;
					if (!dir) return;
					e.preventDefault();
					onResizeKey(dir);
				}}
			>
				<IconArrowsHorizontal className="size-3" />
			</button>
			{resizing && (
				<div
					className="pointer-events-none absolute right-4 -bottom-3 z-30 rounded-full px-2 py-0.5 text-xs font-medium text-white shadow-ui"
					style={{ background: DESIGN }}
				>
					{spanWords(resizingSpan ?? span)}
				</div>
			)}
		</div>
	);
}

/** While a block is resized: the thirds it snaps to. */
function ColumnGuides() {
	return (
		<div aria-hidden className="pointer-events-none absolute inset-0 z-10 hidden grid-cols-3 gap-4 sm:grid">
			{[0, 1, 2].map((i) => (
				<div key={i} className="rounded-ui border border-dashed opacity-60" style={{ borderColor: DESIGN }} />
			))}
		</div>
	);
}

/** The end of the page: add a block here (the settings say what), and drop a dragged block to put it last. */
function AddTile({ page, drop, empty }: { page: string; drop: boolean; empty: boolean }) {
	const env = useRuntimeEnv();
	const zone = useDroppable({ id: 'end' });
	const target: DesignTarget = { kind: 'add', page };
	const selected = sameTarget(env.design?.target, target);
	const ref = useRef<HTMLButtonElement>(null);
	return (
		<div ref={zone.setNodeRef} className={empty ? 'sm:col-span-12' : 'sm:col-span-4'}>
			<button
				ref={ref}
				type="button"
				onClick={() => {
					if (selected) env.design?.select(undefined);
					else env.design?.select(target, ref.current ?? undefined);
				}}
				aria-pressed={selected}
				className={cn(
					'flex h-full w-full min-h-16 items-center justify-center gap-1.5 rounded-ui border border-dashed text-sm font-medium transition-colors hover:brightness-95',
					empty && 'min-h-32',
					(drop || selected) && 'border-solid',
				)}
				style={{
					borderColor: DESIGN,
					color: 'var(--chip-orange-fg)',
					background: drop ? 'var(--chip-orange-bg)' : 'color-mix(in srgb, var(--chip-orange-bg) 50%, transparent)',
				}}
			>
				<IconPlus className="size-4" />
				{empty ? 'Add the first block' : 'Add'}
			</button>
		</div>
	);
}
