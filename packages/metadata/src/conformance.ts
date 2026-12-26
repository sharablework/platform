/**
 * Atomic block conformance vocabulary & canonical fixtures (ADR 0004).
 *
 * Every atomic block family declares:
 * 1. A canonical valid fixture (must pass Zod `safeParse` and `validate*` with 0 errors).
 * 2. A targeted negative fixture (must fail `safeParse` or `validate*` with an error).
 * 3. Typed consumer `CapabilityMap<Variant>` declarations across platform layers so no consumer
 *    can silently ignore or drop a variant.
 *
 * Browser-safe: never imports `node:*`.
 */
import type {
	Block,
	ChartKind,
	ComponentDef,
	FunctionDef,
	ListMode,
	ListViewDef,
	PageBlockKind,
	PageDef,
	QueryDef,
	RecordTypeDef,
	TableDef,
	ValueSource,
	ValueSourceKind,
	ViewDef,
} from './definitions.ts';
import type { FieldDef, FieldType } from './fields.ts';
import { MEMBER_TARGET } from './fields.ts';
import { defaultRecordType, makeNativeTable } from './scaffold.ts';
import type { DefinitionContext } from './validate.ts';

// ---------------------------------------------------------------------------------------------
// Capability matrix vocabulary
// ---------------------------------------------------------------------------------------------

export type CapabilityLevel = 'full' | 'degraded' | 'unsupported';

export type CapabilityEntry = 'full' | { readonly level: Exclude<CapabilityLevel, 'full'>; readonly reason: string };

/** Every consumer that handles a subset of an atomic block family declares an exhaustive map. */
export type CapabilityMap<K extends string> = Readonly<Record<K, CapabilityEntry>>;

export function capabilityLevel(entry: CapabilityEntry): CapabilityLevel {
	return typeof entry === 'string' ? entry : entry.level;
}

export function capabilityReason(entry: CapabilityEntry): string | undefined {
	return typeof entry === 'string' ? undefined : entry.reason;
}

/** Exhaustiveness guard for `switch` statements over canonical metadata unions. */
export function assertNever(x: never, label = 'Unexpected variant'): never {
	throw new Error(`${label}: ${JSON.stringify(x)}`);
}

// ---------------------------------------------------------------------------------------------
// Shared conformance app context (all 18 field types + views + query + action + component + page)
// ---------------------------------------------------------------------------------------------

export interface ConformanceFixtureApp {
	table: TableDef;
	recordType: RecordTypeDef;
	listView: ListViewDef;
	formView: ViewDef;
	detailView: ViewDef;
	query: QueryDef;
	action: FunctionDef;
	uiComponent: ComponentDef;
	rendererComponent: ComponentDef;
	targetPage: PageDef;
	ctx: DefinitionContext;
}

