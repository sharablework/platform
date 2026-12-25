import { describe, expect, it } from 'vitest';
import {
	Block,
	type ListViewDef,
	type PageDef,
	type QueryDef,
	type RecordTypeDef,
	type TableDef,
} from './definitions.ts';
import { DEFAULT_CLASSIFICATION } from './fields.ts';
import { mapViewFields } from './names.ts';
import { blockLabel } from './page-layout.ts';
import { type DefinitionContext, validatePage, validateView } from './validate.ts';

const dealTable: TableDef = {
	id: 'tbl_deal',
	name: 'deal',
	label: 'Deal',
	pluralLabel: 'Deals',
	storage: 'native',
	capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
	fields: [
		{
			id: 'fld_title',
			name: 'title',
			label: 'Title',
			type: 'text',
			required: true,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: true, search: true, aggregate: false },
		},
		{
			id: 'fld_stage',
			name: 'stage',
			label: 'Stage',
			type: 'select',
			options: [
				{ value: 'Lead', label: 'Lead' },
				{ value: 'Won', label: 'Won' },
			],
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: true, search: false, aggregate: false },
		},
		{
			id: 'fld_amount',
			name: 'amount',
			label: 'Amount',
			type: 'currency',
			constraints: { currencyCode: 'USD', scale: 2 },
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['between', 'gte', 'lte'], sort: true, search: false, aggregate: true },
		},
	],
};

const dealRt: RecordTypeDef = {
	id: 'rt_deal',
	name: 'deal',
	label: 'Deal',
	pluralLabel: 'Deals',
	table: 'deal',
	operations: { create: true, read: true, update: true, delete: true },
	fields: [
		{ field: 'title', visible: true },
		{ field: 'stage', visible: true },
		{ field: 'amount', visible: true },
	],
	display: { title: { field: 'title' }, cardFields: ['stage', 'amount'] },
	ai: { expose: true, guidance: {}, confirmWrites: { create: false, update: false, delete: true } },
};

const dealQuery: QueryDef = {
	id: 'qry_deals',
	name: 'deals_by_stage',
	recordType: 'deal',
	groupBy: [{ field: 'stage' }],
	measures: [
		{ name: 'total', fn: 'sum', field: 'amount' },
		{ name: 'cnt', fn: 'count' },
	],
};

const dealList: ListViewDef = {
	kind: 'list',
	id: 'vw_deallist',
	name: 'deal_list',
	label: 'Deals',
	recordType: 'deal',
	modes: ['table', 'board'],
	defaultMode: 'board',
	columns: [{ field: 'title' }, { field: 'stage' }, { field: 'amount' }],
	board: {
		groupField: 'stage',
		aggregate: { field: 'amount', fn: 'sum' },
		wipLimits: { Lead: 10 },
	},
};

const ctx: DefinitionContext = {
	table: (n) => (n === 'deal' ? dealTable : undefined),
	tableNames: () => ['deal'],
	recordType: (n) => (n === 'deal' ? dealRt : undefined),
	view: (n) => (n === 'deal_list' ? dealList : undefined),
	query: (n) => (n === 'deals_by_stage' ? dealQuery : undefined),
};

