/**
 * The grid (§7.9.1–§7.9.2): a list's table mode. The header stays put and only the rows scroll, inside the view's
 * own area; the title and selection columns stay pinned sideways. Rows are virtualized and load as the person
 * scrolls. Cells edit in place like a spreadsheet: click or type to start, Tab and arrows to move, Escape to
 * cancel, paste a block from a spreadsheet. Clicking a title opens the record beside the list.
 */

import {
	displayText,
	type Filter,
	formatValue,
	type ListViewDef,
	type ResolvedField,
	type ResolvedRecordType,
	type ResolvedView,
	type SortSpec,
} from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';
import {
	Button,
	Checkbox,
	Confirm,
	CountUp,
	cn,
	glide,
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
	notify,
	ROW_HEIGHT,
	Skeleton,
	Tooltip,
	useReducedMotion,
	useTheme,
} from '@sharablework/ui';
import {
	IconArrowDown,
	IconArrowsDiagonal,
	IconArrowUp,
	IconChevronDown,
	IconChevronRight,
	IconEyeOff,
	IconLock,
	IconPlus,
	IconTrash,
} from '@tabler/icons-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
	type CSSProperties,
	type KeyboardEvent,
	lazy,
	memo,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { anyBulk, bulkOptions } from '../actions/bulk-options.ts';
import { useRuntimeEnv } from '../env.tsx';
import type { DoneHow } from '../fields/FieldEditor.tsx';
import { FieldValue, NUMERIC } from '../fields/FieldValue.tsx';
import { FieldIcon } from '../fields/icons.tsx';
import { referenceLabels } from '../fields/ref-utils.ts';

const BulkBar = lazy(() => import('../actions/BulkBar.tsx').then((m) => ({ default: m.BulkBar })));
const FieldEditor = lazy(() => import('../fields/FieldEditor.tsx').then((m) => ({ default: m.FieldEditor })));

import { changedAt, isFresh, useRecordEditor } from '../mutations.ts';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import { count, TOTAL_WORDS } from '../words.ts';
import { arrange, defaultWidth, useColumnPrefs } from './columns.ts';
import { useInfiniteRecords } from './data.ts';
import { coerce, parseTsv } from './paste.ts';

type Column = ResolvedField & { width?: number; pinned?: boolean };

/**
 * Why a cell can't be changed here, in words; undefined when it can. `id` is the record's: someone may change one
 * record shared with them to change (§11.6.3), though not the rest, and not who it belongs to.
 */
export function readOnlyReason(rt: ResolvedRecordType, f: ResolvedField, id?: string): string | undefined {
	if (f.mask) return "Hidden by your organisation's data rules";
	if (f.formula || f.computed) return 'Worked out automatically';
	if (f.unavailable) return `${f.unavailable}: it can't be set here`;
	const shared = Boolean(id && rt.editableRecords?.ids.includes(id));
	if (!rt.operations.update && !shared) return 'You can see these but not change them';
	if (shared && !rt.operations.update && rt.editableRecords?.lockedFields.includes(f.name))
		return 'Shared with you: who it belongs to stays as it is';
	if (f.readOnly || !f.updateable) return "This can't be changed here";
	if (f.type === 'json' || f.type === 'file') return 'Open the record to change this';
	return undefined;
}

/** Values a "new row" starts with: whatever the list's filter fixes (status = open, owner = me). */
export function prefillFrom(filter: Filter | undefined, currentMember?: string): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const walk = (f: Filter | undefined) => {
		if (!f) return;
		if ('and' in f) for (const x of f.and) walk(x);
		else if ('field' in f && f.op === 'eq') {
			const v = f.value as unknown;
			if (v && typeof v === 'object' && 'context' in (v as object)) {
				if ((v as { context: string }).context === 'currentUser' && currentMember) out[f.field] = currentMember;
			} else out[f.field] = v;
		}
	};
	walk(filter);
	return out;
}

interface Cell {
	row: number;
	col: number;
}

export type GridItem =
	| { kind: 'group'; key: string; value: unknown; count: number; sums: Record<string, number> }
	| { kind: 'row'; row: RecordRow; rowIndex: number }
	| { kind: 'new' };

function groupKeyOf(v: unknown): string {
	if (v === null || v === undefined || v === '') return '__empty__';
	if (typeof v === 'object' && 'id' in (v as object)) return String((v as { id: unknown }).id);
	return String(v);
}