export function conformanceContext(): ConformanceFixtureApp {
	const table = makeNativeTable({
		name: 'item',
		label: 'Item',
		pluralLabel: 'Items',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'notes', label: 'Notes', type: 'longText' },
			{ name: 'body', label: 'Body', type: 'richText' },
			{ name: 'email', label: 'Email', type: 'email' },
			{ name: 'phone', label: 'Phone', type: 'phone' },
			{ name: 'website', label: 'Website', type: 'url' },
			{ name: 'qty', label: 'Quantity', type: 'number', constraints: { min: 0, scale: 0 } },
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2, min: 0 } },
			{ name: 'margin', label: 'Margin', type: 'percent', constraints: { min: 0, max: 100 } },
			{ name: 'start_date', label: 'Start date', type: 'date' },
			{ name: 'end_date', label: 'End date', type: 'date' },
			{ name: 'updated_ts', label: 'Updated at', type: 'datetime' },
			{ name: 'remind_at', label: 'Remind at', type: 'time' },
			{ name: 'active', label: 'Active', type: 'boolean' },
			{ name: 'stage', label: 'Stage', type: 'select', options: ['Open', 'In Progress', 'Done'], role: 'status' },
			{ name: 'region', label: 'Region', type: 'select', options: ['NA', 'EMEA', 'APAC'] },
			{ name: 'tags', label: 'Tags', type: 'multiSelect', options: ['Urgent', 'VIP', 'Review'] },
			{
				name: 'parent',
				label: 'Parent item',
				type: 'reference',
				reference: { targets: ['item'], cardinality: 'one' },
			},
			{
				name: 'owner',
				label: 'Owner',
				type: 'reference',
				reference: { targets: [MEMBER_TARGET], cardinality: 'one' },
				role: 'owner',
			},
			{ name: 'meta', label: 'Metadata', type: 'json' },
			{ name: 'attachment', label: 'Attachment', type: 'file', constraints: { maxSize: 5_000_000 } },
		],
	});

	const recordType = defaultRecordType(table);

	const listView: ListViewDef = {
		kind: 'list',
		id: 'vw_itemslist',
		name: 'items_list',
		label: 'Items',
		recordType: 'item',
		modes: ['table'],
		defaultMode: 'table',
		columns: [{ field: 'title' }, { field: 'stage' }, { field: 'amount' }],
	};

	const formView: ViewDef = {
		kind: 'form',
		id: 'vw_itemsform',
		name: 'items_form',
		label: 'New item',
		recordType: 'item',
		mode: 'both',
		sections: [
			{
				kind: 'fields',
				label: 'Details',
				layout: { columns: 12, rows: [{ cells: [{ span: 12, field: 'title' }] }] },
			},
		],
	};

	const detailView: ViewDef = {
		kind: 'detail',
		id: 'vw_itemsdetail',
		name: 'items_detail',
		label: 'Item detail',
		recordType: 'item',
		sections: [
			{
				kind: 'fields',
				label: 'Details',
				layout: { columns: 12, rows: [{ cells: [{ span: 12, field: 'title' }] }] },
			},
		],
	};

	const query: QueryDef = {
		id: 'qry_itemsummary',
		name: 'item_summary',
		recordType: 'item',
		groupBy: [{ field: 'stage' }, { field: 'region' }],
		measures: [
			{ name: 'count', fn: 'count' },
			{ name: 'total', fn: 'sum', field: 'amount' },
		],
	};

	const action: FunctionDef = {
		id: 'fn_quickcreate',
		name: 'quick_create',
		label: 'Quick create',
		trigger: { kind: 'action', label: 'Quick create' },
		runAs: 'invoker',
		capabilities: {},
		steps: [{ step: 'respond', message: 'Done' }],
	};

	const uiComponent: ComponentDef = {
		id: 'cmp_summarycard',
		name: 'summary_card',
		label: 'Summary card',
		kind: 'ui',
		slots: ['block'],
		source: 'export default function Card() { return null; }',
		capabilities: {},
	};

	const rendererComponent: ComponentDef = {
		id: 'cmp_stagebadge',
		name: 'stage_badge',
		label: 'Stage badge',
		kind: 'renderer',
		appliesTo: ['select', 'text'],
		source: 'export default function render(v) { return { kind: "badge", text: String(v ?? "") }; }',
	};

	const targetPage: PageDef = {
		id: 'pg_overview',
		name: 'overview',
		label: 'Overview',
		path: '/overview',
		kind: 'dashboard',
		layout: { columns: 12, rows: [] },
	};

	const views = new Map<string, ViewDef>([
		[listView.name, listView],
		[formView.name, formView],
		[detailView.name, detailView],
	]);
	const queries = new Map<string, QueryDef>([[query.name, query]]);
	const pages = new Map<string, PageDef>([[targetPage.name, targetPage]]);
	const functions = new Map<string, FunctionDef>([[action.name, action]]);
	const components = new Map<string, ComponentDef>([
		[uiComponent.name, uiComponent],
		[rendererComponent.name, rendererComponent],
	]);

	const ctx: DefinitionContext = {
		table: (n) => (n === table.name ? table : undefined),
		recordType: (n) => (n === recordType.name ? recordType : undefined),
		view: (n) => views.get(n),
		query: (n) => queries.get(n),
		page: (n) => pages.get(n),
		tableNames: () => [table.name],
		functions,
		components,
	};

	return {
		table,
		recordType,
		listView,
		formView,
		detailView,
		query,
		action,
		uiComponent,
		rendererComponent,
		targetPage,
		ctx,
	};
}

// ---------------------------------------------------------------------------------------------
// 1. Field Types (18)
// ---------------------------------------------------------------------------------------------

