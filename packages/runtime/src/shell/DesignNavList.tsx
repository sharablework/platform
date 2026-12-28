/**
 * Design mode's left-nav list (§7.8): drag any tab (or use the up/down arrow keys on its grip) to reorder the app's
 * menu directly in place, consistent with dragging dashboard blocks. Changes show at once and save in the background,
 * with Undo.
 *
 * Its own module, loaded only in design mode, so the published app never downloads it.
 */
import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	type DragMoveEvent,
	DragOverlay,
	type DragStartEvent,
	PointerSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from '@dnd-kit/core';
import type { NavItem } from '@sharablework/metadata';
import { cn, notifyUndo, Tooltip } from '@sharablework/ui';
import { IconExternalLink, IconGripVertical } from '@tabler/icons-react';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { NavIcon } from './icons.tsx';
import { getNavItem, getNavSiblings, moveNavItem, type NavPath, parsePath, pathKey, stepNavItem } from './nav-order.ts';
import { NavHighlight, navItemKeys, navItemLabel, navItemMeta, noteDirection } from './nav-shared.tsx';

/** Design mode's own colour, matching `DesignGrid`, so editing never looks like part of the app. */
const DESIGN = 'var(--chip-orange-dot)';

type Drop = { key: string; side: 'before' | 'after' };

export default function DesignNavList({ items, root, narrow }: { items: NavItem[]; root: string; narrow: boolean }) {
	const env = useRuntimeEnv();
	// What the builder just did shows at once; the menu from the server takes over once it has the change.
	const [local, setLocal] = useState<{ base: NavItem[]; next: NavItem[] } | null>(null);
	const saved = local && local.base === items ? local.next : items;
	const latest = useRef(items);
	latest.current = items;

	const [dragging, setDragging] = useState<string | null>(null);
	const [drop, setDrop] = useState<Drop | null>(null);
	const [said, setSaid] = useState('');
	const [focusKey, setFocusKey] = useState<string | null>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const didDrag = useRef(false);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

	// Keyboard moves keep focus on the tab that moved.
	useEffect(() => {
		if (!focusKey) return;
		listRef.current?.querySelector<HTMLElement>(`[data-design-nav-grip="${CSS.escape(focusKey)}"]`)?.focus();
		setFocusKey(null);
	}, [focusKey]);

	const commit = (next: NavItem[], words: string) => {
		const before = saved;
		setLocal({ base: items, next });
		setSaid(words);
		env.design?.saveNavigation?.(next).catch(() => setLocal(null));
		notifyUndo(words, () => {
			setLocal({ base: latest.current, next: before });
			return env.design?.saveNavigation?.(before);
		});
	};

	const labelAt = (nav: NavItem[], path: NavPath) => {
		const item = getNavItem(nav, path);
		return item ? navItemLabel(item, env.runtime) : 'Menu item';
	};

	const applyMove = (from: NavPath, target: NavPath, side: 'before' | 'after'): NavPath | null => {
		const result = moveNavItem(saved, from, target, side);
		if (!result) return null;
		const siblings = getNavSiblings(result.next, result.to);
		const pos = result.to[result.to.length - 1] + 1;
		const total = siblings?.length ?? result.next.length;
		commit(result.next, `Moved ${labelAt(saved, from)} to position ${pos} of ${total}.`);
		return result.to;
	};

	const moveByKey = (path: NavPath, dir: -1 | 1) => {
		const result = stepNavItem(saved, path, dir);
		if (!result) return;
		const siblings = getNavSiblings(result.next, result.to);
		const pos = result.to[result.to.length - 1] + 1;
		const total = siblings?.length ?? result.next.length;
		commit(result.next, `Moved ${labelAt(saved, path)} to position ${pos} of ${total}.`);
		setFocusKey(pathKey(result.to));
	};

	const clearDidDragSoon = () => {
		setTimeout(() => {
			didDrag.current = false;
		}, 0);
	};

	const onDragStart = (e: DragStartEvent) => {
		didDrag.current = true;
		setDragging(String(e.active.id));
	};

	const onDragMove = (e: DragMoveEvent) => {
		const over = e.over;
		if (!over) return setDrop(null);
		const from = parsePath(String(e.active.id));
		const target = parsePath(String(over.id));
		const start = e.activatorEvent as PointerEvent;
		const y = start.clientY + e.delta.y;
		const r = over.rect;
		const side: 'before' | 'after' = y < r.top + r.height / 2 ? 'before' : 'after';
		if (!moveNavItem(saved, from, target, side)) return setDrop(null);
		setDrop({ key: String(over.id), side });
	};

	const onDragEnd = (e: DragEndEvent) => {
		const from = parsePath(String(e.active.id));
		if (drop && e.over) applyMove(from, parsePath(drop.key), drop.side);
		setDragging(null);
		setDrop(null);
		clearDidDragSoon();
	};

	const onDragCancel = () => {
		setDragging(null);
		setDrop(null);
		clearDidDragSoon();
	};

	const draggedItem = dragging !== null ? getNavItem(saved, parsePath(dragging)) : undefined;

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={closestCenter}
			accessibility={{
				announcements: {
					onDragStart: ({ active }) => `Picked up ${labelAt(saved, parsePath(String(active.id)))}.`,
					onDragOver: () => undefined,
					onDragEnd: () => undefined,
					onDragCancel: ({ active }) => `${labelAt(saved, parsePath(String(active.id)))} was not moved.`,
				},
			}}
			onDragStart={onDragStart}
			onDragMove={onDragMove}
			onDragEnd={onDragEnd}
			onDragCancel={onDragCancel}
		>
			<div ref={listRef} data-design-nav>
				<DesignNavLevel
					items={saved}
					prefix={[]}
					root={root}
					narrow={narrow}
					dragging={dragging}
					drop={drop}
					didDrag={didDrag}
					onMoveKey={moveByKey}
				/>
			</div>
			<DragOverlay dropAnimation={null}>
				{draggedItem && (
					<div
						className="inline-flex items-center gap-2 rounded-full border bg-surface px-3 py-1.5 text-sm font-medium text-fg shadow-ui-lg"
						style={{ borderColor: DESIGN }}
					>
						<IconGripVertical className="size-3.5 text-muted" />
						{draggedItem.kind !== 'group' && (
							<NavIcon
								name={draggedItem.kind === 'link' ? undefined : draggedItem.icon}
								kind={
									draggedItem.kind === 'page'
										? env.runtime.pages[draggedItem.page]?.kind === 'dashboard'
											? 'dashboard'
											: 'page'
										: draggedItem.kind
								}
							/>
						)}
						<span>{navItemLabel(draggedItem, env.runtime)}</span>
					</div>
				)}
			</DragOverlay>
			<div aria-live="polite" className="sr-only">
				{said}
			</div>
		</DndContext>
	);
}

