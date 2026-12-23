/**
 * Lists people drag things in (§7.9.1): a board whose cards drag between columns, and a calendar whose events drag
 * to another day. Their own module, so the drag-and-drop library loads only for these modes.
 */
import {
	type CollisionDetection,
	DndContext,
	type DragEndEvent,
	DragOverlay,
	type DragStartEvent,
	KeyboardSensor,
	PointerSensor,
	pointerWithin,
	rectIntersection,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from '@dnd-kit/core';
import { andFilters, type Filter, type ResolvedRecordType } from '@sharablework/metadata';
import { type RecordRow, useRecords } from '@sharablework/renderer';
import {
	Button,
	Chip,
	CountUp,
	celebrate,
	cn,
	Skeleton,
	seriesColors,
	Tooltip,
	useFlip,
	useMotionSettings,
	useTheme,
} from '@sharablework/ui';
import { IconChevronLeft, IconChevronRight, IconPlus } from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type Address, formatDay, parseDay } from '../address.ts';
import { useRuntimeEnv } from '../env.tsx';
import { optionColor } from '../fields/FieldValue.tsx';
import { isFresh, markFresh, useRecordEditor } from '../mutations.ts';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import { type ModeProps, RecordCard } from './cards.tsx';
import { cardFieldsOf } from './data.ts';
import { prefillFrom } from './Grid.tsx';
import { usePhone } from './phone.ts';

/** Drop where the pointer is; with the keyboard (no pointer), where the card overlaps most. */
const underPointer: CollisionDetection = (args) => {
	const hits = pointerWithin(args);
	return hits.length ? hits : rectIntersection(args);
};

const DONE = /^(done|complete|completed|closed|won|resolved|finished|shipped|paid)$/i;
const EMPTY_ROWS: RecordRow[] = [];

type PendingValue = { value: string | null; token: number; settled?: boolean };

const normalizeFieldValue = (v: unknown): string | null =>
	v === undefined || v === null || v === '' ? null : String(v);

/**
 * Synchronous optimistic field overrides for drag-and-drop: `patchCaches` notifies React on the next task
 * (`notifyManager` uses `setTimeout(0)`), which would otherwise leave a dropped item in its old slot for one
 * render and cause `@dnd-kit`'s drop animation to snap back there before moving.
 */
function useOptimisticField(rawRows: RecordRow[], fieldName: string) {
	const [pending, setPending] = useState<Record<string, PendingValue>>({});
	const tokenRef = useRef(0);
	const rawRowsRef = useRef(rawRows);
	rawRowsRef.current = rawRows;

	useEffect(() => {
		setPending((prev) => (Object.keys(prev).length ? {} : prev));
	}, [fieldName]);

	// Clear settled entries once the query cache reflects the saved value (or the row left the list).
	useEffect(() => {
		setPending((prev) => {
			if (!Object.keys(prev).length) return prev;
			let changed = false;
			const next: Record<string, PendingValue> = {};
			for (const [id, entry] of Object.entries(prev)) {
				const raw = rawRows.find((r) => r.id === id);
				if (entry.settled && (!raw || normalizeFieldValue(raw[fieldName]) === entry.value)) {
					changed = true;
					continue;
				}
				next[id] = entry;
			}
			return changed ? next : prev;
		});
	}, [rawRows, fieldName]);

	const rows = useMemo(() => {
		if (!Object.keys(pending).length) return rawRows;
		return rawRows.map((r) => {
			const entry = pending[r.id];
			return entry ? { ...r, [fieldName]: entry.value } : r;
		});
	}, [rawRows, pending, fieldName]);

	const begin = (id: string, value: string | null) => {
		const token = ++tokenRef.current;
		const normalized = normalizeFieldValue(value);
		setPending((prev) => ({ ...prev, [id]: { value: normalized, token } }));
		return token;
	};

	const finish = (id: string, token: number, saved?: RecordRow) => {
		setPending((prev) => {
			if (prev[id]?.token !== token) return prev;
			if (!saved) {
				const { [id]: _, ...rest } = prev;
				return rest;
			}
			const finalValue = normalizeFieldValue(saved[fieldName]);
			const raw = rawRowsRef.current.find((r) => r.id === id);
			if (!raw || normalizeFieldValue(raw[fieldName]) === finalValue) {
				const { [id]: _, ...rest } = prev;
				return rest;
			}
			return { ...prev, [id]: { value: finalValue, token, settled: true } };
		});
	};

	return { rows, pending, begin, finish };
}