export interface FieldTypeConformanceCase {
	fieldName: string;
	validValue: unknown;
	invalidValue?: unknown;
}

export const FIELD_TYPE_CONFORMANCE = {
	text: { fieldName: 'title', validValue: 'Alpha', invalidValue: 12345 },
	longText: { fieldName: 'notes', validValue: 'Line one\nLine two', invalidValue: 999 },
	richText: { fieldName: 'body', validValue: '**Bold** text', invalidValue: { bad: true } },
	email: { fieldName: 'email', validValue: 'maker@sharable.work', invalidValue: 'not-an-email' },
	phone: { fieldName: 'phone', validValue: '+1 415 555 0100', invalidValue: 4155550100 },
	url: { fieldName: 'website', validValue: 'https://sharable.work', invalidValue: 'javascript:alert(1)' },
	number: { fieldName: 'qty', validValue: 42, invalidValue: -5 },
	currency: { fieldName: 'amount', validValue: 1250.5, invalidValue: -10 },
	percent: { fieldName: 'margin', validValue: 25, invalidValue: 150 },
	date: { fieldName: 'start_date', validValue: '2026-12-25', invalidValue: '25/12/2026' },
	datetime: { fieldName: 'updated_ts', validValue: '2026-12-25T12:00:00.000Z', invalidValue: 'yesterday' },
	time: { fieldName: 'remind_at', validValue: '09:30', invalidValue: '99:99' },
	boolean: { fieldName: 'active', validValue: true, invalidValue: 'not-a-bool' },
	select: { fieldName: 'stage', validValue: 'Open', invalidValue: 'BogusOption' },
	multiSelect: { fieldName: 'tags', validValue: ['Urgent', 'VIP'], invalidValue: ['BogusTag'] },
	reference: { fieldName: 'parent', validValue: 'rec_abc123', invalidValue: 12345 },
	json: { fieldName: 'meta', validValue: { priority: 1, flags: ['a'] } },
	file: {
		fieldName: 'attachment',
		validValue: { id: 'fil_abc123', name: 'spec.pdf', mime: 'application/pdf', size: 1024 },
		invalidValue: { id: 'bad', size: -1 },
	},
} as const satisfies Record<FieldType, FieldTypeConformanceCase>;

// ---------------------------------------------------------------------------------------------
// 2. Page Blocks (15)
// ---------------------------------------------------------------------------------------------

export interface PageBlockConformanceCase {
	valid: Block;
	/** Invalid block payload — must fail either `Block.safeParse()` or `validatePage()`. */
	invalid: unknown;
}