/** Group rows by a field (preserving choice option order) and compute per-group subtotals for any `totals`. */
export function buildGridItems(
	rawRows: RecordRow[],
	groupField: ResolvedField | undefined,
	collapsed: ReadonlySet<string>,
	totals: { field: string; fn: 'sum' | 'avg' | 'min' | 'max' }[],
	canCreate: boolean,
): { items: GridItem[]; rows: RecordRow[]; rowToVirtual: Map<number, number> } {
	if (!groupField) {
		const items: GridItem[] = rawRows.map((row, rowIndex) => ({ kind: 'row', row, rowIndex }));
		if (canCreate) items.push({ kind: 'new' });
		const rowToVirtual = new Map<number, number>();
		for (let i = 0; i < rawRows.length; i++) rowToVirtual.set(i, i);
		return { items, rows: rawRows, rowToVirtual };
	}

	const buckets = new Map<string, { value: unknown; rows: RecordRow[] }>();
	// Seed choice options in defined order so stage/status groups stay ordered.
	if (groupField.options?.length) {
		for (const opt of groupField.options) buckets.set(opt.value, { value: opt.value, rows: [] });
	}
	for (const r of rawRows) {
		const rawVal = r[groupField.name];
		const key = groupKeyOf(rawVal);
		const existing = buckets.get(key);
		if (existing) existing.rows.push(r);
		else buckets.set(key, { value: rawVal, rows: [r] });
	}

	// Keep non-empty groups, placing empty values last.
	const orderedKeys = [...buckets.keys()].filter((k) => k !== '__empty__' && (buckets.get(k)?.rows.length ?? 0) > 0);
	if ((buckets.get('__empty__')?.rows.length ?? 0) > 0) orderedKeys.push('__empty__');

	const items: GridItem[] = [];
	const rows: RecordRow[] = [];
	const rowToVirtual = new Map<number, number>();

	for (const key of orderedKeys) {
		const bucket = buckets.get(key)!;
		const sums: Record<string, number> = {};
		for (const t of totals) {
			const nums = bucket.rows
				.map((r) => r[t.field])
				.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
			if (!nums.length) continue;
			const k = `${t.fn}:${t.field}`;
			if (t.fn === 'sum') sums[k] = nums.reduce((a, b) => a + b, 0);
			else if (t.fn === 'avg') sums[k] = nums.reduce((a, b) => a + b, 0) / nums.length;
			else if (t.fn === 'min') sums[k] = Math.min(...nums);
			else if (t.fn === 'max') sums[k] = Math.max(...nums);
		}
		items.push({
			kind: 'group',
			key,
			value: key === '__empty__' ? null : bucket.value,
			count: bucket.rows.length,
			sums,
		});
		if (!collapsed.has(key)) {
			for (const r of bucket.rows) {
				const rowIndex = rows.length;
				rowToVirtual.set(rowIndex, items.length);
				rows.push(r);
				items.push({ kind: 'row', row: r, rowIndex });
			}
		}
	}
	if (canCreate) items.push({ kind: 'new' });
	return { items, rows, rowToVirtual };
}

