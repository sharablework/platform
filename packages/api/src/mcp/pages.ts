/**
 * Dashboard pages, lists and records worked out for one person (§7.3, §10.3), for MCP.
 *
 * - `pageBlocks` produces the compact model-facing `structuredContent` summary (shared by `show_page` and `show_preview`).
 * - `buildPageDisplay`, `buildListDisplay` and `buildRecordDisplay` produce the rich widget-only `_meta` payloads
 *   carrying the app's exact theme, 12-column grid layout, formatted values, interactive chart specs, embedded list
 *   records, pivot matrices, callouts, actions, tabs, accordions, master-detail state and page filter controls.
 */
import type { AppRuntime, QueryResult, RecordOutput } from '@sharablework/core';
import {
	allowedTransitionsFrom,
	andFilters,
	assertNever,
	type Block,
	type CapabilityMap,
	type ChartKind,
	capabilityReason,
	type DetailViewDef,
	type Filter,
	type FormViewDef,
	type LeafBlock,
	type ListViewDef,
	matchesFilter,
	type PageActionItem,
	type PageBlockKind,
	type PageDef,
	type ResolvedField,
	type ResolvedRecordType,
	type ResolvedView,
	type Section,
	type SortSpec,
	type TotalFn,
} from '@sharablework/metadata';
import {
	formatMetricValue,
	formatWidgetCell,
	NUMERIC_FIELD_TYPES,
	optionColorFor,
	resolveQueryField,
	type WidgetCell,
	type WidgetThemePayload,
	widgetTheme,
} from './theme.ts';

// -------------------------------------------------------------------------------------------------
// Model-facing summary shapes (preserved for backward compatibility with model tools & tests)
// -------------------------------------------------------------------------------------------------

/** Declared MCP `pageBlocks` support across all canonical PageBlockKind variants (ADR 0004). */
export const MCP_PAGE_BLOCK_CAPABILITIES: CapabilityMap<PageBlockKind> = {
	view: 'full',
	form: { level: 'degraded', reason: 'Forms are interactive and must be filled in the web app.' },
	metric: 'full',
	chart: 'full',
	table: 'full',
	pivot: 'full',
	embed: { level: 'unsupported', reason: 'Embedded external content is only shown in the web app.' },
	markdown: 'full',
	image: { level: 'unsupported', reason: 'Images are only shown in the web app.' },
	callout: 'full',
	actions: { level: 'degraded', reason: 'Page action buttons run from the web app or MCP action tools.' },
	detail: { level: 'degraded', reason: 'Inline master-detail selection is interactive in the web app.' },
	component: { level: 'unsupported', reason: 'Custom UI components render in the web app.' },
	connections: { level: 'unsupported', reason: 'Personal account OAuth connections are managed in the web app.' },
	tabs: 'full',
	accordion: 'full',
};

/** A summary's answer in words: columns by label, group values as labels, measures as numbers. */
export interface SummaryWords {
	columns: string[];
	rows: Record<string, unknown>[];
	measures: { name: string; label: string }[];
}

export type PageBlockOut =
	| { kind: 'number'; title?: string; value: number | null }
	| { kind: string; title?: string; chart?: string; columns: string[]; rows: Record<string, unknown>[] }
	| { kind: 'list'; title?: string; view: string }
	| { kind: 'text'; title?: string; text: string }
	| { kind: 'unavailable'; title?: string; reason: string };

/** Turn a raw `QueryResult` into model-readable `SummaryWords`. */
export function queryToSummaryWords(res: QueryResult, runtime: AppRuntime): SummaryWords {
	const words = (column: QueryResult['columns'][number], v: unknown) => {
		if (v === null || v === undefined) return null;
		if (column.kind === 'measure') return v;
		const label = res.labels[column.name]?.[String(v)];
		if (label) return label;
		const f = resolveQueryField(runtime, res.recordType, column.field);
		return f?.options?.find((o) => o.value === v)?.label ?? v;
	};
	return {
		columns: res.columns.map((c) => c.label),
		rows: res.rows.map((row) => Object.fromEntries(res.columns.map((c) => [c.label, words(c, row[c.name])]))),
		measures: res.columns.filter((c) => c.kind === 'measure'),
	};
}

async function evaluateBlock(
	b: Block,
	runtime: AppRuntime,
	summary: (query: string) => Promise<SummaryWords>,
	out: PageBlockOut[],
	prefix?: string,
): Promise<void> {
	const rawTitle = 'title' in b ? b.title : undefined;
	const title = prefix ? (rawTitle ? `${prefix}: ${rawTitle}` : prefix) : rawTitle;
	try {
		switch (b.kind) {
			case 'metric': {
				const s = await summary(b.query);
				const label = s.measures.find((m) => m.name === b.measure)?.label ?? b.measure;
				const values = s.rows.map((row) => row[label]).filter((v): v is number => typeof v === 'number');
				out.push({ kind: 'number', title, value: values.length ? values.reduce((x, y) => x + y, 0) : null });
				return;
			}
			case 'chart': {
				const s = await summary(b.query);
				out.push({
					kind: `${b.chart} chart`,
					title,
					chart: b.chart,
					columns: s.columns,
					rows: s.rows,
				});
				return;
			}
			case 'table': {
				const s = await summary(b.query);
				out.push({ kind: 'table', title, columns: s.columns, rows: s.rows });
				return;
			}
			case 'pivot': {
				const s = await summary(b.query);
				out.push({ kind: 'pivot table', title, columns: s.columns, rows: s.rows });
				return;
			}
			case 'view': {
				out.push({ kind: 'list', title: title ?? runtime.views[b.view]?.view.label, view: b.view });
				return;
			}
			case 'markdown': {
				out.push({ kind: 'text', ...(title ? { title } : {}), text: b.content });
				return;
			}
			case 'callout': {
				out.push({ kind: 'text', ...(title ? { title } : {}), text: b.content });
				return;
			}
			case 'tabs': {
				for (const tab of b.tabs) {
					const tabPrefix = prefix ? `${prefix} › ${tab.label}` : tab.label;
					for (const child of tab.blocks) await evaluateBlock(child.block, runtime, summary, out, tabPrefix);
				}
				return;
			}
			case 'accordion': {
				for (const item of b.items) {
					const itemPrefix = prefix ? `${prefix} › ${item.label}` : item.label;
					for (const child of item.blocks) await evaluateBlock(child.block, runtime, summary, out, itemPrefix);
				}
				return;
			}
			case 'form':
			case 'embed':
			case 'image':
			case 'actions':
			case 'detail':
			case 'component':
			case 'connections': {
				const reason =
					capabilityReason(MCP_PAGE_BLOCK_CAPABILITIES[b.kind]) ??
					`Block '${b.kind}' is only available in the web app.`;
				out.push({ kind: 'unavailable', title: title ?? (b.kind === 'image' ? b.alt : undefined), reason });
				return;
			}
			default:
				return assertNever(b, 'Unhandled PageBlock kind in MCP pageBlocks');
		}
	} catch (e) {
		// A block the person can't see says so, like the page does.
		out.push({ kind: 'unavailable', title, reason: e instanceof Error ? e.message : String(e) });
	}
}

export async function pageBlocks(
	page: PageDef,
	runtime: AppRuntime,
	summary: (query: string) => Promise<SummaryWords>,
): Promise<PageBlockOut[]> {
	const blocks: PageBlockOut[] = [];
	for (const cell of page.layout.rows.flatMap((r) => r.cells)) {
		if (!cell.block) continue;
		await evaluateBlock(cell.block, runtime, summary, blocks);
	}
	return blocks;
}

/** The page to show: the one asked for, else the app's home page if it is a page, else its first dashboard. */
export function choosePage(runtime: AppRuntime, name?: string): PageDef | undefined {
	if (name) return runtime.pages[name];
	const home = runtime.app.home?.replace(/^page:/, '');
	if (home && runtime.pages[home]) return runtime.pages[home];
	const pages = Object.values(runtime.pages);
	return pages.find((p) => p.kind === 'dashboard') ?? pages[0];
}