export const PAGE_BLOCK_CONFORMANCE = {
	view: {
		valid: { kind: 'view', view: 'items_list', title: 'All items' },
		invalid: { kind: 'view', view: 'missing_list' },
	},
	form: {
		valid: { kind: 'form', formView: 'items_form', title: 'Submit item' },
		invalid: { kind: 'form', formView: 'missing_form' },
	},
	metric: {
		valid: {
			kind: 'metric',
			query: 'item_summary',
			measure: 'total',
			format: 'currency',
			target: 5000,
			title: 'Total',
		},
		invalid: { kind: 'metric', query: 'item_summary', measure: 'nonexistent_measure' },
	},
	chart: {
		valid: { kind: 'chart', query: 'item_summary', chart: 'bar', x: 'stage', series: ['total'], title: 'By stage' },
		invalid: { kind: 'chart', query: 'item_summary', chart: 'bar', x: 'no_such_col', series: ['total'] },
	},
	table: {
		valid: { kind: 'table', query: 'item_summary', title: 'Summary table' },
		invalid: { kind: 'table', query: 'missing_query' },
	},
	pivot: {
		valid: {
			kind: 'pivot',
			query: 'item_summary',
			rows: 'stage',
			columns: 'region',
			measure: 'total',
			title: 'Stage x Region',
		},
		invalid: { kind: 'pivot', query: 'item_summary', rows: 'stage', columns: 'bad_col', measure: 'total' },
	},
	embed: {
		valid: { kind: 'embed', url: 'https://www.loom.com/embed/abc123', height: 420, title: 'Walkthrough' },
		invalid: { kind: 'embed', url: 'https://evil.example.com/phish' },
	},
	markdown: {
		valid: { kind: 'markdown', content: '## Welcome\nTrack active items below.' },
		invalid: { kind: 'markdown' },
	},
	image: {
		valid: { kind: 'image', file: 'fil_banner01', alt: 'Banner' },
		invalid: { kind: 'image', file: 'fil_banner01' },
	},
	callout: {
		valid: {
			kind: 'callout',
			tone: 'info',
			title: 'Heads up',
			content: 'Review overdue items before Friday.',
			action: { label: 'Open overview', target: { kind: 'page', page: 'overview' } },
		},
		invalid: {
			kind: 'callout',
			content: 'Broken page link',
			action: { label: 'Missing', target: { kind: 'page', page: 'no_such_page' } },
		},
	},
	actions: {
		valid: {
			kind: 'actions',
			title: 'Quick actions',
			items: [
				{ label: 'Run action', variant: 'primary', target: { kind: 'action', action: 'quick_create' } },
				{ label: 'New item', target: { kind: 'create', recordType: 'item' } },
			],
		},
		invalid: {
			kind: 'actions',
			items: [{ label: 'Bad action', target: { kind: 'action', action: 'no_such_action' } }],
		},
	},
	detail: {
		valid: {
			kind: 'detail',
			recordType: 'item',
			param: 'selected_item',
			emptyTitle: 'Pick an item',
			title: 'Selected',
		},
		invalid: { kind: 'detail', recordType: 'missing_rt', param: 'selected_item' },
	},
	component: {
		valid: { kind: 'component', component: 'summary_card', title: 'Custom widget' },
		invalid: { kind: 'component', component: 'missing_component' },
	},
	tabs: {
		valid: {
			kind: 'tabs',
			title: 'Views',
			tabs: [
				{
					id: 'summary',
					label: 'Summary',
					blocks: [{ span: 6, block: { kind: 'metric', query: 'item_summary', measure: 'count', title: 'Count' } }],
				},
				{
					id: 'notes',
					label: 'Notes',
					blocks: [{ span: 12, block: { kind: 'markdown', content: 'Tab notes' } }],
				},
			],
		},
		invalid: {
			kind: 'tabs',
			tabs: [
				{ id: 'dup', label: 'A', blocks: [] },
				{ id: 'dup', label: 'B', blocks: [] },
			],
		},
	},
	accordion: {
		valid: {
			kind: 'accordion',
			title: 'More details',
			items: [
				{
					id: 'sec_one',
					label: 'Totals',
					defaultOpen: true,
					blocks: [{ span: 12, block: { kind: 'table', query: 'item_summary', title: 'Breakdown' } }],
				},
			],
		},
		invalid: {
			kind: 'accordion',
			items: [
				{ id: 'dup', label: 'One', blocks: [] },
				{ id: 'dup', label: 'Two', blocks: [] },
			],
		},
	},
} as const satisfies Record<PageBlockKind, PageBlockConformanceCase>;

// ---------------------------------------------------------------------------------------------
// 3. Chart Kinds (10)
// ---------------------------------------------------------------------------------------------

export const CHART_KIND_CONFORMANCE = {
	bar: { kind: 'chart', query: 'item_summary', chart: 'bar', x: 'stage', series: ['total'], title: 'Bar' },
	horizontalBar: {
		kind: 'chart',
		query: 'item_summary',
		chart: 'horizontalBar',
		x: 'stage',
		series: ['total'],
		title: 'Horizontal bar',
	},
	stackedBar: {
		kind: 'chart',
		query: 'item_summary',
		chart: 'stackedBar',
		x: 'stage',
		series: ['total', 'count'],
		title: 'Stacked bar',
	},
	line: { kind: 'chart', query: 'item_summary', chart: 'line', x: 'stage', series: ['total'], title: 'Line' },
	area: { kind: 'chart', query: 'item_summary', chart: 'area', x: 'stage', series: ['total'], title: 'Area' },
	pie: { kind: 'chart', query: 'item_summary', chart: 'pie', x: 'stage', series: ['total'], title: 'Pie' },
	donut: { kind: 'chart', query: 'item_summary', chart: 'donut', x: 'stage', series: ['total'], title: 'Donut' },
	scatter: {
		kind: 'chart',
		query: 'item_summary',
		chart: 'scatter',
		x: 'stage',
		series: ['total'],
		title: 'Scatter',
	},
	combo: {
		kind: 'chart',
		query: 'item_summary',
		chart: 'combo',
		x: 'stage',
		series: ['total', 'count'],
		title: 'Combo',
	},
	funnel: { kind: 'chart', query: 'item_summary', chart: 'funnel', x: 'stage', series: ['count'], title: 'Funnel' },
} as const satisfies Record<ChartKind, Extract<Block, { kind: 'chart' }>>;