function DesignNavLevel({
	items,
	prefix,
	root,
	narrow,
	dragging,
	drop,
	didDrag,
	onMoveKey,
}: {
	items: NavItem[];
	prefix: NavPath;
	root: string;
	narrow: boolean;
	dragging: string | null;
	drop: Drop | null;
	didDrag: React.RefObject<boolean>;
	onMoveKey: (path: NavPath, dir: -1 | 1) => void;
}) {
	const keys = navItemKeys(items);
	return (
		<ul className="flex flex-col gap-0.5">
			{items.map((item, i) => {
				const path = [...prefix, i];
				const id = pathKey(path);
				if (item.kind === 'group') {
					return (
						<DesignNavGroup
							key={keys[i]}
							id={id}
							path={path}
							item={item}
							root={root}
							narrow={narrow}
							dragging={dragging}
							drop={drop}
							didDrag={didDrag}
							onMoveKey={onMoveKey}
						/>
					);
				}
				return (
					<DesignNavRow
						key={keys[i]}
						id={id}
						path={path}
						item={item}
						root={root}
						narrow={narrow}
						isDragging={dragging === id}
						drop={drop?.key === id ? drop : null}
						didDrag={didDrag}
						onMoveKey={onMoveKey}
					/>
				);
			})}
		</ul>
	);
}

function DesignNavGroup({
	id,
	path,
	item,
	root,
	narrow,
	dragging,
	drop,
	didDrag,
	onMoveKey,
}: {
	id: string;
	path: NavPath;
	item: Extract<NavItem, { kind: 'group' }>;
	root: string;
	narrow: boolean;
	dragging: string | null;
	drop: Drop | null;
	didDrag: React.RefObject<boolean>;
	onMoveKey: (path: NavPath, dir: -1 | 1) => void;
}) {
	const drag = useDraggable({ id });
	const dropZone = useDroppable({ id });
	const isDragging = dragging === id;
	const groupDrop = drop?.key === id ? drop : null;
	return (
		<li ref={drag.setNodeRef} data-design-nav-item={id} className={cn('mt-3 first:mt-0', isDragging && 'opacity-40')}>
			{!narrow && (
				<div
					ref={(el) => {
						dropZone.setNodeRef(el);
						drag.setActivatorNodeRef(el);
					}}
					{...drag.listeners}
					className="group/navitem relative mb-1 flex cursor-grab items-center gap-1 rounded-control px-1 py-0.5 select-none hover:outline-1 hover:outline-dashed active:cursor-grabbing"
					style={{ outlineColor: DESIGN }}
				>
					<Tooltip label="Drag to reorder" side="right">
						<button
							type="button"
							data-design-nav-grip={id}
							aria-roledescription="movable menu group"
							aria-label={`Move ${item.label}. Use the up and down arrow keys to move it.`}
							onKeyDown={(e) => {
								const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : undefined;
								if (!dir) return;
								e.preventDefault();
								onMoveKey(path, dir);
							}}
							className="inline-flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-muted/60 transition-colors hover:text-fg group-hover/navitem:text-muted focus-visible:text-fg active:cursor-grabbing"
						>
							<IconGripVertical className="size-3" />
						</button>
					</Tooltip>
					<p className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted">{item.label}</p>
					{groupDrop && <DropLine side={groupDrop.side} />}
				</div>
			)}
			<DesignNavLevel
				items={item.items}
				prefix={path}
				root={root}
				narrow={narrow}
				dragging={dragging}
				drop={drop}
				didDrag={didDrag}
				onMoveKey={onMoveKey}
			/>
		</li>
	);
}