/** Collect every query name referenced anywhere on a page (including inside tabs, accordions and metric comparisons). */
export function collectPageQueries(page: PageDef): { query: string; title: string }[] {
	const found: { query: string; title: string }[] = [];
	const seen = new Set<string>();
	const add = (query: string, title?: string) => {
		if (!seen.has(query)) {
			seen.add(query);
			found.push({ query, title: title || query });
		}
	};
	const visit = (b: Block | undefined) => {
		if (!b) return;
		if (b.kind === 'metric') {
			add(b.query, b.title);
			if (b.compare) add(b.compare.query, b.title);
		} else if (b.kind === 'chart' || b.kind === 'table' || b.kind === 'pivot') {
			add(b.query, b.title);
		} else if (b.kind === 'tabs') {
			for (const t of b.tabs) for (const c of t.blocks) visit(c.block);
		} else if (b.kind === 'accordion') {
			for (const it of b.items) for (const c of it.blocks) visit(c.block);
		}
	};
	for (const row of page.layout.rows) for (const cell of row.cells) visit(cell.block);
	return found;
}

// -------------------------------------------------------------------------------------------------
// Page filter parsing (mirrors `packages/runtime/src/page/filters.tsx`)
// -------------------------------------------------------------------------------------------------

export interface PageFilterCondition {
	field: string;
	op: string;
	value?: unknown;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function periodCondition(field: string, period: string, now = new Date()): PageFilterCondition | undefined {
	if (period === 'last30') return { field, op: 'lastDays', value: 30 };
	if (period === 'next30') return { field, op: 'nextDays', value: 30 };
	let from: Date;
	let to: Date;
	if (period === 'thisWeek') {
		from = new Date(now);
		from.setDate(now.getDate() - ((now.getDay() + 6) % 7));
		to = new Date(from);
		to.setDate(from.getDate() + 6);
	} else if (period === 'thisMonth') {
		from = new Date(now.getFullYear(), now.getMonth(), 1);
		to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
	} else if (period === 'thisQuarter') {
		const q = Math.floor(now.getMonth() / 3) * 3;
		from = new Date(now.getFullYear(), q, 1);
		to = new Date(now.getFullYear(), q + 3, 0);
	} else if (period === 'thisYear') {
		from = new Date(now.getFullYear(), 0, 1);
		to = new Date(now.getFullYear(), 11, 31);
	} else return undefined;
	return { field, op: 'between', value: [ymd(from), ymd(to)] };
}

function dateFilterCondition(field: string, raw: string, now = new Date()): PageFilterCondition | undefined {
	if (raw.includes('..')) {
		const [fromRaw, toRaw] = raw.split('..');
		const from = ISO_DAY.test(fromRaw ?? '') ? fromRaw : undefined;
		const to = ISO_DAY.test(toRaw ?? '') ? toRaw : undefined;
		if (from && to) return { field, op: 'between', value: [from, to] };
		if (from) return { field, op: 'gte', value: from };
		if (to) return { field, op: 'lte', value: to };
		return undefined;
	}
	return periodCondition(field, raw, now);
}

function numericRangeCondition(field: string, raw: string): PageFilterCondition | undefined {
	if (raw.includes('..')) {
		const [minRaw, maxRaw] = raw.split('..');
		const min = minRaw?.trim() ? Number(minRaw) : undefined;
		const max = maxRaw?.trim() ? Number(maxRaw) : undefined;
		const hasMin = min !== undefined && Number.isFinite(min);
		const hasMax = max !== undefined && Number.isFinite(max);
		if (hasMin && hasMax) return { field, op: 'between', value: [min, max] };
		if (hasMin) return { field, op: 'gte', value: min };
		if (hasMax) return { field, op: 'lte', value: max };
		return undefined;
	}
	const n = Number(raw);
	return Number.isFinite(n) ? { field, op: 'eq', value: n } : undefined;
}

function collectSelectParams(block: Block | undefined, out: Set<string>): void {
	if (!block) return;
	if ((block.kind === 'view' || block.kind === 'chart') && block.selectParam) out.add(block.selectParam);
	if (block.kind === 'tabs') for (const t of block.tabs) for (const c of t.blocks) collectSelectParams(c.block, out);
	if (block.kind === 'accordion')
		for (const it of block.items) for (const c of it.blocks) collectSelectParams(c.block, out);
}

/** Convert widget/tool `filters` (param name → string token) into page filter conditions. */
export function parsePageFilters(page: PageDef, filters: Record<string, string> | undefined): PageFilterCondition[] {
	if (!filters) return [];
	const out: PageFilterCondition[] = [];
	const seen = new Set<string>();
	for (const p of page.parameters ?? []) {
		const raw = filters[p.name]?.trim();
		const field = p.field ?? p.name;
		seen.add(p.name);
		if (!raw) continue;
		if (p.type === 'date' || p.type === 'datetime') {
			const c = dateFilterCondition(field, raw);
			if (c) out.push(c);
		} else if (p.type === 'number' || p.type === 'currency' || p.type === 'percent') {
			const c = numericRangeCondition(field, raw);
			if (c) out.push(c);
		} else if (p.type === 'boolean') {
			out.push({ field, op: 'eq', value: raw === 'yes' || raw === 'true' });
		} else if (p.type === 'text' || p.type === 'longText' || p.type === 'email' || p.type === 'multiSelect') {
			out.push({ field, op: 'contains', value: raw });
		} else if (p.type === 'reference' && raw === 'me') {
			out.push({ field, op: 'eq', value: { context: 'currentUser' } });
		} else {
			out.push({ field, op: 'eq', value: raw });
		}
	}
	const selectParams = new Set<string>();
	for (const row of page.layout.rows) for (const cell of row.cells) collectSelectParams(cell.block, selectParams);
	for (const sp of selectParams) {
		if (seen.has(sp)) continue;
		seen.add(sp);
		const raw = filters[sp]?.trim();
		if (raw) out.push({ field: sp, op: 'eq', value: raw });
	}
	return out;
}

/** Narrow page conditions to those whose field belongs to a given record type. */
export function filterForRecordType(
	conditions: PageFilterCondition[],
	fields: { name: string }[],
	...base: (Filter | undefined)[]
): Filter | undefined {
	const mine = conditions.filter((c) => fields.some((f) => f.name === c.field)) as Filter[];
	return andFilters(...base, ...mine);
}

// -------------------------------------------------------------------------------------------------
// Rich Widget Display Payloads (sent in `_meta['sharable/page' | 'sharable/list' | 'sharable/display']`)
// -------------------------------------------------------------------------------------------------

export interface WidgetRecordDetailField {
	name: string;
	label: string;
	cell: WidgetCell;
}

export interface WidgetRecordDetailSection {
	label?: string;
	collapsible?: boolean;
	fields: (WidgetRecordDetailField & { span: number })[];
}

export interface WidgetRecordLifecycleStep {
	value: string;
	label: string;
	color?: string;
	state: 'done' | 'current' | 'upcoming' | 'terminal';
	canTransition?: boolean;
	requiresApproval?: boolean;
	transitionLabel?: string;
}

export interface WidgetRecordLifecycle {
	field: string;
	current: string;
	canUpdate: boolean;
	steps: WidgetRecordLifecycleStep[];
}

export interface WidgetRecordDisplay {
	title: string;
	recordType: string;
	recordTypeLabel: string;
	id?: string;
	/** Preserved for backward compatibility with existing tests & simple fallback clients. */
	fields: { label: string; value: unknown }[];
	headerBadges?: WidgetCell[];
	lifecycle?: WidgetRecordLifecycle;
	sections?: WidgetRecordDetailSection[];
	link?: string;
	theme?: WidgetThemePayload;
}

export interface WidgetListRow {
	id: string;
	title: string;
	highlightColor?: string;
	cells: Record<string, WidgetCell>;
	raw: Record<string, string | number | boolean | null>;
	/** Tab indices (1-based) matching this row; tab 0 is always "All". */
	tabs?: number[];
	/** Full formatted fields for instant inline record detail inspection. */
	detail: WidgetRecordDetailField[];
}

export interface WidgetListColumn {
	field: string;
	label: string;
	type: string;
	numeric?: boolean;
}

export interface WidgetListQuickFilter {
	field: string;
	label: string;
	options: { value: string; label: string; color?: string }[];
}

export interface WidgetListBoard {
	groupField: string;
	groupLabel: string;
	columns: { value: string; label: string; color?: string; wipLimit?: number }[];
	aggregate?: {
		field: string;
		label: string;
		fn: TotalFn;
		format: 'number' | 'currency' | 'percent';
		currency?: string;
	};
}

export interface WidgetListCalendar {
	startField: string;
	endField?: string;
}

export interface WidgetListTimeline {
	startField: string;
	endField: string;
	groupField?: string;
}

export interface WidgetListTree {
	parentField: string;
}

export interface WidgetListPayload {
	title: string;
	viewName?: string;
	recordType: string;
	recordTypeLabel: string;
	modes: string[];
	defaultMode: string;
	columns: WidgetListColumn[];
	items: WidgetListRow[];
	total: number;
	tabs?: { label: string; count: number }[];
	quickFilters?: WidgetListQuickFilter[];
	board?: WidgetListBoard;
	calendar?: WidgetListCalendar;
	timeline?: WidgetListTimeline;
	tree?: WidgetListTree;
	totals?: Record<string, { fn: TotalFn; formatted: string }>;
	emptyState?: { title: string; description?: string };
	selectParam?: string;
	selectedValue?: string | null;
	link?: string;
	theme?: WidgetThemePayload;
}

export interface WidgetMetricBlock {
	kind: 'metric';
	title?: string;
	value: number | null;
	formatted: string;
	fullFormatted: string;
	target?: number;
	targetFormatted?: string;
	goalPct?: number;
	changePct?: number;
	previousFormatted?: string;
}

export interface WidgetChartBlock {
	kind: 'chart';
	title?: string;
	chart: ChartKind;
	xLabel: string;
	series: { key: string; label: string; format: 'number' | 'currency' | 'percent'; currency?: string }[];
	rows: { x: string; rawX: string; values: number[]; formatted: string[] }[];
	countsOnly: boolean;
	referenceLine?: { value: number; formatted: string; label?: string };
	selectParam?: string;
	selectedValue?: string | null;
}

export interface WidgetTableBlock {
	kind: 'table';
	title?: string;
	columns: { key: string; label: string; numeric?: boolean }[];
	rows: { cells: WidgetCell[]; sortValues: (string | number | null)[] }[];
}

export interface WidgetPivotBlock {
	kind: 'pivot';
	title?: string;
	rowHeader: string;
	rowKeys: string[];
	colKeys: string[];
	cells: Record<string, { value: number; formatted: string }>;
	rowTotals: Record<string, string>;
	colTotals: Record<string, string>;
	grandTotal: string;
}

export interface WidgetPageAction {
	label: string;
	variant: 'primary' | 'secondary' | 'soft';
	target: PageActionItem['target'];
	href?: string;
}

export interface WidgetFormField {
	name: string;
	label: string;
	type: string;
	required: boolean;
	options?: { value: string; label: string }[];
}

export type WidgetPageBlock =
	| WidgetMetricBlock
	| WidgetChartBlock
	| WidgetTableBlock
	| WidgetPivotBlock
	| { kind: 'view'; title?: string; list: WidgetListPayload }
	| { kind: 'markdown'; content: string }
	| { kind: 'callout'; title?: string; tone: string; content: string; action?: WidgetPageAction }
	| { kind: 'actions'; title?: string; items: WidgetPageAction[] }
	| { kind: 'tabs'; title?: string; tabs: { id: string; label: string; cells: WidgetPageCell[] }[] }
	| {
			kind: 'accordion';
			title?: string;
			items: { id: string; label: string; defaultOpen?: boolean; cells: WidgetPageCell[] }[];
	  }
	| {
			kind: 'detail';
			title?: string;
			recordType: string;
			recordTypeLabel: string;
			param: string;
			emptyTitle?: string;
			record?: WidgetRecordDisplay;
	  }
	| { kind: 'embed'; title?: string; url: string; provider: string; height?: number }
	| { kind: 'image'; alt: string; href?: string }
	| {
			kind: 'form';
			title?: string;
			formView: string;
			recordType: string;
			recordTypeLabel: string;
			fields: WidgetFormField[];
			submitLabel: string;
			canSubmitInline: boolean;
			href?: string;
	  }
	| {
			kind: 'component';
			title?: string;
			component: string;
			label: string;
			description?: string;
			mcpTool?: string;
			href?: string;
	  }
	| { kind: 'unavailable'; title?: string; reason: string };

export interface WidgetPageCell {
	span: number;
	block: WidgetPageBlock;
}

export interface WidgetPageParameter {
	name: string;
	label: string;
	type: string;
	value?: string;
	options?: { value: string; label: string; color?: string }[];
}

export interface WidgetPagePayload {
	app: { name: string; slug: string; badge: { letter: string; bg: string; fg: string } };
	page: { name: string; label: string; kind: string };
	pages: { name: string; label: string }[];
	mode: 'live' | 'preview';
	tool: { name: 'show_page' | 'show_preview'; baseArgs: Record<string, unknown> };
	theme: WidgetThemePayload;
	parameters: WidgetPageParameter[];
	activeFilters: Record<string, string>;
	rows: { cells: WidgetPageCell[] }[];
	message?: string;
	links: { primary?: string; primaryLabel?: string; app?: string; preview?: string };
}

// -------------------------------------------------------------------------------------------------
// Formatting & builder helpers
// -------------------------------------------------------------------------------------------------

function memberLookup(runtime: AppRuntime): (id: string) => string | undefined {
	const map = new Map(runtime.members.map((m) => [m.id, m.displayName]));
	return (id) => map.get(id);
}

function recordTitleOf(rt: ResolvedRecordType, rec: RecordOutput): string {
	const titleField = rt.fields.find((f) => f.role === 'name' || f.role === 'title') ?? rt.fields[0];
	const t = titleField ? rec[titleField.name] : undefined;
	if (t === null || t === undefined || t === '') return rt.label;
	if (typeof t === 'object') return String((t as { display?: unknown }).display ?? rt.label);
	return String(t);
}

function rawSortable(field: ResolvedField, value: unknown): string | number | boolean | null {
	if (value === null || value === undefined || value === '') return null;
	if (typeof value === 'number' || typeof value === 'boolean') return value;
	if (Array.isArray(value)) {
		return value
			.map((v) =>
				v && typeof v === 'object'
					? String((v as { display?: unknown; id?: unknown }).display ?? (v as { id?: unknown }).id ?? '')
					: String(v),
			)
			.join(', ');
	}
	if (typeof value === 'object') {
		return String((value as { display?: unknown; id?: unknown }).display ?? (value as { id?: unknown }).id ?? '');
	}
	if (field.type === 'select') return String(value);
	return String(value);
}

function queryCellText(res: QueryResult, runtime: AppRuntime, colName: string, value: unknown): string {
	if (value === null || value === undefined || value === '') return '(none)';
	const label = res.labels[colName]?.[String(value)];
	if (label) return label;
	const col = res.columns.find((c) => c.name === colName);
	if (col?.bucket && typeof value === 'string') {
		const d = new Date(`${value}T00:00:00Z`);
		if (!Number.isNaN(d.getTime())) {
			if (col.bucket === 'year') return String(d.getUTCFullYear());
			if (col.bucket === 'month' || col.bucket === 'quarter') {
				return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
			}
			return d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
		}
	}
	const f =
		col && col.fn !== 'count' && col.fn !== 'countDistinct' && !col.bucket
			? resolveQueryField(runtime, res.recordType, col.field)
			: undefined;
	if (f && col?.kind === 'group' && f.type === 'reference') return String(value);
	if (f && typeof value === 'number') return formatMetricValue(value, f);
	if (f) return formatWidgetCell(f, value, { timeZone: runtime.timeZone, memberName: memberLookup(runtime) }).text;
	return typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(value);
}

function queryCellWidget(res: QueryResult, runtime: AppRuntime, colName: string, value: unknown): WidgetCell {
	const col = res.columns.find((c) => c.name === colName);
	const numeric = col?.kind === 'measure';
	if (value === null || value === undefined || value === '')
		return { text: '—', empty: true, ...(numeric ? { numeric: true } : {}) };
	const label = res.labels[colName]?.[String(value)];
	if (label) return { text: label };
	if (col?.bucket && typeof value === 'string') {
		return { text: queryCellText(res, runtime, colName, value) };
	}
	const f =
		col && col.fn !== 'count' && col.fn !== 'countDistinct' && !col.bucket
			? resolveQueryField(runtime, res.recordType, col.field)
			: undefined;
	if (f && col?.kind === 'group' && f.type === 'reference') return { text: String(value) };
	if (f && typeof value === 'number') return { text: formatMetricValue(value, f), numeric: true };
	if (f) return formatWidgetCell(f, value, { timeZone: runtime.timeZone, memberName: memberLookup(runtime) });
	return {
		text: typeof value === 'number' ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(value),
		...(numeric ? { numeric: true } : {}),
	};
}

function measureFormatOf(
	res: QueryResult,
	runtime: AppRuntime,
	measureName: string,
): { format: 'number' | 'currency' | 'percent'; currency?: string; field?: ResolvedField } {
	const col = res.columns.find((c) => c.name === measureName);
	if (!col || col.fn === 'count' || col.fn === 'countDistinct') return { format: 'number' };
	const f = resolveQueryField(runtime, res.recordType, col.field);
	if (f?.type === 'currency' || col.type === 'currency') {
		return { format: 'currency', currency: f?.constraints.currencyCode ?? 'USD', field: f };
	}
	if (f?.type === 'percent' || col.type === 'percent') {
		return { format: 'percent', field: f };
	}
	return { format: 'number', field: f };
}

function sumMeasure(res: QueryResult, measureName: string): number | null {
	const values = res.rows.map((r) => r[measureName]).filter((v): v is number => typeof v === 'number');
	return values.length ? values.reduce((a, b) => a + b, 0) : null;
}

function isMonotonic(nums: number[]): boolean {
	if (nums.length < 3) return false;
	let asc = true;
	let desc = true;
	let hasDiff = false;
	for (let i = 1; i < nums.length; i++) {
		if (nums[i] !== nums[i - 1]) hasDiff = true;
		if (nums[i] < nums[i - 1]) asc = false;
		if (nums[i] > nums[i - 1]) desc = false;
	}
	return hasDiff && (asc || desc);
}

function providerNameOf(url: string): string {
	try {
		const host = new URL(url).hostname.replace(/^www\./, '');
		if (host.includes('youtube') || host === 'youtu.be') return 'YouTube';
		if (host.includes('vimeo')) return 'Vimeo';
		if (host.includes('loom')) return 'Loom';
		if (host.includes('figma')) return 'Figma';
		if (host.includes('docs.google')) return 'Google Docs';
		if (host.includes('maps.google') || host === 'google.com') return 'Google Maps';
		if (host.includes('calendly')) return 'Calendly';
		if (host.includes('airtable')) return 'Airtable';
		if (host.includes('miro')) return 'Miro';
		if (host.includes('typeform')) return 'Typeform';
		return host;
	} catch {
		return 'Embed';
	}
}

function computeTotal(rows: RecordOutput[], field: ResolvedField, fn: TotalFn): string | undefined {
	const nums = rows.map((r) => r[field.name]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	if (!nums.length) return undefined;
	let val: number;
	if (fn === 'sum') val = nums.reduce((a, b) => a + b, 0);
	else if (fn === 'avg') val = nums.reduce((a, b) => a + b, 0) / nums.length;
	else if (fn === 'min') val = Math.min(...nums);
	else val = Math.max(...nums);
	return formatMetricValue(val, field);
}

function resolveActionHref(target: PageActionItem['target'], baseUrl?: string): string | undefined {
	if (target.kind === 'url') return target.url;
	if (!baseUrl) return undefined;
	const clean = baseUrl.replace(/\/$/, '');
	if (target.kind === 'view') return `${clean}/v/${encodeURIComponent(target.view)}`;
	if (target.kind === 'page') return `${clean}/p/${encodeURIComponent(target.page)}`;
	if (target.kind === 'create') return `${clean}/r/${encodeURIComponent(target.recordType)}/new`;
	return clean;
}

// -------------------------------------------------------------------------------------------------
// Public display builders
// -------------------------------------------------------------------------------------------------

/** Rich display payload for a single record (`record-detail` widget & master-detail `detail` blocks). */
export function buildRecordDisplay(
	rt: ResolvedRecordType,
	rec: RecordOutput,
	runtime: AppRuntime,
	opts: { link?: string; includeTheme?: boolean } = {},
): WidgetRecordDisplay {
	const memberName = memberLookup(runtime);
	const fmt = (f: ResolvedField) => formatWidgetCell(f, rec[f.name], { timeZone: runtime.timeZone, memberName });
	const detailView = Object.values(runtime.views).find((v) => v.view.kind === 'detail' && v.recordType.name === rt.name)
		?.view as DetailViewDef | undefined;

	const title = recordTitleOf(rt, rec);
	const titleField = rt.fields.find((f) => f.role === 'name' || f.role === 'title') ?? rt.fields[0];

	// Header badges: from detail view header, or the record type's status field by default.
	const badgeNames = detailView?.header?.badges?.length
		? detailView.header.badges
		: rt.fields.filter((f) => f.role === 'status').map((f) => f.name);
	const headerBadges = badgeNames
		.map((name) => rt.fields.find((f) => f.name === name))
		.filter((f): f is ResolvedField => Boolean(f))
		.map((f) => fmt(f))
		.filter((c) => !c.empty);

	// Sections: respect DetailViewDef field sections when defined, else a clean 2-column grid of all fields.
	const sections: WidgetRecordDetailSection[] = [];
	const fieldSections: Extract<Section, { kind: 'fields' }>[] =
		detailView?.sections.filter((s): s is Extract<Section, { kind: 'fields' }> => s.kind === 'fields') ?? [];

	if (fieldSections.length) {
		for (const sec of fieldSections) {
			const secFields: (WidgetRecordDetailField & { span: number })[] = [];
			for (const row of sec.layout.rows) {
				for (const cell of row.cells) {
					if (!cell.field) continue;
					const f = rt.fields.find((x) => x.name === cell.field);
					if (!f) continue;
					secFields.push({ name: f.name, label: f.label, cell: fmt(f), span: cell.span });
				}
			}
			if (secFields.length) {
				sections.push({
					...(sec.label ? { label: sec.label } : {}),
					...(sec.collapsible ? { collapsible: true } : {}),
					fields: secFields,
				});
			}
		}
	}
	if (!sections.length) {
		const rest = rt.fields.filter((f) => f.name !== titleField?.name);
		const list = rest.length ? rest : rt.fields;
		sections.push({
			fields: list.map((f) => ({
				name: f.name,
				label: f.label,
				cell: fmt(f),
				span: f.type === 'longText' || f.type === 'richText' || f.type === 'json' ? 12 : 6,
			})),
		});
	}

	// Lifecycle stage path (Phase 10c) when the record type defines a state machine.
	let lifecycle: WidgetRecordLifecycle | undefined;
	if (rt.lifecycle) {
		const lc = rt.lifecycle;
		const sf = rt.fields.find((f) => f.name === lc.field);
		const current = typeof rec[lc.field] === 'string' ? (rec[lc.field] as string) : '';
		if (sf?.options?.length) {
			const termSet = new Set(lc.terminal ?? []);
			const allowed = allowedTransitionsFrom(lc, current);
			const allowedByTo = new Map(allowed.map((t) => [t.to, t]));
			const curIdx = sf.options.findIndex((o) => String(o.value) === current);
			const canUpdate = Boolean(rt.ai.expose && rt.operations.update && !sf.readOnly);
			lifecycle = {
				field: lc.field,
				current,
				canUpdate,
				steps: sf.options.map((o, idx) => {
					const val = String(o.value);
					const tr = allowedByTo.get(val);
					const isCur = val === current;
					const isTerm = termSet.has(val);
					const state: WidgetRecordLifecycleStep['state'] = isCur
						? 'current'
						: isTerm && !isCur
							? 'terminal'
							: curIdx >= 0 && idx < curIdx
								? 'done'
								: 'upcoming';
					const roleOk = !tr?.roles?.length || tr.roles.some((role) => runtime.roles.includes(role));
					const canTr = Boolean(tr && !tr.approval && roleOk && canUpdate);
					return {
						value: val,
						label: o.label,
						color: optionColorFor(sf, o.label, o.color),
						state,
						...(canTr ? { canTransition: true } : {}),
						...(tr?.approval ? { requiresApproval: true } : {}),
						...(tr?.label ? { transitionLabel: tr.label } : {}),
					};
				}),
			};
		}
	}

	return {
		title,
		recordType: rt.name,
		recordTypeLabel: rt.label,
		...(typeof rec.id === 'string' ? { id: rec.id } : {}),
		fields: rt.fields.map((f) => ({ label: f.label, value: rec[f.name] ?? null })),
		...(headerBadges.length ? { headerBadges } : {}),
		...(lifecycle ? { lifecycle } : {}),
		sections,
		...(opts.link ? { link: opts.link } : {}),
		...(opts.includeTheme ? { theme: widgetTheme(runtime) } : {}),
	};
}

/** Rich display payload for a list (`record-list` widget AND embedded `view` blocks on dashboards). */
export function buildListDisplay(
	rt: ResolvedRecordType,
	items: RecordOutput[],
	total: number,
	runtime: AppRuntime,
	opts: {
		resolved?: ResolvedView;
		title?: string;
		selectParam?: string;
		selectedValue?: string | null;
		link?: string;
		includeTheme?: boolean;
	} = {},
): WidgetListPayload {
	const view = opts.resolved?.view.kind === 'list' ? (opts.resolved.view as ListViewDef) : undefined;
	const memberName = memberLookup(runtime);
	const fmt = (f: ResolvedField, v: unknown) => formatWidgetCell(f, v, { timeZone: runtime.timeZone, memberName });

	const colFields = opts.resolved?.columns?.length
		? opts.resolved.columns
		: rt.fields.filter((f) => !f.readOnly || f.role).slice(0, 6);
	const columns: WidgetListColumn[] = colFields.map((f) => ({
		field: f.name,
		label: f.label,
		type: f.type,
		...(NUMERIC_FIELD_TYPES.has(f.type) ? { numeric: true } : {}),
	}));

	const today = new Intl.DateTimeFormat('en-CA', { timeZone: runtime.timeZone || 'UTC' }).format(new Date());
	const matchCtx = { currentUser: runtime.currentMember, today };
	const highlights = view?.highlights ?? [];
	const viewTabs = view?.tabs ?? [];

	// All 6 web list modes are supported natively in MCP widgets.
	const supportedModes = new Set(['table', 'cards', 'board', 'calendar', 'timeline', 'tree', 'feed']);
	const rawModes = (view?.modes ?? ['table']).filter((m) => supportedModes.has(m));
	const modes = rawModes.length ? rawModes : ['table'];
	const defaultMode = view && supportedModes.has(view.defaultMode) ? view.defaultMode : modes[0];

	// Quick filters from `view.userFilters` (select & boolean fields)
	const quickFilters: WidgetListQuickFilter[] = [];
	for (const fn of view?.userFilters ?? []) {
		const f = rt.fields.find((x) => x.name === fn);
		if (!f) continue;
		if (f.type === 'select' && f.options?.length) {
			quickFilters.push({
				field: f.name,
				label: f.label,
				options: f.options.map((o) => ({
					value: String(o.value),
					label: o.label,
					color: optionColorFor(f, o.label, o.color),
				})),
			});
		} else if (f.type === 'boolean') {
			quickFilters.push({
				field: f.name,
				label: f.label,
				options: [
					{ value: 'true', label: 'Yes', color: 'green' },
					{ value: 'false', label: 'No', color: 'slate' },
				],
			});
		}
	}

	// Board (Kanban) config if the view supports board mode
	let board: WidgetListBoard | undefined;
	if (modes.includes('board')) {
		const groupName =
			view?.board?.groupField ??
			rt.fields.find((f) => f.role === 'status')?.name ??
			rt.fields.find((f) => f.type === 'select')?.name;
		const gf = groupName ? rt.fields.find((f) => f.name === groupName) : undefined;
		if (gf?.options?.length) {
			const agg = view?.board?.aggregate;
			const aggField = agg ? rt.fields.find((f) => f.name === agg.field) : undefined;
			board = {
				groupField: gf.name,
				groupLabel: gf.label,
				columns: gf.options.map((o) => ({
					value: String(o.value),
					label: o.label,
					color: optionColorFor(gf, o.label, o.color),
					...(view?.board?.wipLimits?.[String(o.value)] ? { wipLimit: view.board.wipLimits[String(o.value)] } : {}),
				})),
				...(agg && aggField
					? {
							aggregate: {
								field: aggField.name,
								label: aggField.label,
								fn: agg.fn,
								format:
									aggField.type === 'currency'
										? ('currency' as const)
										: aggField.type === 'percent'
											? ('percent' as const)
											: ('number' as const),
								...(aggField.type === 'currency' ? { currency: aggField.constraints.currencyCode ?? 'USD' } : {}),
							},
						}
					: {}),
			};
		}
	}

	// Calendar, Timeline and Tree configs when the view supports those modes
	let calendar: WidgetListCalendar | undefined;
	if (modes.includes('calendar')) {
		const start = view?.calendar?.startField ?? rt.fields.find((f) => f.type === 'date' || f.type === 'datetime')?.name;
		if (start)
			calendar = { startField: start, ...(view?.calendar?.endField ? { endField: view.calendar.endField } : {}) };
	}
	let timeline: WidgetListTimeline | undefined;
	if (modes.includes('timeline') && view?.timeline?.startField && view.timeline.endField) {
		timeline = {
			startField: view.timeline.startField,
			endField: view.timeline.endField,
			...(view.timeline.groupField ? { groupField: view.timeline.groupField } : {}),
		};
	}
	let tree: WidgetListTree | undefined;
	if (modes.includes('tree') && view?.tree?.parentField) {
		tree = { parentField: view.tree.parentField };
	}

	// Ensure mode-specific & quick-filter fields are present in `raw` even if not listed in visible columns
	const extraFields = new Set<string>([
		...(board ? [board.groupField, ...(board.aggregate ? [board.aggregate.field] : [])] : []),
		...(calendar ? [calendar.startField, ...(calendar.endField ? [calendar.endField] : [])] : []),
		...(timeline
			? [timeline.startField, timeline.endField, ...(timeline.groupField ? [timeline.groupField] : [])]
			: []),
		...quickFilters.map((qf) => qf.field),
	]);

	const tabCounts = viewTabs.map(() => 0);
	const detailFields = rt.fields.slice(0, 18);
	const rows: WidgetListRow[] = items.map((rec) => {
		const cells: Record<string, WidgetCell> = {};
		const raw: Record<string, string | number | boolean | null> = {};
		for (const f of colFields) {
			cells[f.name] = fmt(f, rec[f.name]);
			raw[f.name] = rawSortable(f, rec[f.name]);
		}
		for (const ef of extraFields) {
			if (ef in raw) continue;
			const f = rt.fields.find((x) => x.name === ef);
			if (f) raw[ef] = rawSortable(f, rec[ef]);
		}
		if (tree) {
			const pv = rec[tree.parentField];
			raw.__parentId =
				typeof pv === 'string'
					? pv
					: pv && typeof pv === 'object' && 'id' in pv && typeof (pv as { id?: unknown }).id === 'string'
						? (pv as { id: string }).id
						: null;
		}
		const highlightColor = highlights.find((h) =>
			matchesFilter(rec as Record<string, unknown>, h.when, matchCtx),
		)?.color;
		const matchedTabs: number[] = [];
		for (let ti = 0; ti < viewTabs.length; ti++) {
			const tf = viewTabs[ti]?.filter;
			if (!tf || matchesFilter(rec as Record<string, unknown>, tf, matchCtx)) {
				matchedTabs.push(ti + 1);
				tabCounts[ti]++;
			}
		}
		return {
			id: String(rec.id ?? ''),
			title: recordTitleOf(rt, rec),
			...(highlightColor ? { highlightColor } : {}),
			cells,
			raw,
			...(viewTabs.length ? { tabs: matchedTabs } : {}),
			detail: detailFields.map((f) => ({ name: f.name, label: f.label, cell: fmt(f, rec[f.name]) })),
		};
	});

	// Totals footer
	const totals: Record<string, { fn: TotalFn; formatted: string }> = {};
	for (const t of view?.totals ?? []) {
		const f = rt.fields.find((x) => x.name === t.field);
		if (!f) continue;
		const formatted = computeTotal(items, f, t.fn);
		if (formatted) totals[f.name] = { fn: t.fn, formatted };
	}

	return {
		title: opts.title ?? view?.label ?? rt.pluralLabel,
		...(view ? { viewName: view.name } : {}),
		recordType: rt.name,
		recordTypeLabel: rt.label,
		modes,
		defaultMode,
		columns,
		items: rows,
		total,
		...(viewTabs.length
			? {
					tabs: [
						{ label: 'All', count: rows.length },
						...viewTabs.map((t, i) => ({ label: t.label, count: tabCounts[i] })),
					],
				}
			: {}),
		...(quickFilters.length ? { quickFilters } : {}),
		...(board ? { board } : {}),
		...(calendar ? { calendar } : {}),
		...(timeline ? { timeline } : {}),
		...(tree ? { tree } : {}),
		...(Object.keys(totals).length ? { totals } : {}),
		...(view?.emptyState
			? { emptyState: { title: view.emptyState.title, description: view.emptyState.description } }
			: {}),
		...(opts.selectParam ? { selectParam: opts.selectParam } : {}),
		...(opts.selectedValue !== undefined ? { selectedValue: opts.selectedValue } : {}),
		...(opts.link ? { link: opts.link } : {}),
		...(opts.includeTheme ? { theme: widgetTheme(runtime) } : {}),
	};
}

export interface PageDisplayLoaders {
	runQuery: (query: string, pageFilter?: PageFilterCondition[]) => Promise<QueryResult>;
	listView: (
		rt: ResolvedRecordType,
		opts: { filter?: Filter; sort?: SortSpec[]; limit: number },
	) => Promise<{ items: RecordOutput[]; total: number }>;
	getRecord?: (recordType: string, id: string) => Promise<RecordOutput | undefined>;
}

export interface BuildPageDisplayOptions {
	mode: 'live' | 'preview';
	tool: { name: 'show_page' | 'show_preview'; baseArgs: Record<string, unknown> };
	filters?: Record<string, string>;
	links: { primary?: string; primaryLabel?: string; app?: string; preview?: string };
	allowInlineForms?: boolean;
}

/** Build the complete, theme-accurate, layout-preserving `_meta['sharable/page']` payload for the `page` widget. */
export async function buildPageDisplay(
	page: PageDef,
	runtime: AppRuntime,
	loaders: PageDisplayLoaders,
	opts: BuildPageDisplayOptions,
): Promise<WidgetPagePayload> {
	const theme = widgetTheme(runtime);
	const activeFilters: Record<string, string> = {};
	for (const [k, v] of Object.entries(opts.filters ?? {})) {
		if (typeof v === 'string' && v.trim()) activeFilters[k] = v.trim();
	}
	const allConditions = parsePageFilters(page, activeFilters);

	// Dedupe queries by `(query, filterKey)` so multiple blocks sharing a query run it once.
	const queryCache = new Map<string, Promise<QueryResult>>();
	const getQuery = (query: string, filter?: PageFilterCondition[]) => {
		const effective = filter?.length ? filter : undefined;
		const key = `${query}::${effective ? JSON.stringify(effective) : ''}`;
		let p = queryCache.get(key);
		if (!p) {
			p = loaders.runQuery(query, effective);
			queryCache.set(key, p);
		}
		return p;
	};

	const baseLink = opts.links.app ?? opts.links.preview;

	const buildLeaf = async (b: LeafBlock): Promise<WidgetPageBlock> => {
		const title = 'title' in b ? b.title : undefined;
		try {
			if (b.kind === 'metric') {
				const res = await getQuery(b.query, allConditions);
				const value = sumMeasure(res, b.measure);
				const mf = measureFormatOf(res, runtime, b.measure);
				const fmtChoice = b.format ?? mf.format;
				const formatted = value === null ? '—' : formatMetricValue(value, mf.field, fmtChoice, { compact: true });
				const fullFormatted = value === null ? '—' : formatMetricValue(value, mf.field, fmtChoice, { compact: false });

				let changePct: number | undefined;
				let previousFormatted: string | undefined;
				if (b.compare) {
					try {
						const prevRes = await getQuery(b.compare.query, allConditions);
						const prevVal = sumMeasure(prevRes, b.compare.measure);
						if (value !== null && prevVal !== null && prevVal !== 0) {
							changePct = ((value - prevVal) / Math.abs(prevVal)) * 100;
							previousFormatted = formatMetricValue(prevVal, mf.field, fmtChoice, { compact: true });
						}
					} catch {
						// Comparison query unavailable: show the primary metric without delta.
					}
				}
				const goalPct =
					value !== null && b.target && b.target > 0 ? Math.max(0, Math.round((value / b.target) * 100)) : undefined;
				return {
					kind: 'metric',
					...(title ? { title } : {}),
					value,
					formatted,
					fullFormatted,
					...(b.target !== undefined
						? { target: b.target, targetFormatted: formatMetricValue(b.target, mf.field, fmtChoice, { compact: true }) }
						: {}),
					...(goalPct !== undefined ? { goalPct } : {}),
					...(changePct !== undefined && Number.isFinite(changePct) ? { changePct, previousFormatted } : {}),
				};
			}

			if (b.kind === 'chart') {
				const sp = b.selectParam;
				const spField = sp ? (page.parameters?.find((p) => p.name === sp)?.field ?? sp) : undefined;
				const effective = sp ? allConditions.filter((c) => c.field !== sp && c.field !== spField) : allConditions;
				const res = await getQuery(b.query, effective);
				const xCol = res.columns.find((c) => c.name === b.x) ?? res.columns[0];
				const xKey = xCol?.name ?? b.x;
				const xLabel = xCol?.label ?? b.x;
				const seriesKeys = b.series.length
					? b.series
					: res.columns.filter((c) => c.kind === 'measure').map((c) => c.name);

				const series = seriesKeys.map((key) => {
					const col = res.columns.find((c) => c.name === key);
					const mf = measureFormatOf(res, runtime, key);
					return {
						key,
						label: col?.label ?? key,
						format: mf.format,
						...(mf.currency ? { currency: mf.currency } : {}),
					};
				});
				const countsOnly = seriesKeys.every((key) => {
					const fn = res.columns.find((c) => c.name === key)?.fn;
					return fn === 'count' || fn === 'countDistinct';
				});

				// Respect select-field option order (e.g. Lead → Qualified → Proposal → Won → Lost) when rows are not
				// already explicitly sorted by the primary measure.
				const xField = resolveQueryField(runtime, res.recordType, xCol?.field);
				let orderedRows = res.rows;
				if (xField?.type === 'select' && xField.options?.length && res.rows.length > 1) {
					const primaryVals = res.rows.map((r) => Number(r[seriesKeys[0]] ?? 0));
					if (!isMonotonic(primaryVals)) {
						const order = new Map<string, number>();
						xField.options.forEach((o, i) => {
							order.set(String(o.value), i);
							order.set(o.label, i);
						});
						orderedRows = [...res.rows].sort((a, c) => {
							const ia = order.get(String(a[xKey] ?? '')) ?? 9999;
							const ic = order.get(String(c[xKey] ?? '')) ?? 9999;
							return ia - ic;
						});
					}
				}

				const rows = orderedRows.map((row) => {
					const rawX = row[xKey] === null || row[xKey] === undefined ? '' : String(row[xKey]);
					const x = queryCellText(res, runtime, xKey, row[xKey]);
					const values = seriesKeys.map((key) => Number(row[key] ?? 0));
					const formatted = seriesKeys.map((key, idx) => {
						const mf = measureFormatOf(res, runtime, key);
						return formatMetricValue(values[idx], mf.field, mf.format);
					});
					return { x, rawX, values, formatted };
				});

				const firstMf = seriesKeys[0] ? measureFormatOf(res, runtime, seriesKeys[0]) : undefined;
				return {
					kind: 'chart',
					...(title ? { title } : {}),
					chart: b.chart,
					xLabel,
					series,
					rows,
					countsOnly,
					...(b.referenceLine
						? {
								referenceLine: {
									value: b.referenceLine.value,
									formatted: formatMetricValue(b.referenceLine.value, firstMf?.field, firstMf?.format),
									...(b.referenceLine.label ? { label: b.referenceLine.label } : {}),
								},
							}
						: {}),
					...(sp ? { selectParam: sp, selectedValue: activeFilters[sp] ?? null } : {}),
				};
			}

			if (b.kind === 'table') {
				const res = await getQuery(b.query, allConditions);
				const columns = res.columns.map((c) => ({
					key: c.name,
					label: c.label,
					...(c.kind === 'measure' ? { numeric: true } : {}),
				}));
				const rows = res.rows.slice(0, 100).map((row) => ({
					cells: res.columns.map((c) => queryCellWidget(res, runtime, c.name, row[c.name])),
					sortValues: res.columns.map((c) => {
						const v = row[c.name];
						if (typeof v === 'number') return v;
						if (v === null || v === undefined) return null;
						return queryCellText(res, runtime, c.name, v);
					}),
				}));
				return { kind: 'table', ...(title ? { title } : {}), columns, rows };
			}

			if (b.kind === 'pivot') {
				const res = await getQuery(b.query, allConditions);
				const rowKeys: string[] = [];
				const colKeys: string[] = [];
				const rowSet = new Set<string>();
				const colSet = new Set<string>();
				const cellNums = new Map<string, number>();
				const rowNums = new Map<string, number>();
				const colNums = new Map<string, number>();
				let grand = 0;
				const mf = measureFormatOf(res, runtime, b.measure);
				const fmtVal = (n: number) => formatMetricValue(n, mf.field, mf.format);

				for (const r of res.rows) {
					const rk = queryCellText(res, runtime, b.rows, r[b.rows]) || '—';
					const ck = queryCellText(res, runtime, b.columns, r[b.columns]) || '—';
					const val = Number(r[b.measure] ?? 0);
					if (!Number.isFinite(val)) continue;
					if (!rowSet.has(rk)) {
						rowSet.add(rk);
						rowKeys.push(rk);
					}
					if (!colSet.has(ck)) {
						colSet.add(ck);
						colKeys.push(ck);
					}
					const key = `${rk}\0${ck}`;
					cellNums.set(key, (cellNums.get(key) ?? 0) + val);
					rowNums.set(rk, (rowNums.get(rk) ?? 0) + val);
					colNums.set(ck, (colNums.get(ck) ?? 0) + val);
					grand += val;
				}

				const cells: Record<string, { value: number; formatted: string }> = {};
				for (const [k, v] of cellNums) cells[k] = { value: v, formatted: fmtVal(v) };
				const rowTotals: Record<string, string> = {};
				for (const [k, v] of rowNums) rowTotals[k] = fmtVal(v);
				const colTotals: Record<string, string> = {};
				for (const [k, v] of colNums) colTotals[k] = fmtVal(v);
				const rowHeader = res.columns.find((c) => c.name === b.rows)?.label ?? b.rows;
				return {
					kind: 'pivot',
					...(title ? { title } : {}),
					rowHeader,
					rowKeys,
					colKeys,
					cells,
					rowTotals,
					colTotals,
					grandTotal: fmtVal(grand),
				};
			}

			if (b.kind === 'view') {
				const resolved = runtime.views[b.view];
				if (resolved?.view.kind !== 'list') {
					return { kind: 'unavailable', title, reason: "This list isn't available to you." };
				}
				const sp = b.selectParam;
				const spField = sp ? (page.parameters?.find((p) => p.name === sp)?.field ?? sp) : undefined;
				const effective = sp ? allConditions.filter((c) => c.field !== sp && c.field !== spField) : allConditions;
				const combinedFilter = filterForRecordType(
					effective,
					resolved.recordType.fields,
					resolved.view.filter,
					b.filter,
				);
				const listed = await loaders.listView(resolved.recordType, {
					filter: combinedFilter,
					sort: resolved.view.sort,
					limit: Math.min(resolved.view.pageSize ?? 30, 30),
				});
				const list = buildListDisplay(resolved.recordType, listed.items, listed.total, runtime, {
					resolved,
					title: title ?? resolved.view.label,
					selectParam: sp,
					selectedValue: sp ? (activeFilters[sp] ?? null) : undefined,
					link: baseLink ? `${baseLink.replace(/\/$/, '')}/v/${encodeURIComponent(b.view)}` : undefined,
				});
				return { kind: 'view', ...(title ? { title } : {}), list };
			}

			if (b.kind === 'markdown') {
				return { kind: 'markdown', content: b.content };
			}

			if (b.kind === 'callout') {
				return {
					kind: 'callout',
					...(title ? { title } : {}),
					tone: b.tone ?? 'info',
					content: b.content,
					...(b.action
						? {
								action: {
									label: b.action.label,
									variant: b.action.variant ?? 'secondary',
									target: b.action.target,
									href: resolveActionHref(b.action.target, baseLink),
								},
							}
						: {}),
				};
			}

			if (b.kind === 'actions') {
				return {
					kind: 'actions',
					...(title ? { title } : {}),
					items: b.items.map((item) => ({
						label: item.label,
						variant: item.variant ?? 'secondary',
						target: item.target,
						href: resolveActionHref(item.target, baseLink),
					})),
				};
			}

			if (b.kind === 'detail') {
				const rt = runtime.recordTypes[b.recordType];
				if (!rt) return { kind: 'unavailable', title, reason: "This record type isn't available to you." };
				const selectedId = activeFilters[b.param];
				let record: WidgetRecordDisplay | undefined;
				if (selectedId && loaders.getRecord) {
					try {
						const rec = await loaders.getRecord(b.recordType, selectedId);
						if (rec) record = buildRecordDisplay(rt, rec, runtime, { link: baseLink });
					} catch {
						// Missing or inaccessible record: fall through to empty state.
					}
				}
				return {
					kind: 'detail',
					...(title ? { title } : {}),
					recordType: rt.name,
					recordTypeLabel: rt.label,
					param: b.param,
					...(b.emptyTitle ? { emptyTitle: b.emptyTitle } : {}),
					...(record ? { record } : {}),
				};
			}

			if (b.kind === 'embed') {
				return {
					kind: 'embed',
					...(title ? { title } : {}),
					url: b.url,
					provider: providerNameOf(b.url),
					...(b.height ? { height: b.height } : {}),
				};
			}

			if (b.kind === 'image') {
				return { kind: 'image', alt: b.alt || 'Image', ...(baseLink ? { href: baseLink } : {}) };
			}

			if (b.kind === 'form') {
				const resolved = runtime.views[b.formView];
				if (resolved?.view.kind !== 'form') {
					return { kind: 'unavailable', title, reason: "This form isn't available to you." };
				}
				const fv = resolved.view as FormViewDef;
				const rt = resolved.recordType;
				const formFields: WidgetFormField[] = [];
				const seen = new Set<string>();
				for (const sec of fv.sections) {
					if (sec.kind !== 'fields') continue;
					for (const row of sec.layout.rows) {
						for (const cell of row.cells) {
							if (!cell.field || seen.has(cell.field)) continue;
							const f = rt.fields.find((x) => x.name === cell.field);
							if (!f || f.readOnly) continue;
							seen.add(f.name);
							formFields.push({
								name: f.name,
								label: f.label,
								type: f.type,
								required: f.required,
								...(f.options?.length
									? { options: f.options.map((o) => ({ value: String(o.value), label: o.label })) }
									: {}),
							});
						}
					}
				}
				if (!formFields.length) {
					for (const f of rt.fields.filter((x) => !x.readOnly && x.createable).slice(0, 8)) {
						formFields.push({
							name: f.name,
							label: f.label,
							type: f.type,
							required: f.required,
							...(f.options?.length
								? { options: f.options.map((o) => ({ value: String(o.value), label: o.label })) }
								: {}),
						});
					}
				}
				const simpleTypes = new Set([
					'text',
					'longText',
					'email',
					'phone',
					'url',
					'number',
					'currency',
					'percent',
					'date',
					'boolean',
					'select',
				]);
				const canSubmitInline = Boolean(
					opts.allowInlineForms &&
						rt.ai.expose &&
						rt.operations.create &&
						formFields.length > 0 &&
						formFields.every((f) => simpleTypes.has(f.type)),
				);
				return {
					kind: 'form',
					title: title ?? fv.label,
					formView: fv.name,
					recordType: rt.name,
					recordTypeLabel: rt.label,
					fields: formFields,
					submitLabel: fv.submitLabel ?? `Add ${rt.label.toLowerCase()}`,
					canSubmitInline,
					...(baseLink ? { href: baseLink } : {}),
				};
			}

			if (b.kind === 'component') {
				const comp = runtime.components?.[b.component];
				return {
					kind: 'component',
					...(title ? { title } : {}),
					component: b.component,
					label: comp?.label ?? title ?? b.component,
					...(comp?.description ? { description: comp.description } : {}),
					...(comp?.slots.includes('mcpWidget') && opts.mode === 'live' ? { mcpTool: `show_${b.component}` } : {}),
					...(baseLink ? { href: baseLink } : {}),
				};
			}

			return { kind: 'unavailable', title, reason: "This kind of block doesn't show here yet." };
		} catch (e) {
			return { kind: 'unavailable', title, reason: e instanceof Error ? e.message : String(e) };
		}
	};

	const buildBlock = async (b: Block): Promise<WidgetPageBlock> => {
		if (b.kind === 'tabs') {
			const tabs = await Promise.all(
				b.tabs.map(async (t) => ({
					id: t.id,
					label: t.label,
					cells: await Promise.all(t.blocks.map(async (c) => ({ span: c.span, block: await buildLeaf(c.block) }))),
				})),
			);
			return { kind: 'tabs', ...(b.title ? { title: b.title } : {}), tabs };
		}
		if (b.kind === 'accordion') {
			const items = await Promise.all(
				b.items.map(async (it) => ({
					id: it.id,
					label: it.label,
					...(it.defaultOpen ? { defaultOpen: true } : {}),
					cells: await Promise.all(it.blocks.map(async (c) => ({ span: c.span, block: await buildLeaf(c.block) }))),
				})),
			);
			return { kind: 'accordion', ...(b.title ? { title: b.title } : {}), items };
		}
		return buildLeaf(b);
	};

	// Resolve page filter bar parameters with their options & semantic colors
	const parameters: WidgetPageParameter[] = [];
	for (const p of page.parameters ?? []) {
		const fieldName = p.field ?? p.name;
		let field: ResolvedField | undefined;
		for (const rt of Object.values(runtime.recordTypes)) {
			const found = rt.fields.find((x) => x.name === fieldName);
			if (found) {
				field = found;
				break;
			}
		}
		let options: { value: string; label: string; color?: string }[] | undefined;
		if (p.type === 'boolean') {
			options = [
				{ value: 'yes', label: 'Yes', color: 'green' },
				{ value: 'no', label: 'No', color: 'slate' },
			];
		} else if (p.type === 'date' || p.type === 'datetime') {
			options = [
				{ value: 'thisWeek', label: 'This week' },
				{ value: 'thisMonth', label: 'This month' },
				{ value: 'thisQuarter', label: 'This quarter' },
				{ value: 'thisYear', label: 'This year' },
				{ value: 'last30', label: 'Last 30 days' },
				{ value: 'next30', label: 'Next 30 days' },
			];
		} else if (p.type === 'select' || p.type === 'multiSelect') {
			if (p.options?.length) {
				options = p.options.map((v) => {
					const fo = field?.options?.find((o) => String(o.value) === v || o.label === v);
					return {
						value: v,
						label: fo?.label ?? v,
						...(field ? { color: optionColorFor(field, fo?.label ?? v, fo?.color) } : {}),
					};
				});
			} else if (field?.options?.length) {
				options = field.options.map((o) => ({
					value: String(o.value),
					label: o.label,
					color: optionColorFor(field, o.label, o.color),
				}));
			}
		} else if (p.type === 'reference' && field?.reference?.targets[0] === '@member') {
			options = [{ value: 'me', label: 'Me' }, ...runtime.members.map((m) => ({ value: m.id, label: m.displayName }))];
		}
		parameters.push({
			name: p.name,
			label: p.label,
			type: p.type,
			...(activeFilters[p.name] ? { value: activeFilters[p.name] } : {}),
			...(options ? { options } : {}),
		});
	}

	const rows = await Promise.all(
		page.layout.rows.map(async (row) => {
			const cells = (
				await Promise.all(
					row.cells.map(async (cell) => (cell.block ? { span: cell.span, block: await buildBlock(cell.block) } : null)),
				)
			).filter((c): c is WidgetPageCell => c !== null);
			return { cells };
		}),
	);

	return {
		app: { name: runtime.app.name, slug: runtime.app.slug, badge: theme.badge },
		page: { name: page.name, label: page.label, kind: page.kind },
		pages: Object.values(runtime.pages).map((p) => ({ name: p.name, label: p.label })),
		mode: opts.mode,
		tool: opts.tool,
		theme,
		parameters,
		activeFilters,
		rows: rows.filter((r) => r.cells.length > 0),
		links: opts.links,
	};
}
