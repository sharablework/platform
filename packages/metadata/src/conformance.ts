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
	AppDef,
	Block,
	ChartKind,
	ComponentDef,
	DefinitionKind,
	FunctionDef,
	FunctionTrigger,
	FunctionTriggerKind,
	ListMode,
	ListViewDef,
	NavItem,
	NavItemKind,
	PageActionTarget,
	PageActionTargetKind,
	PageBlockKind,
	PageDef,
	PipelineDef,
	PipelineStep,
	PipelineStepKind,
	QueryDef,
	RecordTypeDef,
	Section,
	SectionKind,
	TableDef,
	ValueSource,
	ValueSourceKind,
	ViewDef,
} from './definitions.ts';
import type { FieldDef, FieldType } from './fields.ts';
import { MEMBER_TARGET } from './fields.ts';
import type { MessageTemplateDef, MessageTemplateKind } from './message-templates.ts';
import type { ConnectorDef, RestAuth, RestAuthKind, RestPagination, RestPaginationStyle } from './rest-connector.ts';
import { defaultRecordType, makeNativeTable } from './scaffold.ts';
import type { DefinitionContext } from './validate.ts';
import type { WorkflowStep, WorkflowStepKind } from './workflows.ts';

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
	connections: {
		valid: {
			kind: 'connections',
			title: 'Your connected accounts',
			description: 'Connect your email and meeting notes to sync automatically.',
			connectors: ['google-gmail', 'google-meet'],
		},
		invalid: { kind: 'connections', connectors: [''] },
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
	feed: {
		valid: {
			...baseListView('feed'),
			feed: {
				dateField: 'updated_ts',
				kindField: 'stage',
				bodyField: 'notes',
				actorField: 'email',
				metaFields: ['region'],
			},
		},
		invalid: { ...baseListView('feed'), feed: { dateField: 'title' } },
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

// ---------------------------------------------------------------------------------------------
// 6. Workflow Steps (9)
// ---------------------------------------------------------------------------------------------

export const WORKFLOW_STEP_CONFORMANCE = {
	createRecord: {
		valid: {
			step: 'createRecord',
			id: 'created',
			recordType: 'item',
			values: {
				title: { template: 'Follow up: {{ record.title }}' },
				stage: 'Open',
				owner: { context: 'currentUser' },
			},
		},
		invalid: { step: 'createRecord', recordType: 'item', values: {} },
	},
	updateRecord: {
		valid: {
			step: 'updateRecord',
			recordType: 'item',
			recordId: { ref: 'record.id' },
			values: { stage: 'In Progress', qty: { cel: 'record.qty + 1' } },
		},
		invalid: { step: 'updateRecord', recordType: 'item', values: {} },
	},
	deleteRecord: {
		valid: { step: 'deleteRecord', recordType: 'item', recordId: { ref: 'record.id' } },
		invalid: { step: 'deleteRecord', recordType: '' },
	},
	findRecords: {
		valid: {
			step: 'findRecords',
			id: 'open_items',
			recordType: 'item',
			filter: { field: 'stage', op: 'eq', value: 'Open' },
			limit: 10,
		},
		invalid: { step: 'findRecords', id: 'bad', recordType: 'item', limit: 999 },
	},
	ai: {
		valid: {
			step: 'ai',
			id: 'triage',
			prompt: { template: 'Classify {{ record.title }}' },
			output: { summary: { type: 'text', description: 'Short summary' } },
		},
		invalid: { step: 'ai', id: 'triage', prompt: 'Hi', output: {} },
	},
	forEach: {
		valid: {
			step: 'forEach',
			over: { ref: 'steps.open_items.items' },
			steps: [{ step: 'respond', message: { template: 'Visited {{ item.title }}' } }],
		},
		invalid: { step: 'forEach', over: { ref: 'steps.open_items.items' }, steps: [] },
	},
	if: {
		valid: {
			step: 'if',
			when: { field: 'stage', op: 'eq', value: 'Open' },
			cel: 'record.qty >= 0',
			do: [{ step: 'respond', message: 'Matched' }],
			otherwise: [{ step: 'respond', message: 'Skipped' }],
		},
		invalid: { step: 'if', do: [{ step: 'respond', message: 'No condition' }] },
	},
	sendNotification: {
		valid: {
			step: 'sendNotification',
			to: { context: 'currentUser' },
			title: { template: 'Item updated: {{ record.title }}' },
			body: 'Review details.',
		},
		invalid: { step: 'sendNotification', to: { context: 'currentUser' } },
	},
	respond: {
		valid: { step: 'respond', message: 'Saved', data: { id: { ref: 'record.id' } } },
		invalid: { step: 'respond' },
	},
} as const satisfies Record<WorkflowStepKind, { valid: WorkflowStep; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 7. Pipeline Steps (7)
// ---------------------------------------------------------------------------------------------

export const PIPELINE_STEP_CONFORMANCE = {
	normalise: {
		valid: { step: 'normalise', columns: ['title', 'email'], options: { trim: true, emailDomain: true } },
		invalid: { step: 'normalise', columns: [], options: { trim: true } },
	},
	filter: {
		valid: { step: 'filter', filter: { field: 'stage', op: 'neq', value: 'Done' } },
		invalid: { step: 'filter' },
	},
	dedupe: {
		valid: { step: 'dedupe', keys: ['email'], keep: 'mostComplete' },
		invalid: { step: 'dedupe', keys: [], keep: 'first' },
	},
	combine: {
		valid: { step: 'combine', matchKey: ['email'], columnOwners: [{ column: 'title', sources: ['item'] }] },
		invalid: { step: 'combine', matchKey: [] },
	},
	aggregate: {
		valid: {
			step: 'aggregate',
			groupBy: ['stage'],
			measures: [{ to: 'total_amount', fn: 'sum', column: 'amount' }],
		},
		invalid: { step: 'aggregate', groupBy: ['stage'], measures: [] },
	},
	function: {
		valid: { step: 'function', function: 'clean_rows' },
		invalid: { step: 'function' },
	},
	mask: {
		valid: { step: 'mask', columns: [{ column: 'email', strategy: 'partial' }] },
		invalid: { step: 'mask', columns: [] },
	},
	ingestPolicy: {
		valid: {
			step: 'ingestPolicy',
			channel: 'communications',
			fields: { from: 'email', participants: 'email', subject: 'title' },
			internalDomains: ['example.com'],
			rules: { skipDrafts: true, skipAutomated: true, skipInternalOnly: true, mode: 'live' },
			extractDomainsTo: 'matched_domains',
		},
		invalid: { step: 'ingestPolicy', channel: 'email', fields: { participants: '' } },
	},
	matchRecords: {
		valid: {
			step: 'matchRecords',
			targetTable: 'item',
			to: 'matched_items',
			label: 'Matched items',
			fromEmails: ['email'],
			matchBy: ['email', 'domain'],
		},
		invalid: { step: 'matchRecords', targetTable: '', to: 'matched_items' },
	},
} as const satisfies Record<PipelineStepKind, { valid: PipelineStep; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 8. Function Triggers (7)
// ---------------------------------------------------------------------------------------------

export const FUNCTION_TRIGGER_CONFORMANCE = {
	schedule: {
		valid: { kind: 'schedule', cron: '0 9 * * 1-5', timeZone: 'UTC' },
		invalid: { kind: 'schedule', cron: 'bad' },
	},
	manual: {
		valid: { kind: 'manual' },
		invalid: { kind: 'manual', cron: '0 0 * * *' },
	},
	hook: {
		valid: { kind: 'hook' },
		invalid: { kind: 'unknown_hook' },
	},
	http: {
		valid: { kind: 'http', methods: ['POST'], audience: { kind: 'workspace' } },
		invalid: { kind: 'http', methods: ['DELETE'] },
	},
	pipelineStep: {
		valid: { kind: 'pipelineStep' },
		invalid: { kind: 'pipeline_step' },
	},
	event: {
		valid: { kind: 'event', events: ['record.created', 'record.updated'], recordTypes: ['item'] },
		invalid: { kind: 'event', events: [] },
	},
	action: {
		valid: { kind: 'action', label: 'Escalate', recordType: 'item', ai: { expose: true, confirm: false } },
		invalid: { kind: 'action', label: '' },
	},
} as const satisfies Record<FunctionTriggerKind, { valid: FunctionTrigger; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 9. Detail/Form Sections (5)
// ---------------------------------------------------------------------------------------------

export const SECTION_CONFORMANCE = {
	fields: {
		valid: {
			kind: 'fields',
			label: 'Details',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{ span: 6, field: 'title' },
							{ span: 6, field: 'stage' },
						],
					},
				],
			},
		},
		invalid: { kind: 'fields', layout: { columns: 0, rows: [] } },
	},
	related: {
		valid: { kind: 'related', label: 'Sub-items', recordType: 'item', via: 'parent', listView: 'items_list' },
		invalid: { kind: 'related', label: 'Missing target' },
	},
	history: {
		valid: { kind: 'history', label: 'Activity' },
		invalid: { kind: 'history', label: 123 },
	},
	comments: {
		valid: { kind: 'comments', label: 'Discussion' },
		invalid: { kind: 'comments', label: false },
	},
	component: {
		valid: { kind: 'component', component: 'summary_card', props: { compact: true } },
		invalid: { kind: 'component' },
	},
} as const satisfies Record<SectionKind, { valid: Section; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 10. Navigation Items (4) & Page Action Targets (5)
// ---------------------------------------------------------------------------------------------

export const NAV_ITEM_CONFORMANCE = {
	page: {
		valid: { kind: 'page', page: 'overview', label: 'Overview' },
		invalid: { kind: 'page' },
	},
	view: {
		valid: { kind: 'view', view: 'items_list', label: 'Items' },
		invalid: { kind: 'view' },
	},
	group: {
		valid: { kind: 'group', label: 'Workspace', items: [{ kind: 'view', view: 'items_list' }] },
		invalid: { kind: 'group', label: 'Missing items' },
	},
	link: {
		valid: { kind: 'link', url: 'https://sharable.work/docs', label: 'Docs' },
		invalid: { kind: 'link', url: 'javascript:alert(1)', label: 'XSS' },
	},
} as const satisfies Record<NavItemKind, { valid: NavItem; invalid: unknown }>;

export const PAGE_ACTION_TARGET_CONFORMANCE = {
	view: {
		valid: { kind: 'view', view: 'items_list' },
		invalid: { kind: 'view', view: '' },
	},
	page: {
		valid: { kind: 'page', page: 'overview' },
		invalid: { kind: 'page', page: '' },
	},
	create: {
		valid: { kind: 'create', recordType: 'item' },
		invalid: { kind: 'create', recordType: '' },
	},
	action: {
		valid: { kind: 'action', action: 'quick_create' },
		invalid: { kind: 'action', action: '' },
	},
	url: {
		valid: { kind: 'url', url: 'https://sharable.work' },
		invalid: { kind: 'url', url: 'javascript:void(0)' },
	},
} as const satisfies Record<PageActionTargetKind, { valid: PageActionTarget; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 11. Message Templates (3) & REST Connector Auth (3) / Pagination (5)
// ---------------------------------------------------------------------------------------------

export const MESSAGE_TEMPLATE_CONFORMANCE = {
	email: {
		valid: {
			name: 'item_notice',
			label: 'Item notice',
			kind: 'email',
			recordType: 'item',
			subject: 'Update: {{ title }}',
			body: 'Stage is now {{ stage }}.',
			toField: 'email',
		},
		invalid: { name: 'bad_email', label: 'Bad', kind: 'email', recordType: 'item', subject: '', body: 'x' },
	},
	slack: {
		valid: {
			name: 'item_slack',
			label: 'Slack alert',
			kind: 'slack',
			recordType: 'item',
			subject: 'Item {{ title }}',
			body: 'Amount: {{ amount | currency }}',
		},
		invalid: { name: 'bad_slack', label: 'Bad', kind: 'slack', recordType: 'item', subject: 'x', body: '' },
	},
	document: {
		valid: {
			name: 'item_brief',
			label: 'Item brief',
			kind: 'document',
			recordType: 'item',
			subject: '{{ title }}',
			body: '# {{ title }}\n\n{{ notes }}',
		},
		invalid: { name: 'BadName', label: 'Bad', kind: 'document', recordType: 'item', subject: 'x', body: 'y' },
	},
} as const satisfies Record<MessageTemplateKind, { valid: MessageTemplateDef; invalid: unknown }>;

export const REST_AUTH_CONFORMANCE = {
	none: { valid: { kind: 'none' }, invalid: { kind: 'basic' } },
	apiKey: {
		valid: { kind: 'apiKey', in: 'header', name: 'Authorization', prefix: 'Bearer ' },
		invalid: { kind: 'apiKey', in: 'cookie', name: 'sid' },
	},
	oauth2: {
		valid: {
			kind: 'oauth2',
			authorizeUrl: 'https://auth.example.com/authorize',
			tokenUrl: 'https://auth.example.com/token',
			clientId: 'cli_123',
			clientSecret: 'ACME_CLIENT_SECRET',
			scopes: ['read'],
			pkce: true,
		},
		invalid: {
			kind: 'oauth2',
			authorizeUrl: 'not-a-url',
			tokenUrl: 'https://auth.example.com/token',
			clientId: 'cli_123',
			clientSecret: 'lowercase_not_allowed',
			scopes: [],
		},
	},
} as const satisfies Record<RestAuthKind, { valid: RestAuth; invalid: unknown }>;

export const REST_PAGINATION_CONFORMANCE = {
	none: { valid: { style: 'none' }, invalid: { style: 'infinite' } },
	cursor: {
		valid: { style: 'cursor', param: 'cursor', nextPath: 'meta.next_cursor', limitParam: 'limit' },
		invalid: { style: 'cursor', param: 'cursor', nextPath: 'bad path with spaces' },
	},
	offset: {
		valid: { style: 'offset', param: 'offset', limitParam: 'limit' },
		invalid: { style: 'offset', param: 'offset' },
	},
	page: {
		valid: { style: 'page', param: 'page', limitParam: 'per_page', first: 1 },
		invalid: { style: 'page', param: 'page', first: 1.5 },
	},
	link: { valid: { style: 'link' }, invalid: { style: 'header' } },
} as const satisfies Record<RestPaginationStyle, { valid: RestPagination; invalid: unknown }>;

// ---------------------------------------------------------------------------------------------
// 12. All 10 Canonical DefinitionKinds (for YAML Package Round-Trip & JSON Schema Parity)
// ---------------------------------------------------------------------------------------------

export interface ConformanceDefinitionsBundle {
	table: TableDef;
	recordType: RecordTypeDef;
	view: ListViewDef;
	query: QueryDef;
	page: PageDef;
	function: FunctionDef;
	component: ComponentDef;
	pipeline: PipelineDef;
	connector: ConnectorDef;
	app: AppDef;
}

export function conformanceDefinitions(): ConformanceDefinitionsBundle {
	const base = conformanceContext();
	const allBlocksPage: PageDef = {
		id: 'pg_kitchensink',
		name: 'kitchen_sink',
		label: 'Kitchen sink',
		path: '/kitchen-sink',
		kind: 'dashboard',
		parameters: [{ name: 'stage', label: 'Stage', type: 'select', field: 'stage', options: ['Open', 'Done'] }],
		layout: {
			columns: 12,
			rows: Object.values(PAGE_BLOCK_CONFORMANCE).map((c) => ({
				cells: [{ span: 12, block: c.valid }],
			})),
		},
	};

	const pipeline: PipelineDef = {
		id: 'pl_itemsummary',
		name: 'item_clean',
		label: 'Cleaned items',
		output: 'cleaned_items',
		sources: [
			{
				table: 'item',
				columns: [
					{ from: 'title', to: 'title' },
					{ from: 'email', to: 'email' },
					{ from: 'stage', to: 'stage' },
					{ from: 'amount', to: 'amount' },
				],
			},
		],
		steps: [
			PIPELINE_STEP_CONFORMANCE.normalise.valid,
			PIPELINE_STEP_CONFORMANCE.filter.valid,
			PIPELINE_STEP_CONFORMANCE.dedupe.valid,
			PIPELINE_STEP_CONFORMANCE.mask.valid,
		],
		refresh: { afterSources: true },
	};

	const connector: ConnectorDef = {
		id: 'cnr_acmeapi',
		name: 'acme_api',
		label: 'Acme API',
		kind: 'rest',
		baseUrl: 'https://api.example.com',
		auth: REST_AUTH_CONFORMANCE.apiKey.valid,
		objects: [
			{
				name: 'ticket',
				label: 'Ticket',
				idField: 'id',
				fields: [
					{ name: 'id', label: 'ID', type: 'text', readOnly: true },
					{ name: 'subject', label: 'Subject', type: 'text', required: true },
				],
				list: { path: '/v1/tickets', itemsPath: 'data' },
				pagination: REST_PAGINATION_CONFORMANCE.cursor.valid,
			},
		],
	};

	const app: AppDef = {
		id: 'app_conformance',
		slug: 'conformance',
		name: 'Conformance App',
		owner: 'mem_owner01',
		editors: [],
		assets: [
			'table:item',
			'recordType:item',
			'view:items_list',
			'query:item_summary',
			'page:kitchen_sink',
			'function:quick_create',
			'component:summary_card',
			'pipeline:item_clean',
		],
		uses: [],
		updates: 'compatible',
		navigation: [
			NAV_ITEM_CONFORMANCE.page.valid,
			NAV_ITEM_CONFORMANCE.view.valid,
			NAV_ITEM_CONFORMANCE.group.valid,
			NAV_ITEM_CONFORMANCE.link.valid,
		],
		home: 'page:kitchen_sink',
		roles: [],
		audience: { kind: 'workspace' },
		mcp: { enabled: true, toolStyle: 'generic' },
		api: { enabled: true },
		templates: [
			MESSAGE_TEMPLATE_CONFORMANCE.email.valid,
			MESSAGE_TEMPLATE_CONFORMANCE.slack.valid,
			MESSAGE_TEMPLATE_CONFORMANCE.document.valid,
		],
	};

	const bundle: ConformanceDefinitionsBundle = {
		table: base.table,
		recordType: base.recordType,
		view: LIST_MODE_CONFORMANCE.board.valid,
		query: base.query,
		page: allBlocksPage,
		function: base.action,
		component: base.uiComponent,
		pipeline,
		connector,
		app,
	};

	// Compile-time check that every DefinitionKind is represented in the bundle.
	const _exhaustive: Record<DefinitionKind, unknown> = bundle;
	void _exhaustive;
	return bundle;
}