export function Grid({
	resolved,
	filter,
	search,
	sort,
	setSort,
	highlight,
	embedded,
	empty,
}: {
	resolved: ResolvedView;
	filter?: Filter;
	search: string;
	sort?: SortSpec[];
	setSort: (s: SortSpec[] | undefined) => void;
	highlight: (r: RecordRow) => string | undefined;
	/** Inside a page or a record: a shorter area. */
	embedded?: boolean;
	/** What shows when there are no records. */
	empty?: ReactNode;
}) {
	const env = useRuntimeEnv();
	const rt = resolved.recordType;
	const view = resolved.view as ListViewDef;
	// Ticked rows, for bulk actions.
	const bulk = bulkOptions(view, rt, env.runtime.actions ?? []);
	const canTick = anyBulk(bulk);
	const [ticked, setTicked] = useState<Set<string>>(new Set());
	const editor = useRecordEditor(rt, view.name);
	const peek = usePeek();
	const sequence = usePeekSequence();
	const totals = (view.totals ?? []).filter((t) => rt.fields.some((f) => f.name === t.field));
	const list = useInfiniteRecords(rt.name, { filter, search, sort, pageSize: view.pageSize ?? 100, totals });
	const rawRows = list.rows;
	const groupField = view.groupBy ? rt.fields.find((f) => f.name === view.groupBy) : undefined;
	const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
	const toggleGroup = (key: string) =>
		setCollapsedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});

	// Columns: the person's own order, widths and hidden ones; at most seven by default.
	const { prefs, update } = useColumnPrefs(`${env.prefsKey}:${view.name}:columns`);
	const all = (resolved.columns ?? []) as Column[];
	const { visible: columns } = useMemo(() => arrange(all, prefs), [all, prefs]);
	const canCreate = rt.operations.create && Boolean(columns[0]) && !readOnlyReason(rt, columns[0]);
	const grouped = useMemo(
		() => buildGridItems(rawRows, groupField, collapsedGroups, totals, canCreate),
		[rawRows, groupField, collapsedGroups, totals, canCreate],
	);
	const rows = grouped.rows;
	const displayItems = grouped.items;
	useEffect(
		() =>
			sequence.set(
				rt.name,
				rows.map((r) => r.id),
			),
		[sequence, rt.name, rows],
	);

	const sample = useRef<RecordRow[]>([]);
	if (!sample.current.length && rawRows.length) sample.current = rawRows.slice(0, 40);
	const widths = useMemo(
		() => columns.map((c, i) => prefs.widths?.[c.name] ?? c.width ?? defaultWidth(c, sample.current, i === 0)),
		// Sample once the first rows arrive; widths then stay put while editing.
		[columns, prefs.widths, sample.current.length],
	);
	const tickW = canTick ? 40 : 0;
	const template = `${canTick ? '40px ' : ''}${widths.map((w) => `${w}px`).join(' ')} minmax(48px, 1fr)`;

	// Scrolling area: the rest of the screen, or a shorter box inside pages and records.
	const scroller = useRef<HTMLDivElement>(null);
	const [height, setHeight] = useState(embedded ? 420 : 560);
	useEffect(() => {
		if (embedded) return;
		const fit = () => {
			const el = scroller.current;
			if (!el) return;
			setHeight(Math.max(320, window.innerHeight - el.getBoundingClientRect().top - 28));
		};
		fit();
		window.addEventListener('resize', fit);
		return () => window.removeEventListener('resize', fit);
	}, [embedded]);
	const rowHeight = ROW_HEIGHT[useTheme().theme.density];
	const virtual = useVirtualizer({
		count: displayItems.length,
		getScrollElement: () => scroller.current,
		estimateSize: () => rowHeight,
		overscan: 12,
	});
	// The spacing can change while the list is open (design mode): rows are laid out again at the new height.
	useEffect(() => virtual.measure(), [rowHeight, virtual]);
	const items = virtual.getVirtualItems();
	const last = items.at(-1);
	useEffect(() => {
		if (last && last.index >= displayItems.length - 25) list.loadMore();
	}, [last?.index, displayItems.length]);

	// Rows animate in on the first load and when made here; never when scrolled to or refreshed (§7.9.3).
	const firstIds = useRef<Set<string> | null>(null);
	const firstAt = useRef(0);
	if (firstIds.current === null && rows.length && !list.isRefreshing) {
		firstIds.current = new Set(rows.slice(0, 20).map((r) => r.id));
		firstAt.current = Date.now();
	}
	// `layout` (§7.9.3): after a sort, filter or search, rows that stay glide from where they were; rows that join
	// enter. Paging in more rows, or a refresh that changes nothing, moves nothing.
	const lastStarts = useRef(new Map<string, number>());
	const lastOrder = useRef('');
	const order = rows
		.slice(0, 60)
		.map((r) => r.id)
		.join(',');
	const reordered = lastOrder.current !== '' && lastOrder.current !== order;
	const rowGroup = useRef<HTMLDivElement>(null);
	const reduced = useReducedMotion();
	useLayoutEffect(() => {
		const before = lastStarts.current;
		const next = new Map<string, number>();
		for (const vr of virtual.getVirtualItems()) {
			const item = displayItems[vr.index];
			if (item?.kind === 'row') next.set(item.row.id, vr.start);
		}
		if (lastOrder.current && lastOrder.current !== order && !reduced) {
			const view = scroller.current?.clientHeight ?? 800;
			let moved = 0;
			for (const el of rowGroup.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? []) {
				const id = el.dataset.rowId ?? '';
				const was = before.get(id);
				const now = next.get(id);
				if (was === undefined || now === undefined || was === now || Math.abs(was - now) > view * 1.5) continue;
				if (++moved > 60) break;
				glide(el, was - now);
			}
		}
		lastStarts.current = next;
		lastOrder.current = order;
	});
	// Rows joining after a sort or filter keep animating until they're in, whatever renders meanwhile.
	const joined = useRef(new Map<string, number>());
	const animateRow = (r: RecordRow, i: number) => {
		if (reordered && !lastStarts.current.has(r.id) && i < 30) joined.current.set(r.id, Date.now());
		const j = joined.current.get(r.id);
		return (
			isFresh(r.id) ||
			(Date.now() - firstAt.current < 600 && firstIds.current?.has(r.id) && i < 20) ||
			(j !== undefined && Date.now() - j < 700)
		);
	};
	// Someone else's change (a newer version that wasn't saved here) flashes amber (§7.9.3).
	const versions = useRef(new Map<string, number>());
	const elsewhere = useRef(new Map<string, { v: number; at: number }>());
	const changedElsewhere = (r: RecordRow): number | undefined => {
		const was = versions.current.get(r.id);
		if (was !== undefined && typeof r.version === 'number' && r.version > was && !changedAt(r.id))
			elsewhere.current.set(r.id, { v: r.version, at: Date.now() });
		const f = elsewhere.current.get(r.id);
		return f && Date.now() - f.at < 1500 ? f.v : undefined;
	};
	useEffect(() => {
		for (const r of rows) if (typeof r.version === 'number') versions.current.set(r.id, r.version);
	});

	// The active cell and editing (§7.9.2).
	const [active, setActive] = useState<Cell | undefined>();
	const [editing, setEditing] = useState<(Cell & { text?: string }) | undefined>();
	const editingNow = useRef(false);
	editingNow.current = Boolean(editing);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const pending = useRef<{ value: unknown; display?: unknown; changed: boolean }>({ value: null, changed: false });
	const grid = useRef<HTMLDivElement>(null);

	// Focus returns to the grid after an edit, but never takes it from an editor that has just opened.
	const focusGrid = () =>
		requestAnimationFrame(() => {
			if (!editingNow.current) grid.current?.focus({ preventScroll: true });
		});
	const moveTo = useCallback(
		(c: Cell) => {
			const r = Math.max(0, Math.min(rows.length - 1, c.row));
			const col = Math.max(0, Math.min(columns.length - 1, c.col));
			setActive({ row: r, col });
			virtual.scrollToIndex(grouped.rowToVirtual.get(r) ?? r, { align: 'auto' });
			const el = scroller.current;
			if (el) {
				const left = tickW + widths.slice(0, col).reduce((a, b) => a + b, 0);
				const right = left + (widths[col] ?? 0);
				const pinned = tickW + (widths[0] ?? 0);
				if (col > 0 && left - pinned < el.scrollLeft) el.scrollLeft = left - pinned;
				else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
			}
		},
		[rows.length, columns.length, virtual, widths, tickW, grouped.rowToVirtual],
	);

	const startEdit = (c: Cell, text?: string) => {
		const row = rows[c.row];
		const f = columns[c.col];
		if (!row || !f) return;
		const reason = readOnlyReason(rt, f, row.id);
		if (reason) {
			notify(reason);
			return;
		}
		pending.current = { value: row[f.name], changed: false };
		setActive(c);
		setEditing({ ...c, text });
	};

	const commit = async (how: 'enter' | 'tab' | 'shift-tab' | 'escape' | 'blur' | 'picked') => {
		const at = editing;
		if (!at) return;
		setEditing(undefined);
		const row = rows[at.row];
		const f = columns[at.col];
		if (how !== 'escape' && row && f && pending.current.changed) {
			const key = `${row.id}:${f.name}`;
			const value = pending.current.value;
			const display = pending.current.display ?? value;
			setErrors((e) => {
				const { [key]: _, ...rest } = e;
				return rest;
			});
			void editor
				.save(
					row,
					{ [f.name]: value },
					{ [f.name]: display },
					{ quiet: true, label: `Changed ${f.label.toLowerCase()} on ${recordTitle(rt, row)}` },
				)
				.then((r) => {
					if (!r.ok) {
						const msg = r.fieldErrors?.[f.name] ?? r.error ?? "Couldn't save";
						setErrors((e) => ({ ...e, [key]: msg }));
						setTimeout(() => setErrors((e) => (e[key] === msg ? (({ [key]: _, ...rest }) => rest)(e) : e)), 6000);
					}
				});
		}
		if (how === 'enter') moveTo({ row: at.row + 1, col: at.col });
		else if (how === 'tab') moveTo({ row: at.row, col: at.col + 1 });
		else if (how === 'shift-tab') moveTo({ row: at.row, col: at.col - 1 });
		if (how !== 'blur') focusGrid();
	};

	const clearCell = (c: Cell) => {
		const row = rows[c.row];
		const f = columns[c.col];
		if (!row || !f || readOnlyReason(rt, f, row.id)) return;
		if (f.required) return notify(`${f.label} can't be empty`);
		void editor.save(row, { [f.name]: null }, { [f.name]: null }, { quiet: false });
	};

	const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
		if (editing || e.target !== grid.current) return;
		const a = active ?? { row: 0, col: 0 };
		const meta = e.metaKey || e.ctrlKey;
		const map: Record<string, Cell> = {
			ArrowDown: { row: a.row + 1, col: a.col },
			ArrowUp: { row: a.row - 1, col: a.col },
			ArrowRight: { row: a.row, col: a.col + 1 },
			ArrowLeft: { row: a.row, col: a.col - 1 },
			Home: { row: meta ? 0 : a.row, col: 0 },
			End: { row: meta ? rows.length - 1 : a.row, col: columns.length - 1 },
		};
		if (map[e.key]) {
			e.preventDefault();
			return moveTo(map[e.key]);
		}
		if (!active) return;
		if (e.key === 'Tab') {
			e.preventDefault();
			return moveTo({ row: a.row, col: a.col + (e.shiftKey ? -1 : 1) });
		}
		if (e.key === 'Enter' || e.key === 'F2') {
			e.preventDefault();
			return startEdit(a);
		}
		if (e.key === ' ' && rows[a.row]) {
			e.preventDefault();
			const f = columns[a.col];
			if (f?.type === 'boolean' && !readOnlyReason(rt, f, rows[a.row].id))
				return void editor.save(rows[a.row], { [f.name]: rows[a.row][f.name] !== true }, undefined, { quiet: false });
			return peek.open(rt.name, rows[a.row].id);
		}
		if (e.key === 'Backspace' || e.key === 'Delete') {
			e.preventDefault();
			return clearCell(a);
		}
		if (e.key === 'Escape') return setActive(undefined);
		if (meta && e.key === 'c') {
			const row = rows[a.row];
			const f = columns[a.col];
			if (row && f) void navigator.clipboard?.writeText(displayText(formatValue(f, row[f.name])));
			return;
		}
		// Typing starts editing, replacing what is there.
		if (e.key.length === 1 && !meta && !e.altKey) {
			const f = columns[a.col];
			if (f && ['text', 'longText', 'email', 'phone', 'url', 'number', 'currency', 'percent'].includes(f.type)) {
				e.preventDefault();
				startEdit(a, e.key);
				const numeric = f.type === 'number' || f.type === 'currency' || f.type === 'percent';
				const n = Number(e.key);
				pending.current = numeric
					? Number.isFinite(n)
						? { value: n, changed: true }
						: { value: rows[a.row]?.[f.name], changed: false }
					: { value: e.key, changed: true };
			} else if (f) {
				e.preventDefault();
				startEdit(a);
			}
		}
	};

	const onPaste = async (e: React.ClipboardEvent) => {
		if (editing || !active) return;
		const text = e.clipboardData.getData('text/plain');
		if (!text) return;
		e.preventDefault();
		const block = parseTsv(text);
		const problems: string[] = [];
		let changedCount = 0;
		for (let i = 0; i < block.length; i++) {
			const row = rows[active.row + i];
			if (!row) break;
			const values: Record<string, unknown> = {};
			block[i].forEach((raw, j) => {
				const f = columns[active.col + j];
				if (!f) return;
				const why = readOnlyReason(rt, f, row.id);
				if (why) return;
				const c = coerce(f, raw);
				if (c.ok) values[f.name] = c.value;
				else problems.push(c.reason);
			});
			if (Object.keys(values).length) {
				changedCount++;
				void editor.save(row, values, values, { quiet: true });
			}
		}
		if (problems.length)
			notify(`Pasted into ${changedCount} rows; some cells were skipped`, {
				description: problems[0],
				tone: 'warning',
			});
		else if (changedCount > 1) notify(`Pasted into ${changedCount} rows`, { tone: 'success' });
	};

	// Quick create: a blank row at the end; typing a title adds the record with the list's filter values filled in.
	const [newTitle, setNewTitle] = useState<string | null>(null);
	const createRow = async () => {
		const title = newTitle?.trim();
		setNewTitle(null);
		if (!title || !columns[0]) return;
		const r = await editor.create({ ...prefillFrom(filter, env.runtime.currentMember), [columns[0].name]: title });
		if (!r.ok) notify(`Couldn't add it: ${r.error}`, { tone: 'danger' });
		focusGrid();
	};

	const toggleSort = (f: Column) => {
		if (!f.capabilities.sort) return;
		const cur = sort?.[0];
		if (cur?.field !== f.name) setSort([{ field: f.name, direction: 'asc' }]);
		else if (cur.direction === 'asc') setSort([{ field: f.name, direction: 'desc' }]);
		else setSort(undefined);
	};

	// Drag a header's edge to resize, or the header to reorder.
	const resize = (name: string, start: number, startX: number) => {
		const move = (e: PointerEvent) =>
			update((p) => ({ ...p, widths: { ...p.widths, [name]: Math.max(64, Math.round(start + e.clientX - startX)) } }));
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	};
	const [dragging, setDragging] = useState<string | null>(null);
	const reorder = (from: string, to: string) => {
		if (from === to) return;
		const names = columns.map((c) => c.name);
		const rest = all.map((c) => c.name).filter((n) => !names.includes(n));
		const next = names.filter((n) => n !== from);
		next.splice(next.indexOf(to) + (names.indexOf(from) < names.indexOf(to) ? 1 : 0), 0, from);
		update((p) => ({ ...p, order: [...next, ...rest] }));
	};

	// Rows re-render only when they change (§7.9.8): what they call goes through one stable object.
	const latest = useRef({ startEdit, commit, setActive, focusGrid, setTicked, peek, editor, pending });
	latest.current = { startEdit, commit, setActive, focusGrid, setTicked, peek, editor, pending };
	const actions = useMemo<RowActions>(
		() => ({
			click: (index, col, id) => {
				const l = latest.current;
				if (col === 0) return l.peek.open(rt.name, id);
				l.setActive({ row: index, col });
				l.focusGrid();
			},
			dblClick: (index, col) => latest.current.startEdit({ row: index, col }),
			change: (value, display) => {
				latest.current.pending.current = { value, display, changed: true };
			},
			done: (how) => void latest.current.commit(how),
			tick: (id, on) =>
				latest.current.setTicked((t) => {
					const next = new Set(t);
					if (on) next.add(id);
					else next.delete(id);
					return next;
				}),
			remove: (row) => void latest.current.editor.remove(row),
		}),
		[rt.name],
	);
	const rowErrors = useMemo(() => {
		const m = new Map<string, Record<string, string>>();
		for (const [k, v] of Object.entries(errors)) {
			const [id, field] = [k.slice(0, k.lastIndexOf(':')), k.slice(k.lastIndexOf(':') + 1)];
			m.set(id, { ...(m.get(id) ?? {}), [field]: v });
		}
		return m;
	}, [errors]);

	if (list.isPending) return <GridSkeleton columns={Math.min(columns.length, 6)} embedded={embedded} />;
	if (!rawRows.length && empty && newTitle === null) return <>{empty}</>;

	const allTicked = rows.length > 0 && rows.every((r) => ticked.has(r.id));
	const someTicked = rows.some((r) => ticked.has(r.id));
	const pinnedStyle = (left: number): CSSProperties => ({ position: 'sticky', left, zIndex: 2 });

	const selected = rows.filter((r) => ticked.has(r.id));
	return (
		<div className="flex flex-col gap-2">
			{selected.length > 0 && (
				<Suspense fallback={null}>
					<BulkBar rt={rt} rows={selected} options={bulk} onClear={() => setTicked(new Set())} />
				</Suspense>
			)}
			<div className="overflow-hidden rounded-ui border border-line bg-surface shadow-ui">
				<div
					ref={scroller}
					className={cn(
						'relative overflow-auto overscroll-x-contain',
						list.isRefreshing && 'opacity-80 transition-opacity',
					)}
					style={{ maxHeight: height }}
				>
					<div
						ref={grid}
						role="grid"
						aria-label={view.label}
						aria-rowcount={(list.total ?? rows.length) + 1}
						aria-colcount={columns.length}
						tabIndex={0}
						onKeyDown={onKey}
						onPaste={onPaste}
						className="relative min-w-max outline-none"
					>
						{/* Header: stays at the top while the rows scroll. */}
						<div role="rowgroup" className="sticky top-0 z-10">
							<div
								role="row"
								className="grid border-b border-line bg-subtle text-[13px] font-medium text-muted"
								style={{ gridTemplateColumns: template }}
							>
								{canTick && (
									<div
										role="columnheader"
										aria-label="Select"
										className="flex items-center justify-center bg-subtle"
										style={pinnedStyle(0)}
									>
										<Checkbox
											aria-label="Select all"
											checked={allTicked ? true : someTicked ? 'indeterminate' : false}
											onCheckedChange={(on) => setTicked(() => (on ? new Set(rows.map((r) => r.id)) : new Set()))}
										/>
									</div>
								)}
								{columns.map((c, i) => {
									const s = sort?.[0]?.field === c.name ? sort[0].direction : undefined;
									return (
										<div
											key={c.name}
											role="columnheader"
											aria-sort={s === 'asc' ? 'ascending' : s === 'desc' ? 'descending' : undefined}
											draggable
											onDragStart={(e) => {
												setDragging(c.name);
												e.dataTransfer.effectAllowed = 'move';
											}}
											onDragOver={(e) => dragging && e.preventDefault()}
											onDrop={() => dragging && reorder(dragging, c.name)}
											onDragEnd={() => setDragging(null)}
											className={cn(
												'group/h relative flex h-9 items-center gap-1.5 border-r border-line/60 bg-subtle px-2',
												NUMERIC.has(c.type) && 'flex-row-reverse',
												i === 0 && 'border-r-line',
												dragging === c.name && 'opacity-50',
											)}
											style={i === 0 ? pinnedStyle(tickW) : undefined}
										>
											<button
												type="button"
												onClick={() => toggleSort(c)}
												disabled={!c.capabilities.sort}
												className={cn(
													'flex min-w-0 items-center gap-1.5 hover:text-fg',
													NUMERIC.has(c.type) && 'flex-row-reverse',
													s && 'text-fg',
												)}
											>
												<FieldIcon field={c} className="size-3.5 shrink-0 opacity-70" />
												<span className="truncate">{c.label}</span>
												{s === 'asc' && <IconArrowUp className="size-3 shrink-0" />}
												{s === 'desc' && <IconArrowDown className="size-3 shrink-0" />}
											</button>
											<Menu>
												<MenuTrigger asChild>
													<button
														type="button"
														aria-label={`${c.label} options`}
														className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded bg-subtle p-0.5 opacity-0 shadow-ui hover:bg-hover group-hover/h:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
													>
														<IconChevronDown className="size-3.5" />
													</button>
												</MenuTrigger>
												<MenuContent align="start">
													<MenuItem
														icon={<IconArrowUp />}
														disabled={!c.capabilities.sort}
														onSelect={() => setSort([{ field: c.name, direction: 'asc' }])}
													>
														Sort A → Z
													</MenuItem>
													<MenuItem
														icon={<IconArrowDown />}
														disabled={!c.capabilities.sort}
														onSelect={() => setSort([{ field: c.name, direction: 'desc' }])}
													>
														Sort Z → A
													</MenuItem>
													{i > 0 && (
														<>
															<MenuSeparator />
															<MenuItem
																icon={<IconEyeOff />}
																onSelect={() =>
																	update((p) => ({
																		...p,
																		hidden: [...(p.hidden ?? []), c.name],
																		shown: (p.shown ?? []).filter((n) => n !== c.name),
																	}))
																}
															>
																Hide column
															</MenuItem>
														</>
													)}
												</MenuContent>
											</Menu>
											<span
												role="separator"
												aria-orientation="vertical"
												aria-label={`Resize ${c.label}`}
												onPointerDown={(e) => {
													e.preventDefault();
													e.stopPropagation();
													resize(c.name, widths[i], e.clientX);
												}}
												className="absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize after:absolute after:inset-y-2 after:left-1/2 after:w-px after:bg-transparent hover:after:bg-ring"
											/>
										</div>
									);
								})}
								<div role="columnheader" aria-label="More" className="bg-subtle" />
							</div>
						</div>

						{/* Rows */}
						<div ref={rowGroup} role="rowgroup" className="relative" style={{ height: virtual.getTotalSize() }}>
							{items.map((vr) => {
								const item = displayItems[vr.index];
								if (!item) return null;
								if (item.kind === 'new')
									return (
										<NewRow
											key="__new"
											top={vr.start}
											height={rowHeight}
											template={template}
											tickW={tickW}
											label={rt.label}
											value={newTitle}
											onStart={() => setNewTitle('')}
											onChange={setNewTitle}
											onCommit={createRow}
											onCancel={() => setNewTitle(null)}
										/>
									);
								if (item.kind === 'group' && groupField) {
									const expanded = !collapsedGroups.has(item.key);
									return (
										<div
											key={`grp:${item.key}`}
											role="row"
											className="grid border-b border-line bg-subtle/80 text-sm"
											style={{
												position: 'absolute',
												top: 0,
												left: 0,
												width: '100%',
												height: rowHeight,
												transform: `translateY(${vr.start}px)`,
												gridTemplateColumns: template,
											}}
										>
											{canTick && <div role="gridcell" style={pinnedStyle(0)} className="bg-subtle/80" />}
											{columns.map((c, ci) => (
												<div
													key={c.name}
													role="gridcell"
													className={cn(
														'flex items-center gap-2 px-2',
														ci === 0 && 'bg-subtle/80',
														ci > 0 && NUMERIC.has(c.type) && 'justify-end',
													)}
													style={ci === 0 ? pinnedStyle(tickW) : undefined}
												>
													{ci === 0 ? (
														<button
															type="button"
															aria-expanded={expanded}
															onClick={() => toggleGroup(item.key)}
															className="flex min-w-0 items-center gap-1.5 font-medium text-fg hover:text-accent"
														>
															<IconChevronRight
																className={cn(
																	'size-3.5 shrink-0 text-muted transition-transform',
																	expanded && 'rotate-90',
																)}
															/>
															{item.value === null ? (
																<span className="text-muted">Empty</span>
															) : (
																<FieldValue field={groupField} value={item.value} compact />
															)}
															<span className="rounded bg-surface px-1.5 py-px text-xs font-normal tabular text-muted">
																{item.count}
															</span>
														</button>
													) : (
														totals
															.filter((t) => t.field === c.name && item.sums[`${t.fn}:${t.field}`] !== undefined)
															.slice(0, 1)
															.map((t) => (
																<span key={t.fn} className="text-xs font-medium tabular text-muted">
																	{displayText(formatValue(c, item.sums[`${t.fn}:${t.field}`]))}
																</span>
															))
													)}
												</div>
											))}
											<div role="gridcell" />
										</div>
									);
								}
								if (item.kind !== 'row') return null;
								const row = item.row;
								const rowIndex = item.rowIndex;
								const err = rowErrors.get(row.id);
								return (
									<GridRow
										key={row.id}
										rt={rt}
										row={row}
										index={rowIndex}
										top={vr.start}
										height={rowHeight}
										template={template}
										columns={columns}
										tickW={tickW}
										canTick={canTick}
										color={highlight(row)}
										flash={changedAt(row.id)}
										flashOther={changedElsewhere(row)}
										ticked={ticked.has(row.id)}
										open={peek.current?.id === row.id}
										animate={Boolean(animateRow(row, rowIndex))}
										activeCol={active?.row === rowIndex ? active.col : -1}
										editingCol={editing?.row === rowIndex ? editing.col : -1}
										editingText={editing?.row === rowIndex ? editing.text : undefined}
										errors={err}
										actions={actions}
									/>
								);
							})}
						</div>

						{/* Totals stay at the bottom. */}
						{totals.length > 0 && list.sums && (
							<div role="rowgroup" className="sticky bottom-0 z-10">
								<div
									role="row"
									aria-label="Totals"
									className="grid border-t border-line bg-subtle text-sm"
									style={{ gridTemplateColumns: template }}
								>
									{canTick && <div role="gridcell" />}
									{columns.map((c, ci) => (
										<div
											key={c.name}
											role="gridcell"
											className={cn(
												'flex min-h-9 flex-col justify-center px-2 py-1',
												NUMERIC.has(c.type) && 'items-end',
											)}
											style={ci === 0 ? { ...pinnedStyle(tickW), background: 'var(--ui-subtle)' } : undefined}
										>
											{totals
												.filter((t) => t.field === c.name)
												.map((t) => (
													<span key={t.fn} className="flex items-baseline gap-1.5">
														<span className="text-[11px] uppercase tracking-wide text-muted">{TOTAL_WORDS[t.fn]}</span>
														<span className="font-semibold tabular">
															{list.sums?.[`${t.fn}:${t.field}`] == null ? (
																'—'
															) : typeof list.sums[`${t.fn}:${t.field}`] === 'number' ? (
																<CountUp
																	value={list.sums[`${t.fn}:${t.field}`] as number}
																	format={(n) => displayText(formatValue(c, n))}
																/>
															) : (
																<FieldValue field={c} value={list.sums[`${t.fn}:${t.field}`]} compact />
															)}
														</span>
													</span>
												))}
										</div>
									))}
									<div role="gridcell" />
								</div>
							</div>
						)}
					</div>
				</div>
				<div className="flex h-8 items-center justify-between border-t border-line bg-subtle px-3 text-xs text-muted">
					<span className="tabular">
						{list.total !== undefined
							? count(list.total, rt.label, rt.pluralLabel)
							: count(rows.length, rt.label, rt.pluralLabel)}
						{selected.length > 0 && ` · ${selected.length} selected`}
					</span>
					{list.loadingMore && <span>Loading more…</span>}
				</div>
			</div>
		</div>
	);
}