/** Columns per option of a choice field; drag a card to another column to change it (§7.9.1). */
export function BoardMode({
	rt,
	groupField,
	filter,
	search,
	highlight,
}: Omit<ModeProps, 'empty' | 'sort'> & { groupField: string }) {
	const env = useRuntimeEnv();
	const field = rt.fields.find((f) => f.name === groupField);
	const q = useRecords(env.source, rt.name, { filter, search: search || undefined, limit: 500 });
	const editor = useRecordEditor(rt);
	const motion = useMotionSettings();
	const { theme, scheme } = useTheme();
	const fields = useMemo(() => cardFieldsOf(rt).filter((f) => f.name !== groupField), [rt, groupField]);
	const [dragId, setDragId] = useState<string | null>(null);
	const [adding, setAdding] = useState<string | null>(null);
	const rawRows = q.data?.items ?? EMPTY_ROWS;
	const { rows, pending, begin, finish } = useOptimisticField(rawRows, groupField);
	// Cards enter on first load; after a move, the cards around it make room (`layout`, §7.9.3).
	const shownAt = useRef(0);
	if (!shownAt.current && q.data) shownAt.current = Date.now();
	const board = useRef<HTMLDivElement>(null);
	const droppedId = useRef<string | null>(null);
	useFlip(board, rows.map((r) => `${r.id}:${String(r[groupField] ?? '')}`).join(','), 60, droppedId);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
		useSensor(KeyboardSensor, {
			keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
		}),
	);
	const canMove = rt.operations.update && field && !field.readOnly && field.updateable;
	const sequence = usePeekSequence();
	useEffect(
		() =>
			sequence.set(
				rt.name,
				rows.map((r) => r.id),
			),
		[sequence, rt.name, rows],
	);
	if (!field) return <p className="text-sm text-muted">This board's column field isn't available.</p>;
	if (q.isPending)
		return (
			<div className="flex gap-3 overflow-hidden" role="status" aria-busy aria-label="Loading">
				{[0, 1, 2].map((i) => (
					<div key={i} className="w-72 shrink-0 space-y-2 rounded-ui bg-subtle p-2">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-20 w-full" />
						<Skeleton className="h-20 w-full" />
					</div>
				))}
			</div>
		);
	const columns = [
		...(field.options ?? []).map((o) => ({
			value: o.value,
			label: o.label,
			color: optionColor(field, o.label, o.color),
		})),
		{ value: '', label: 'No value', color: 'slate' },
	];
	const byColumn = (v: string) => rows.filter((r) => (r[groupField] ?? '') === v);

	const onEnd = async (e: DragEndEvent) => {
		setDragId(null);
		const to = e.over?.id as string | undefined;
		const row = rows.find((r) => r.id === e.active.id);
		if (to === undefined || !row || (row[groupField] ?? '') === to) return;
		const from = String(row[groupField] ?? '');
		const wasLastInFrom = byColumn(from).length <= 1;
		const label = columns.find((c) => c.value === to)?.label ?? 'No value';
		const nextValue = to || null;
		droppedId.current = row.id;
		const token = begin(row.id, nextValue);
		let r: Awaited<ReturnType<typeof editor.save>> | undefined;
		try {
			r = await editor.save(row, { [groupField]: nextValue }, undefined, {
				undoable: true,
				label: `Moved ${recordTitle(rt, row)} to ${label}`,
			});
		} finally {
			finish(row.id, token, r?.ok ? r.row : undefined);
		}
		// `celebrate`: a column emptied into "Done", in lively themes only (§7.9.3).
		if (r.ok && motion.celebrate && DONE.test(label) && wasLastInFrom)
			celebrate(undefined, seriesColors(theme, scheme, 5));
	};

	const dragging = rows.find((r) => r.id === dragId);
	return (
		<DndContext
			sensors={sensors}
			collisionDetection={underPointer}
			onDragStart={(e: DragStartEvent) => setDragId(String(e.active.id))}
			onDragEnd={(e) => void onEnd(e)}
			onDragCancel={() => setDragId(null)}
		>
			<div ref={board} className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-3 sm:snap-none">
				{columns.map((col) => {
					const items = byColumn(col.value);
					if (col.value === '' && items.length === 0) return null;
					return (
						<BoardColumn key={col.value} id={col.value} label={col.label} disabled={!canMove}>
							<div className="mb-2 flex items-center justify-between gap-2 px-1">
								<Chip color={col.color} dot>
									{col.label}
								</Chip>
								<span className="text-xs font-medium tabular text-muted">
									<CountUp value={items.length} format={String} />
								</span>
							</div>
							<div className="flex min-h-16 flex-col gap-2">
								{rt.operations.create && col.value !== '' && (
									<QuickAdd
										open={adding === col.value}
										onOpen={() => setAdding(col.value)}
										onClose={() => setAdding(null)}
										label={rt.label}
										onAdd={async (title) => {
											const titleField = rt.fields[0]?.name;
											if (!titleField) return;
											await editor.create({
												...prefillFrom(filter, env.runtime.currentMember),
												[titleField]: title,
												[groupField]: col.value,
											});
										}}
									/>
								)}
								{items.map((row, i) => (
									<BoardCard key={row.id} id={row.id} disabled={!canMove}>
										{(drag) => (
											<RecordCard
												rt={rt}
												row={row}
												fields={fields}
												color={highlight(row)}
												index={i}
												animate={!pending[row.id] && (isFresh(row.id) || Date.now() - shownAt.current < 700)}
												dragging={dragId === row.id}
												drag={drag}
											/>
										)}
									</BoardCard>
								))}
							</div>
						</BoardColumn>
					);
				})}
			</div>
			<DragOverlay
				dropAnimation={
					motion.reduced
						? null
						: {
								duration: 300,
								easing:
									getComputedStyle(document.documentElement).getPropertyValue('--ui-spring').trim() ||
									'cubic-bezier(0.2,0,0,1)',
							}
				}
			>
				{dragging ? (
					<div className="w-72 scale-[1.03] rotate-[1.5deg] animate-pop cursor-grabbing drop-shadow-xl">
						<RecordCard rt={rt} row={dragging} fields={fields} color={highlight(dragging)} dragging />
					</div>
				) : null}
			</DragOverlay>
		</DndContext>
	);
}