describe('Wave 2 metadata schemas & validation', () => {
	it('validates callout, actions, detail, tabs, accordion, metric.target, and extended chart kinds', () => {
		const page: PageDef = {
			id: 'pg_hub',
			name: 'sales_hub',
			label: 'Sales Hub',
			path: '/sales-hub',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'callout',
									tone: 'info',
									title: 'Q4 Push',
									content: 'Close open deals before Dec 31.',
									action: { label: 'New Deal', variant: 'primary', target: { kind: 'create', recordType: 'deal' } },
								},
							},
						],
					},
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'actions',
									items: [
										{ label: 'All Deals', target: { kind: 'view', view: 'deal_list' } },
										{ label: 'Docs', target: { kind: 'url', url: 'https://sharable.work/docs' } },
									],
								},
							},
						],
					},
					{
						cells: [
							{ span: 4, block: { kind: 'metric', query: 'deals_by_stage', measure: 'total', target: 100_000 } },
							{
								span: 8,
								block: {
									kind: 'chart',
									query: 'deals_by_stage',
									chart: 'combo',
									x: 'stage',
									series: ['total', 'cnt'],
									referenceLine: { value: 50_000, label: 'Target' },
								},
							},
						],
					},
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'tabs',
									tabs: [
										{
											id: 'split',
											label: 'Master-Detail',
											blocks: [
												{ span: 5, block: { kind: 'view', view: 'deal_list', selectParam: 'deal' } },
												{ span: 7, block: { kind: 'detail', recordType: 'deal', param: 'deal' } },
											],
										},
										{
											id: 'funnel',
											label: 'Funnel',
											blocks: [
												{
													span: 12,
													block: {
														kind: 'chart',
														query: 'deals_by_stage',
														chart: 'funnel',
														x: 'stage',
														series: ['cnt'],
													},
												},
											],
										},
									],
								},
							},
						],
					},
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'accordion',
									items: [
										{
											id: 'notes',
											label: 'Notes',
											defaultOpen: true,
											blocks: [{ span: 12, block: { kind: 'markdown', content: 'Summary notes' } }],
										},
									],
								},
							},
						],
					},
				],
			},
		};
		expect(validatePage(page, ctx)).toEqual([]);
		expect(blockLabel({ kind: 'actions', items: [{ label: 'Go', target: { kind: 'view', view: 'deal_list' } }] })).toBe(
			'Quick actions',
		);
		expect(blockLabel({ kind: 'detail', recordType: 'deal', param: 'deal' })).toBe('Record details');
		expect(Block.safeParse({ kind: 'chart', query: 'q', chart: 'horizontalBar', x: 's', series: ['v'] }).success).toBe(
			true,
		);
		expect(Block.safeParse({ kind: 'chart', query: 'q', chart: 'stackedBar', x: 's', series: ['v'] }).success).toBe(
			true,
		);
	});

	it('catches invalid inner blocks inside tabs and non-numeric board aggregates', () => {
		const badPage: PageDef = {
			id: 'pg_bad',
			name: 'bad_hub',
			label: 'Bad Hub',
			path: '/bad-hub',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'tabs',
									tabs: [
										{
											id: 't1',
											label: 'Tab 1',
											blocks: [{ span: 12, block: { kind: 'detail', recordType: 'missing_rt', param: 'x' } }],
										},
									],
								},
							},
						],
					},
				],
			},
		};
		expect(validatePage(badPage, ctx).some((e) => e.code === 'unknown_record_type')).toBe(true);

		expect(validateView(dealList, ctx)).toEqual([]);
		const badBoard: ListViewDef = {
			...dealList,
			board: { groupField: 'stage', aggregate: { field: 'title', fn: 'sum' } },
		};
		expect(validateView(badBoard, ctx).some((e) => e.path === 'board.aggregate.field')).toBe(true);
	});

	it('maps board.aggregate.field cleanly between names and field ids', () => {
		const mapped = mapViewFields(dealList, (f) => `id_${f}`) as ListViewDef;
		expect(mapped.board?.groupField).toBe('id_stage');
		expect(mapped.board?.aggregate?.field).toBe('id_amount');
		expect(mapped.board?.wipLimits).toEqual({ Lead: 10 });
	});

	it('validates ListViewDef.headerActions against standalone actions', () => {
		const fnCtx: DefinitionContext = {
			...ctx,
			functions: new Map([
				[
					'scan_receipt',
					{
						id: 'fn_scan',
						name: 'scan_receipt',
						label: 'Scan Receipt',
						trigger: { kind: 'action', label: 'Scan Receipt' },
						capabilities: { data: { deal: ['create'] } },
						steps: [{ step: 'createRecord', recordType: 'deal', values: { title: 'New' } }],
					},
				],
				[
					'close_deal',
					{
						id: 'fn_close',
						name: 'close_deal',
						label: 'Close Deal',
						trigger: { kind: 'action', label: 'Close Deal', recordType: 'deal' },
						capabilities: { data: { deal: ['update'] } },
						steps: [{ step: 'updateRecord', recordType: 'deal', values: { stage: 'Won' } }],
					},
				],
			]),
		};
		const good: ListViewDef = {
			...dealList,
			headerActions: [{ action: 'scan_receipt', label: 'Scan Receipt', variant: 'primary' }],
		};
		expect(validateView(good, fnCtx)).toEqual([]);

		const missing: ListViewDef = {
			...dealList,
			headerActions: [{ action: 'nonexistent' }],
		};
		expect(
			validateView(missing, fnCtx).some((e) => e.path === 'headerActions.0.action' && e.code === 'unknown_action'),
		).toBe(true);

		const recordBound: ListViewDef = {
			...dealList,
			headerActions: [{ action: 'close_deal' }],
		};
		expect(
			validateView(recordBound, fnCtx).some((e) => e.path === 'headerActions.0.action' && e.code === 'invalid'),
		).toBe(true);
	});
});