interface RowActions {
	click: (index: number, col: number, id: string) => void;
	dblClick: (index: number, col: number) => void;
	change: (value: unknown, display?: unknown) => void;
	done: (how: DoneHow) => void;
	tick: (id: string, on: boolean) => void;
	remove: (row: RecordRow) => void;
}

const pinned = (left: number): CSSProperties => ({ position: 'sticky', left, zIndex: 2 });

/** One row of the grid; it re-renders only when its own record, state or layout changes. */
const GridRow = memo(function GridRow({
	rt,
	row,
	index,
	top,
	height,
	template,
	columns,
	tickW,
	canTick,
	color,
	flash,
	flashOther,
	ticked,
	open,
	animate,
	activeCol,
	editingCol,
	editingText,
	errors,
	actions,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	index: number;
	top: number;
	height: number;
	template: string;
	columns: Column[];
	tickW: number;
	canTick: boolean;
	color?: string;
	flash?: number;
	/** Someone else's change: the version it arrived as. */
	flashOther?: number;
	ticked: boolean;
	open: boolean;
	animate: boolean;
	activeCol: number;
	editingCol: number;
	editingText?: string;
	errors?: Record<string, string>;
	actions: RowActions;
}) {
	return (
		<div
			role="row"
			data-row-id={row.id}
			aria-rowindex={index + 2}
			aria-selected={ticked || undefined}
			className={cn(
				'group/r absolute left-0 grid w-full border-b border-line/70 text-sm transition-[opacity,background-color] duration-150',
				(row as { __leaving?: boolean }).__leaving && 'animate-exit',
				open ? 'bg-selected' : ticked ? 'bg-selected/70' : 'bg-surface hover:bg-subtle',
				animate && 'animate-enter',
			)}
			style={{
				top,
				height,
				gridTemplateColumns: template,
				animationDelay: `${Math.min(index * 30, 300)}ms`,
				...(color
					? {
							boxShadow: `inset 3px 0 0 var(--chip-${color}-dot)`,
							backgroundColor: `color-mix(in oklab, var(--chip-${color}-bg) 55%, var(--ui-surface))`,
						}
					: {}),
			}}
		>
			{flash && <span key={flash} className="pointer-events-none absolute inset-0 animate-flash" />}
			{flashOther && (
				<span key={`o${flashOther}`} className="pointer-events-none absolute inset-0 animate-flash-other" />
			)}
			{canTick && (
				<div role="gridcell" className="flex items-center justify-center bg-inherit" style={pinned(0)}>
					<Checkbox
						aria-label={`Select ${recordTitle(rt, row)}`}
						checked={ticked}
						onCheckedChange={(on) => actions.tick(row.id, on)}
					/>
				</div>
			)}
			{columns.map((c, ci) => {
				const isActive = activeCol === ci;
				const isEditing = editingCol === ci;
				const err = errors?.[c.name];
				const locked = isActive ? readOnlyReason(rt, c, row.id) : undefined;
				return (
					<div
						key={c.name}
						role="gridcell"
						aria-selected={isActive || undefined}
						onClick={() => !isEditing && actions.click(index, ci, row.id)}
						onDoubleClick={() => actions.dblClick(index, ci)}
						className={cn(
							'relative flex min-w-0 items-center border-r border-line/50 px-2 bg-inherit',
							NUMERIC.has(c.type) && 'justify-end',
							ci === 0 && 'cursor-pointer border-r-line font-medium',
							isActive && !isEditing && 'z-[1] outline-2 -outline-offset-2 outline-ring',
							err && 'animate-shake bg-danger-soft outline-2 -outline-offset-2 outline-danger',
						)}
						style={ci === 0 ? pinned(tickW) : undefined}
					>
						{isEditing ? (
							<div
								className={cn(
									'absolute top-0 left-0 z-20 min-h-full min-w-full bg-surface shadow-ui-lg outline-2 -outline-offset-2 outline-ring',
									(c.type === 'longText' || c.type === 'richText') && 'w-[max(100%,320px)]',
								)}
							>
								<Suspense fallback={<Skeleton className="h-full w-full" />}>
									<FieldEditor
										bare
										field={c}
										value={row[c.name]}
										labels={referenceLabels(row[c.name])}
										initialText={editingText}
										onChange={actions.change}
										onDone={actions.done}
									/>
								</Suspense>
							</div>
						) : ci === 0 ? (
							<span className="flex min-w-0 flex-1 items-center gap-1.5">
								<span
									data-hero={row.id}
									className="truncate text-fg underline-offset-2 decoration-line-strong group-hover/r:underline"
								>
									{recordTitle(rt, row)}
								</span>
								{flash && <Confirm key={flash} className="shrink-0" />}
								<span
									className="ml-auto inline-flex shrink-0 rounded p-0.5 text-muted opacity-0 transition-opacity duration-150 group-hover/r:opacity-100"
									aria-hidden
								>
									<IconArrowsDiagonal className="size-3.5" />
								</span>
							</span>
						) : (
							<FieldValue field={c} value={row[c.name]} record={row} compact className="w-full" />
						)}
						{err && !isEditing && (
							<Tooltip label={err}>
								<span
									className="absolute top-0.5 right-0.5 size-2 rounded-full bg-danger"
									role="img"
									aria-label={err}
								/>
							</Tooltip>
						)}
						{locked && !isEditing && (
							<Tooltip label={locked}>
								<IconLock className="ml-1 size-3 shrink-0 text-muted" aria-label={locked} />
							</Tooltip>
						)}
					</div>
				);
			})}
			<div role="gridcell" className="flex items-center justify-end bg-inherit pr-1">
				<RowMenu rt={rt} row={row} onDelete={() => actions.remove(row)} />
			</div>
		</div>
	);
});