function BoardColumn({
	id,
	label,
	disabled,
	children,
}: {
	id: string;
	label: string;
	disabled?: boolean;
	children: ReactNode;
}) {
	const { setNodeRef, isOver } = useDroppable({ id, disabled });
	return (
		<section
			ref={setNodeRef}
			aria-label={label}
			className={cn(
				'w-[min(18rem,85vw)] shrink-0 snap-start rounded-ui border border-transparent bg-subtle p-2 transition-colors',
				isOver && 'border-ring bg-soft',
			)}
		>
			{children}
		</section>
	);
}

function BoardCard({
	id,
	disabled,
	children,
}: {
	id: string;
	disabled?: boolean;
	children: (
		drag: { ref: (el: HTMLElement | null) => void; props: Record<string, unknown> },
		isDragging: boolean,
	) => ReactNode;
}) {
	const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id, disabled });
	return (
		<div
			data-flip={id}
			className={cn('touch-none transition-opacity', !disabled && 'cursor-grab', isDragging && 'opacity-30')}
		>
			{children({ ref: setNodeRef, props: { ...attributes, ...listeners } }, isDragging)}
		</div>
	);
}

function QuickAdd({
	open,
	onOpen,
	onClose,
	onAdd,
	label,
}: {
	open: boolean;
	onOpen: () => void;
	onClose: () => void;
	onAdd: (title: string) => Promise<void>;
	label: string;
}) {
	const [text, setText] = useState('');
	if (!open)
		return (
			<button
				type="button"
				onClick={onOpen}
				className="flex h-8 items-center gap-1.5 rounded-control px-2 text-[13px] text-muted transition-colors hover:bg-hover hover:text-fg"
			>
				<IconPlus className="size-3.5" /> Add {label.toLowerCase()}
			</button>
		);
	const done = async () => {
		const t = text.trim();
		setText('');
		onClose();
		if (t) await onAdd(t);
	};
	return (
		<input
			// biome-ignore lint/a11y/noAutofocus: the person just asked to type here
			autoFocus
			aria-label={`New ${label.toLowerCase()}`}
			placeholder={`Name, then Enter`}
			className="h-9 rounded-control border border-ring bg-surface px-2.5 text-sm shadow-ui outline-none ring-3 ring-ring/20"
			value={text}
			onChange={(e) => setText(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === 'Enter') void done();
				if (e.key === 'Escape') {
					setText('');
					onClose();
				}
			}}
			onBlur={() => void done()}
		/>
	);
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** A month or week of records by their date; drag an event to another day, click an empty day to add one there. */
export function CalendarMode({
	rt,
	dateField,
	filter,
	search,
	highlight,
	address,
}: Omit<ModeProps, 'empty' | 'sort'> & { dateField: string; address: Address }) {
	const env = useRuntimeEnv();
	const editor = useRecordEditor(rt);
	const peek = usePeek();
	// Month or week, and the day shown, live in the address (§11.6.5): `?cal=week&at=2026-12-14`. Today is the default.
	const todayUtc = (() => {
		const d = new Date();
		return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
	})();
	const span: 'month' | 'week' = address.get('cal') === 'week' ? 'week' : 'month';
	const anchor = parseDay(address.get('at')) ?? todayUtc;
	const setSpan = (next: 'month' | 'week') => address.set({ cal: next === 'week' ? 'week' : undefined });
	const setAnchor = (next: Date | ((a: Date) => Date)) => {
		const d = typeof next === 'function' ? next(anchor) : next;
		address.set({ at: formatDay(d) === formatDay(todayUtc) ? undefined : formatDay(d) });
	};
	const [dragId, setDragId] = useState<string | null>(null);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
	const field = rt.fields.find((f) => f.name === dateField);
	// Weeks start on Monday.
	const start = new Date(anchor);
	if (span === 'month') start.setUTCDate(1);
	start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
	const length = span === 'month' ? 42 : 7;
	const days = Array.from({ length }, (_, i) => new Date(start.getTime() + i * 86_400_000));
	const range: Filter =
		field?.type === 'date'
			? { field: dateField, op: 'between', value: [iso(days[0]), iso(days[length - 1])] }
			: { field: dateField, op: 'between', value: [iso(days[0]), `${iso(days[length - 1])}T23:59:59Z`] };
	const q = useRecords(env.source, rt.name, {
		filter: andFilters(filter, range),
		search: search || undefined,
		limit: 500,
	});
	const rawRows = q.data?.items ?? EMPTY_ROWS;
	const { rows, begin, finish } = useOptimisticField(rawRows, dateField);
	const byDay = new Map<string, RecordRow[]>();
	for (const r of rows) {
		const v = r[dateField];
		if (typeof v !== 'string') continue;
		const k = field?.type === 'datetime' ? localIso(v) : v.slice(0, 10);
		byDay.set(k, [...(byDay.get(k) ?? []), r]);
	}
	for (const list of byDay.values()) list.sort((x, y) => String(x[dateField]).localeCompare(String(y[dateField])));
	const today = localIso(new Date().toISOString());
	const [moved, setMoved] = useState(0);
	const shift = (n: number) => {
		setMoved(n);
		setAnchor((a) =>
			span === 'month'
				? new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + n, 1))
				: new Date(a.getTime() + n * 7 * 86_400_000),
		);
	};
	const canMove = rt.operations.update && field && !field.readOnly && field.updateable;

	const move = async (id: string, day: string) => {
		const row = rows.find((r) => r.id === id);
		if (!row || !field) return;
		const old = String(row[dateField] ?? '');
		let value: string = day;
		if (field.type === 'datetime' && old) {
			const t = new Date(old);
			const [y, m, d] = day.split('-').map(Number);
			value = new Date(y, m - 1, d, t.getHours(), t.getMinutes()).toISOString();
		}
		if ((field.type === 'date' ? old.slice(0, 10) : localIso(old)) === day) return;
		const token = begin(row.id, value);
		let r: Awaited<ReturnType<typeof editor.save>> | undefined;
		try {
			r = await editor.save(row, { [dateField]: value }, undefined, {
				undoable: true,
				label: `Moved ${recordTitle(rt, row)} to ${new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`,
			});
		} finally {
			finish(row.id, token, r?.ok ? r.row : undefined);
		}
	};
	const add = async (day: string) => {
		if (!rt.operations.create || !field) return;
		const titleField = rt.fields[0];
		const r = await editor.create({
			...prefillFrom(filter, env.runtime.currentMember),
			[dateField]: field.type === 'date' ? day : new Date(`${day}T09:00:00`).toISOString(),
			...(titleField && titleField.name !== dateField ? { [titleField.name]: `New ${rt.label.toLowerCase()}` } : {}),
		});
		if (r.ok && r.row) {
			markFresh(r.row.id);
			peek.open(rt.name, r.row.id);
		}
	};
	const title =
		span === 'month'
			? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
			: `${days[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${days[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`;
	const dragging = rows.find((r) => r.id === dragId);
	const phone = usePhone();

	// Phones: the days with something on, as a list (a month grid is unreadable at 390 px).
	if (phone) {
		const daysWithItems = days.filter((d) => {
			const k = iso(d);
			return (byDay.get(k)?.length ?? 0) > 0 && (span === 'week' || d.getUTCMonth() === anchor.getUTCMonth());
		});
		return (
			<div className="flex flex-col gap-3">
				<div className="flex items-center justify-between gap-2">
					<h3 className="text-base font-semibold">{title}</h3>
					<div className="flex items-center gap-1">
						<Button variant="secondary" size="icon-sm" aria-label="Earlier" onClick={() => shift(-1)}>
							<IconChevronLeft className="size-4" />
						</Button>
						<Button variant="secondary" size="icon-sm" aria-label="Later" onClick={() => shift(1)}>
							<IconChevronRight className="size-4" />
						</Button>
					</div>
				</div>
				{daysWithItems.length === 0 && <p className="py-10 text-center text-sm text-muted">Nothing on these days.</p>}
				<ol className="flex flex-col gap-4">
					{daysWithItems.map((d) => {
						const k = iso(d);
						return (
							<li key={k}>
								<h4
									className={cn(
										'mb-1.5 text-xs font-semibold uppercase tracking-wide',
										k === today ? 'text-accent' : 'text-muted',
									)}
								>
									{k === today ? 'Today · ' : ''}
									{d.toLocaleDateString(undefined, {
										weekday: 'long',
										month: 'short',
										day: 'numeric',
										timeZone: 'UTC',
									})}
								</h4>
								<ul className="flex flex-col gap-1.5">
									{(byDay.get(k) ?? []).map((r) => (
										<li key={r.id}>
											<CalendarEvent
												row={r}
												rt={rt}
												color={highlight(r)}
												disabled
												timeField={field?.type === 'datetime' ? dateField : undefined}
												large
											/>
										</li>
									))}
								</ul>
							</li>
						);
					})}
				</ol>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-base font-semibold">{title}</h3>
				<div className="flex items-center gap-1">
					<Button variant="ghost" size="sm" onClick={() => setSpan(span === 'month' ? 'week' : 'month')}>
						{span === 'month' ? 'Week' : 'Month'}
					</Button>
					<Button variant="secondary" size="icon-sm" aria-label="Earlier" onClick={() => shift(-1)}>
						<IconChevronLeft className="size-4" />
					</Button>
					<Button
						variant="secondary"
						size="sm"
						onClick={() => {
							const d = new Date();
							setAnchor(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
						}}
					>
						Today
					</Button>
					<Button variant="secondary" size="icon-sm" aria-label="Later" onClick={() => shift(1)}>
						<IconChevronRight className="size-4" />
					</Button>
				</div>
			</div>
			<DndContext
				sensors={sensors}
				collisionDetection={underPointer}
				onDragStart={(e) => setDragId(String(e.active.id))}
				onDragEnd={(e) => {
					setDragId(null);
					if (e.over) void move(String(e.active.id), String(e.over.id));
				}}
				onDragCancel={() => setDragId(null)}
			>
				<div className="overflow-hidden rounded-ui border border-line bg-surface shadow-ui">
					<div className="grid grid-cols-7 border-b border-line bg-subtle">
						{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
							<div key={d} className="px-2 py-1.5 text-center text-xs font-medium text-muted">
								{d}
							</div>
						))}
					</div>
					<div
						key={`${span}-${iso(anchor)}`}
						className={cn('grid grid-cols-7', moved > 0 ? 'animate-from-right' : moved < 0 ? 'animate-from-left' : '')}
					>
						{days.map((d, i) => {
							const k = iso(d);
							const items = byDay.get(k) ?? [];
							const inMonth = span === 'week' || d.getUTCMonth() === anchor.getUTCMonth();
							const max = span === 'week' ? 12 : 3;
							return (
								<CalendarDay
									key={k}
									id={k}
									disabled={!canMove}
									className={cn(
										'group/day relative flex flex-col gap-1 border-line p-1.5',
										i % 7 !== 6 && 'border-r',
										i < length - 7 && 'border-b',
										span === 'month' ? 'min-h-28' : 'min-h-72',
										!inMonth && 'bg-subtle/60',
									)}
								>
									<div className="flex items-center justify-between">
										<span
											className={cn(
												'inline-flex size-6 items-center justify-center rounded-full text-xs tabular',
												k === today
													? 'animate-attention bg-primary font-semibold text-on-primary'
													: inMonth
														? 'text-fg'
														: 'text-muted',
											)}
										>
											{d.getUTCDate()}
										</span>
										{rt.operations.create && (
											<Tooltip
												label={`Add on ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}`}
											>
												<button
													type="button"
													aria-label="Add here"
													onClick={() => void add(k)}
													className="rounded p-0.5 text-muted opacity-0 hover:bg-hover hover:text-fg group-hover/day:opacity-100 focus-visible:opacity-100"
												>
													<IconPlus className="size-3.5" />
												</button>
											</Tooltip>
										)}
									</div>
									{items.slice(0, max).map((r) => (
										<CalendarEvent
											key={r.id}
											row={r}
											rt={rt}
											color={highlight(r)}
											disabled={!canMove}
											timeField={field?.type === 'datetime' ? dateField : undefined}
										/>
									))}
									{items.length > max && (
										<button
											type="button"
											className="min-h-6 text-left text-xs text-muted hover:text-fg"
											onClick={() => {
												setSpan('week');
												setAnchor(d);
											}}
										>
											+{items.length - max} more
										</button>
									)}
								</CalendarDay>
							);
						})}
					</div>
				</div>
				<DragOverlay dropAnimation={null}>
					{dragging ? (
						<div className="rounded-md bg-primary px-1.5 py-0.5 text-xs font-medium text-on-primary shadow-ui-lg">
							{recordTitle(rt, dragging)}
						</div>
					) : null}
				</DragOverlay>
			</DndContext>
		</div>
	);
}

