import {
	type AppDef,
	DEFAULT_CLASSIFICATION,
	type FunctionDef,
	type ListViewDef,
	type PageDef,
	type PolicySet,
	type RecordTypeDef,
	type TableDef,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { buildMachine } from './machine.ts';
import type { Snapshot } from './snapshot.ts';

function fakeSnapshot(opts: {
	app: AppDef;
	table: TableDef;
	rt: RecordTypeDef;
	views: ListViewDef[];
	pages: PageDef[];
	functions: FunctionDef[];
}): Snapshot {
	const tables = new Map([[opts.table.name, opts.table]]);
	const storedRecordTypes = new Map([[opts.rt.name, opts.rt]]);
	const storedViews = new Map(opts.views.map((v) => [v.name, v]));
	const pages = new Map(opts.pages.map((p) => [p.name, p]));
	const functions = new Map(opts.functions.map((f) => [f.name, f]));
	const apps = new Map([[opts.app.slug, opts.app]]);
	const meta = new Map<string, { id: string; scope?: string }>();
	for (const f of opts.functions) meta.set(`function:${f.name}`, { id: f.id, scope: opts.app.id });
	for (const v of opts.views) meta.set(`view:${v.name}`, { id: v.id, scope: opts.app.id });
	return {
		apps,
		tables,
		storedRecordTypes,
		storedViews,
		storedQueries: new Map(),
		pages,
		functions,
		components: new Map(),
		pipelines: new Map(),
		meta,
		table: (n: string) => tables.get(n),
		recordType: (n: string) => storedRecordTypes.get(n),
		view: (n: string) => storedViews.get(n),
		page: (n: string) => pages.get(n),
		query: () => undefined,
	} as unknown as Snapshot;
}

describe('buildMachine — Floor 1 ↔ Floor 2 action wiring and Screen Flow summaries', () => {
	const expenseTable: TableDef = {
		id: 'tbl_exp',
		name: 'expense',
		label: 'Expense',
		pluralLabel: 'Expenses',
		storage: 'native',
		capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
		fields: [
			{
				id: 'fld_desc',
				name: 'description',
				label: 'Description',
				type: 'text',
				required: true,
				createable: true,
				updateable: true,
				computed: false,
				constraints: {},
				capabilities: { filter: [], sort: true, search: true, aggregate: false },
				classification: DEFAULT_CLASSIFICATION,
			},
			{
				id: 'fld_photo',
				name: 'receipt_photo',
				label: 'Receipt Photo',
				type: 'file',
				required: false,
				createable: true,
				updateable: true,
				computed: false,
				constraints: { accept: ['image/*'] },
				capabilities: { filter: [], sort: false, search: false, aggregate: false },
				classification: DEFAULT_CLASSIFICATION,
			},
		],
	};

	const expenseRt: RecordTypeDef = {
		id: 'rt_exp',
		name: 'expense',
		label: 'Expense',
		pluralLabel: 'Expenses',
		table: 'expense',
		fields: [
			{ field: 'description', visible: true },
			{ field: 'receipt_photo', visible: true },
		],
		display: { title: { field: 'description' }, cardFields: ['description'] },
		operations: { read: true, create: true, update: true, delete: true },
		ai: { expose: false, guidance: {}, confirmWrites: { create: false, update: false, delete: true } },
	};

	const scanReceipt: FunctionDef = {
		id: 'fn_scan',
		name: 'scan_receipt',
		label: 'Scan Receipt',
		trigger: { kind: 'action', label: 'Scan Receipt' },
		capabilities: { data: { expense: ['create'] }, ai: true },
		screens: [
			{
				id: 'take_photo',
				title: 'Step 1: Take Photo',
				inputs: [{ name: 'receipt_photo', label: 'Receipt Photo', type: 'file', required: true }],
				steps: [
					{
						step: 'ai',
						id: 'ai_scan',
						prompt: 'Extract receipt details.',
						attachments: [{ ref: 'input.receipt_photo' }],
						output: { description: { type: 'text' } },
					},
				],
				next: 'review',
			},
			{
				id: 'review',
				title: 'Step 2: Review Details',
				inputs: [
					{
						name: 'description',
						label: 'Description',
						type: 'text',
						default: { ref: 'steps.ai_scan.description' },
					},
				],
				next: 'submit',
			},
		],
		steps: [{ step: 'createRecord', recordType: 'expense', values: { description: { ref: 'input.description' } } }],
	};

	const toolbarAction: FunctionDef = {
		id: 'fn_quick',
		name: 'quick_log',
		label: 'Quick Log',
		trigger: { kind: 'action', label: 'Quick Log' },
		capabilities: { data: { expense: ['create'] } },
		steps: [{ step: 'createRecord', recordType: 'expense', values: { description: 'Quick' } }],
	};

	const orphanDebugAction: FunctionDef = {
		id: 'fn_orphan',
		name: 'test_action',
		label: 'Test Action',
		trigger: { kind: 'action', label: 'Test Action' },
		capabilities: { data: { expense: ['create'] } },
		steps: [{ step: 'createRecord', recordType: 'expense', values: { description: 'Test' } }],
	};

	const expenseList: ListViewDef = {
		id: 'vw_list',
		name: 'expense_list',
		label: 'Expenses',
		kind: 'list',
		recordType: 'expense',
		modes: ['table'],
		defaultMode: 'table',
		columns: [{ field: 'description' }],
		headerActions: [{ action: 'quick_log', label: 'Quick Log', variant: 'primary' }],
	};

	const dashboard: PageDef = {
		id: 'pg_dash',
		name: 'budget_dashboard',
		label: 'Budget Dashboard',
		path: '/budget-dashboard',
		kind: 'dashboard',
		layout: {
			columns: 12,
			rows: [
				{
					cells: [
						{
							span: 12,
							block: {
								kind: 'actions',
								items: [
									{
										label: 'Scan Receipt Now',
										variant: 'primary',
										target: { kind: 'action', action: 'scan_receipt' },
									},
								],
							},
						},
					],
				},
			],
		},
	};

	const app: AppDef = {
		id: 'app_budget',
		slug: 'student-budgeting',
		name: 'Student Budgeting',
		owner: 'mem_1',
		editors: [],
		assets: ['expense', 'page:budget_dashboard', 'function:scan_receipt', 'function:quick_log', 'function:test_action'],
		uses: [],
		updates: 'compatible',
		roles: [],
		audience: { kind: 'private' },
		api: { enabled: true },
		mcp: { enabled: true, toolStyle: 'generic' },
		home: 'budget_dashboard',
		navigation: [
			{ kind: 'page', page: 'budget_dashboard', label: 'Dashboard' },
			{ kind: 'view', view: 'expense_list', label: 'Expenses' },
		],
	};

	const policies: PolicySet = { policies: [], defaults: {} } as unknown as PolicySet;

	it('wires Floor 1 page actions and list headerActions to Floor 2, shows mid-flow AI steps, and flags unplaced actions', () => {
		const snap = fakeSnapshot({
			app,
			table: expenseTable,
			rt: expenseRt,
			views: [expenseList],
			pages: [dashboard],
			functions: [scanReceipt, toolbarAction, orphanDebugAction],
		});
		const machine = buildMachine(snap, app, policies);
		const allBlocks = machine.layers.flatMap((l) => l.blocks);

		// Floor 1 → Floor 2 wires exist for both page actions block and list headerActions
		expect(machine.wires).toContainEqual({ from: 'page:budget_dashboard', to: 'function:scan_receipt' });
		expect(machine.wires).toContainEqual({ from: 'view:expense_list', to: 'function:quick_log' });
		expect(machine.wires.some((w) => w.to === 'function:test_action')).toBe(false);

		// Screen Flow summary explicitly exposes mid-flow AI step before Screen 2 and submit step separately
		const scanBlock = allBlocks.find((b) => b.ref === 'function:scan_receipt')!;
		expect(scanBlock.sub).toContain('2 screens');
		expect(scanBlock.sub).toContain('1 mid-flow, 1 on submit');
		expect(scanBlock.summary).toContainEqual({
			label: 'After Screen 1',
			value: 'Ask AI to extract description (1 attachment)',
		});
		expect(scanBlock.summary).toContainEqual({ label: 'On submit', value: 'Create Expenses' });
		expect(scanBlock.warnings).toBeUndefined();

		// Placed list header action has no unplaced warning
		const quickBlock = allBlocks.find((b) => b.ref === 'function:quick_log')!;
		expect(quickBlock.warnings).toBeUndefined();

		// Orphan standalone debug action carries a clear Floor 2 warning
		const orphanBlock = allBlocks.find((b) => b.ref === 'function:test_action')!;
		expect(orphanBlock.warnings?.[0]).toContain('Not linked to any button on Floor 1');
	});

	it('wires event-triggered automations and nested declarative workflow steps to their data types', () => {
		const eventAuto: FunctionDef = {
			id: 'fn_evt1',
			name: 'alert_large_expense',
			label: 'Alert Large Expense',
			trigger: { kind: 'event', events: ['record.created'], recordTypes: ['expense'] },
			capabilities: {},
			steps: [
				{
					step: 'if',
					cel: 'true',
					do: [{ step: 'updateRecord', recordType: 'expense', values: { description: 'Flagged' } }],
				},
			],
		};
		const appWithAuto: AppDef = { ...app, assets: [...app.assets, 'function:alert_large_expense'] };
		const snap = fakeSnapshot({
			app: appWithAuto,
			table: expenseTable,
			rt: expenseRt,
			views: [expenseList],
			pages: [dashboard],
			functions: [scanReceipt, eventAuto],
		});
		const machine = buildMachine(snap, appWithAuto, policies);
		expect(machine.wires).toContainEqual({ from: 'recordType:expense', to: 'function:alert_large_expense' });
		expect(machine.wires).toContainEqual({ from: 'function:alert_large_expense', to: 'recordType:expense' });
	});
});