function DesignNavRow({
	id,
	path,
	item,
	root,
	narrow,
	isDragging,
	drop,
	didDrag,
	onMoveKey,
}: {
	id: string;
	path: NavPath;
	item: Exclude<NavItem, { kind: 'group' }>;
	root: string;
	narrow: boolean;
	isDragging: boolean;
	drop: Drop | null;
	didDrag: React.RefObject<boolean>;
	onMoveKey: (path: NavPath, dir: -1 | 1) => void;
}) {
	const { runtime } = useRuntimeEnv();
	const { pathname } = useLocation();
	const drag = useDraggable({ id });
	const dropZone = useDroppable({ id });
	const { to, label, kind, icon, safeHref } = navItemMeta(item, runtime, root);
	const active = item.kind !== 'link' && pathname.startsWith(to);

	const onLinkClick = (e: MouseEvent<HTMLAnchorElement>) => {
		if (didDrag.current) {
			e.preventDefault();
			return;
		}
		noteDirection(e);
	};

	const linkCls = cn(
		'press group relative flex h-full min-w-0 flex-1 cursor-grab items-center gap-2.5 rounded-control text-sm font-medium active:cursor-grabbing',
		narrow ? 'justify-center px-0' : 'pr-2',
	);
	const linkBody = (
		<>
			<span className={cn('relative', active ? 'text-accent' : 'text-muted group-hover:text-fg')}>
				<NavIcon name={icon} kind={kind} />
			</span>
			{!narrow && <span className="relative truncate">{label}</span>}
			{!narrow && item.kind === 'link' && <IconExternalLink className="relative ml-auto size-3.5 opacity-60" />}
		</>
	);
	const link =
		item.kind === 'link' ? (
			safeHref ? (
				<a
					href={safeHref}
					target="_blank"
					rel="noreferrer"
					draggable={false}
					onClick={(e) => {
						if (didDrag.current) e.preventDefault();
					}}
					className={linkCls}
				>
					{linkBody}
				</a>
			) : (
				<span className={linkCls}>{linkBody}</span>
			)
		) : (
			<Link
				to={to}
				draggable={false}
				aria-current={active ? 'page' : undefined}
				onClick={onLinkClick}
				className={linkCls}
			>
				{linkBody}
			</Link>
		);

	const row = (
		<div
			ref={drag.setActivatorNodeRef}
			{...drag.listeners}
			className={cn(
				'relative flex h-9 cursor-grab items-center rounded-control select-none transition-colors active:cursor-grabbing',
				narrow ? 'justify-center px-0' : 'gap-0.5 pl-1',
				active ? 'text-fg' : 'text-muted hover:bg-hover hover:text-fg',
			)}
		>
			{active && <NavHighlight />}
			{!narrow && (
				<Tooltip label="Drag to reorder" side="right">
					<button
						type="button"
						data-design-nav-grip={id}
						aria-roledescription="movable menu item"
						aria-label={`Move ${label}. Use the up and down arrow keys to move it.`}
						onKeyDown={(e) => {
							const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : undefined;
							if (!dir) return;
							e.preventDefault();
							onMoveKey(path, dir);
						}}
						className="relative z-10 inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-muted/60 transition-colors hover:text-fg group-hover/navitem:text-muted focus-visible:text-fg active:cursor-grabbing"
					>
						<IconGripVertical className="size-3.5" />
					</button>
				</Tooltip>
			)}
			{link}
		</div>
	);

	return (
		<li
			ref={(el) => {
				drag.setNodeRef(el);
				dropZone.setNodeRef(el);
			}}
			data-design-nav-item={id}
			className={cn(
				'group/navitem relative rounded-control outline-offset-1 transition-opacity hover:outline-1 hover:outline-dashed',
				isDragging && 'opacity-40',
			)}
			style={{ outlineColor: DESIGN }}
		>
			{narrow ? (
				<Tooltip label={label} side="right">
					{row}
				</Tooltip>
			) : (
				row
			)}
			{drop && <DropLine side={drop.side} />}
		</li>
	);
}

function DropLine({ side }: { side: 'before' | 'after' }) {
	return (
		<div
			aria-hidden
			className={cn(
				'pointer-events-none absolute inset-x-1 z-30 h-0.5 rounded-full',
				side === 'before' ? '-top-0.5' : '-bottom-0.5',
			)}
			style={{ background: DESIGN }}
		/>
	);
}