function localIso(v: string): string {
	const d = new Date(v);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function CalendarDay({
	id,
	disabled,
	className,
	children,
}: {
	id: string;
	disabled?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const { setNodeRef, isOver } = useDroppable({ id, disabled });
	return (
		<div ref={setNodeRef} className={cn(className, isOver && 'bg-soft')}>
			{children}
		</div>
	);
}

function CalendarEvent({
	row,
	rt,
	color,
	disabled,
	timeField,
	large,
}: {
	row: RecordRow;
	rt: ResolvedRecordType;
	color?: string;
	disabled?: boolean;
	timeField?: string;
	/** The phone agenda: a full-width, finger-sized row. */
	large?: boolean;
}) {
	const peek = usePeek();
	const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: row.id, disabled });
	// Events without a colour of their own: the logo's calm sky, so status colours such as red still stand out.
	const name = color ?? 'sky';
	const time =
		timeField && typeof row[timeField] === 'string'
			? new Date(row[timeField] as string).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
			: undefined;
	return (
		<button
			type="button"
			ref={setNodeRef}
			{...listeners}
			{...attributes}
			onClick={() => peek.open(rt.name, row.id)}
			className={cn(
				'flex min-h-6 w-full min-w-0 touch-none items-center gap-1 truncate rounded-md px-1.5 text-left text-xs font-medium transition-opacity',
				!disabled && 'cursor-grab',
				large && 'min-h-11 gap-3 px-3 text-sm',
				isDragging && 'opacity-30',
				isFresh(row.id) && 'animate-enter',
			)}
			style={{ background: `var(--chip-${name}-bg)`, color: `var(--chip-${name}-fg)` }}
		>
			{time && <span className="shrink-0 tabular font-normal">{time}</span>}
			<span className="truncate">{recordTitle(rt, row)}</span>
		</button>
	);
}