// ---------------------------------------------------------------------------------------------
// 4. List Modes (6)
// ---------------------------------------------------------------------------------------------

export interface ListModeConformanceCase {
	valid: ListViewDef;
	invalid: ListViewDef;
}

const baseListView = (mode: ListMode): ListViewDef => ({
	kind: 'list',
	id: `vw_mode${mode.toLowerCase()}`,
	name: `items_${mode.toLowerCase()}`,
	label: `Items (${mode})`,
	recordType: 'item',
	modes: [mode],
	defaultMode: mode,
	columns: [{ field: 'title' }, { field: 'stage' }, { field: 'amount' }],
});

export const LIST_MODE_CONFORMANCE = {
	table: {
		valid: baseListView('table'),
		invalid: { ...baseListView('table'), defaultMode: 'cards' },
	},
	cards: {
		valid: baseListView('cards'),
		invalid: { ...baseListView('cards'), columns: [{ field: 'nonexistent_field' }] },
	},
	board: {
		valid: {
			...baseListView('board'),
			board: { groupField: 'stage', aggregate: { field: 'amount', fn: 'sum' }, wipLimits: { 'In Progress': 5 } },
		},
		invalid: {
			...baseListView('board'),
			board: { groupField: 'title' },
		},
	},
	calendar: {
		valid: { ...baseListView('calendar'), calendar: { startField: 'start_date', endField: 'end_date' } },
		invalid: { ...baseListView('calendar'), calendar: { startField: 'title' } },
	},
	timeline: {
		valid: {
			...baseListView('timeline'),
			timeline: { startField: 'start_date', endField: 'end_date', groupField: 'stage' },
		},
		invalid: { ...baseListView('timeline'), timeline: { startField: 'title', endField: 'end_date' } },
	},
	tree: {
		valid: { ...baseListView('tree'), tree: { parentField: 'parent' } },
		invalid: { ...baseListView('tree'), tree: { parentField: 'title' } },
	},
} as const satisfies Record<ListMode, ListModeConformanceCase>;

// ---------------------------------------------------------------------------------------------
// 5. Value Sources (5)
// ---------------------------------------------------------------------------------------------

export interface ValueSourceConformanceCase {
	fieldName: string;
	valid: ValueSource;
	invalid: { fieldName: string; valueSource: ValueSource } | { raw: unknown };
}

export const VALUE_SOURCE_CONFORMANCE = {
	literal: {
		fieldName: 'title',
		valid: { kind: 'literal', value: 'Untitled item' },
		invalid: { raw: { kind: 'literal' } },
	},
	context: {
		fieldName: 'owner',
		valid: { kind: 'context', ref: 'currentUser' },
		invalid: { fieldName: 'title', valueSource: { kind: 'context', ref: 'currentUser' } },
	},
	expression: {
		fieldName: 'qty',
		valid: { kind: 'expression', cel: '1 + 1' },
		invalid: { fieldName: 'qty', valueSource: { kind: 'expression', cel: '"not a number"' } },
	},
	template: {
		fieldName: 'notes',
		valid: { kind: 'template', template: 'Item: {{ title }}' },
		invalid: { fieldName: 'notes', valueSource: { kind: 'template', template: '{% if unclosed %}' } },
	},
	generated: {
		fieldName: 'notes',
		valid: { kind: 'generated', prompt: 'Summarise this item in one sentence.' },
		invalid: { raw: { kind: 'generated', prompt: '' } },
	},
} as const satisfies Record<ValueSourceKind, ValueSourceConformanceCase>;

/** Convenience lookup for a field in `conformanceContext().table`. */
export function conformanceField(app: ConformanceFixtureApp, name: string): FieldDef {
	const f = app.table.fields.find((x) => x.name === name);
	if (!f) throw new Error(`Missing conformance field '${name}'.`);
	return f;
}