function RowMenu({ rt, row, onDelete }: { rt: ResolvedRecordType; row: RecordRow; onDelete: () => void }) {
	const peek = usePeek();
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					aria-label={`More for ${recordTitle(rt, row)}`}
					className="rounded p-1 text-muted opacity-0 transition-opacity duration-150 hover:bg-hover hover:text-fg group-hover/r:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
				>
					<svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden>
						<circle cx="3" cy="8" r="1.4" />
						<circle cx="8" cy="8" r="1.4" />
						<circle cx="13" cy="8" r="1.4" />
					</svg>
				</button>
			</MenuTrigger>
			<MenuContent>
				<MenuItem icon={<IconArrowsDiagonal />} onSelect={() => peek.open(rt.name, row.id)}>
					Open
				</MenuItem>
				{rt.operations.delete && (
					<>
						<MenuSeparator />
						<MenuItem icon={<IconTrash />} tone="danger" onSelect={onDelete}>
							Delete
						</MenuItem>
					</>
				)}
			</MenuContent>
		</Menu>
	);
}

function NewRow({
	top,
	height,
	template,
	tickW,
	label,
	value,
	onStart,
	onChange,
	onCommit,
	onCancel,
}: {
	top: number;
	height: number;
	template: string;
	tickW: number;
	label: string;
	value: string | null;
	onStart: () => void;
	onChange: (v: string) => void;
	onCommit: () => void;
	onCancel: () => void;
}) {
	return (
		<div
			role="row"
			className="absolute left-0 grid w-full border-b border-line/70 bg-surface text-sm"
			style={{ top, height, gridTemplateColumns: template }}
		>
			{tickW > 0 && <div role="gridcell" />}
			<div role="gridcell" className="flex items-center px-1" style={{ position: 'sticky', left: tickW }}>
				{value === null ? (
					<Button variant="ghost" size="sm" className="text-muted" onClick={onStart}>
						<IconPlus className="size-4" /> New {label.toLowerCase()}
					</Button>
				) : (
					<input
						// biome-ignore lint/a11y/noAutofocus: the person just asked to type here
						autoFocus
						aria-label={`New ${label.toLowerCase()}`}
						placeholder={`Name the new ${label.toLowerCase()}, then press Enter`}
						className="h-8 w-full rounded-control border border-ring bg-surface px-2 outline-none ring-3 ring-ring/20"
						value={value}
						onChange={(e) => onChange(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') onCommit();
							if (e.key === 'Escape') onCancel();
						}}
						onBlur={() => (value.trim() ? onCommit() : onCancel())}
					/>
				)}
			</div>
		</div>
	);
}

export function GridSkeleton({ columns, embedded }: { columns: number; embedded?: boolean }) {
	return (
		<div
			className="overflow-hidden rounded-ui border border-line bg-surface shadow-ui"
			role="status"
			aria-busy
			aria-label="Loading"
		>
			<div className="flex h-9 items-center gap-4 border-b border-line bg-subtle px-3">
				{Array.from({ length: columns }, (_, i) => (
					<Skeleton key={`h${i}`} className={cn('h-3', i === 0 ? 'w-40' : 'w-20')} />
				))}
			</div>
			{Array.from({ length: embedded ? 4 : 8 }, (_, r) => (
				<div key={`r${r}`} className="flex h-(--ui-row) items-center gap-4 border-b border-line/60 px-3">
					{Array.from({ length: columns }, (_, i) => (
						<Skeleton key={`c${i}`} className={cn('h-3', i === 0 ? 'w-44' : r % 2 ? 'w-16' : 'w-24')} />
					))}
				</div>
			))}
		</div>
	);
}
