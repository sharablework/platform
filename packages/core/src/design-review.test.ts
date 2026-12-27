import type { ResolvedRecordType, ResolvedView } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { reviewDesign } from './design-review.ts';

const field = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	label: name.charAt(0).toUpperCase() + name.slice(1),
	type: 'text',
	...extra,
});

const rt = {
	name: 'booking',
	label: 'Booking',
	pluralLabel: 'Bookings',
	display: { title: { field: 'name' }, cardFields: [] },
	fields: [
		field('name'),
		field('status', {
			type: 'select',
			options: [
				{ value: 'new', label: 'New' },
				{ value: 'done', label: 'Done' },
			],
		}),
		field('starts', { type: 'date', label: 'Starts' }),
		field('due_date', { type: 'date', label: 'due_date' }),
	],
} as unknown as ResolvedRecordType;

const list = (extra: Record<string, unknown> = {}) =>
	({
		view: {
			kind: 'list',
			name: 'booking_list',
			label: 'Bookings',
			modes: ['table'],
			defaultMode: 'table',
			columns: [],
			...extra,
		},
		recordType: rt,
		columns: rt.fields,
	}) as unknown as ResolvedView;

describe('the design review (§7.9.9)', () => {
	it('finds what a first draft usually misses', () => {
		const r = reviewDesign({
			app: { id: 'a', slug: 'b', name: 'Bookings', navigation: [{ kind: 'view', view: 'booking_list' }] },
			recordTypes: { booking: rt },
			views: { booking_list: list() },
			pages: {
				overview: {
					id: 'pg_1',
					name: 'overview',
					label: 'Overview',
					path: '/',
					kind: 'dashboard',
					layout: {
						columns: 12,
						rows: [
							{
								cells: [
									{ block: { kind: 'chart', query: 'q', chart: 'bar', x: 'x', series: ['n'] }, span: 8 },
									{ block: { kind: 'metric', query: 'q', measure: 'n', title: 'Bookings' }, span: 4 },
								],
							},
						],
					},
				},
			},
		});
		const checks = r.findings.map((f) => f.check).sort();
		expect(checks).toEqual(
			[
				'better_mode',
				'choice_colours',
				'dashboard_lead',
				'empty_state',
				'menu_icons',
				'plain_labels',
				'theme',
				'unlabelled',
			].sort(),
		);
		expect(r.ok).toBe(false);
		for (const f of r.findings)
			expect(f.fix).toMatch(/^(set_theme|upsert_view|upsert_fields|upsert_page|set_navigation)/);
	});

	it('passes a polished app', () => {
		const polished = {
			...rt,
			fields: [
				field('name'),
				field('status', {
					type: 'select',
					options: [
						{ value: 'new', label: 'New', color: 'sky' },
						{ value: 'done', label: 'Done', color: 'green' },
					],
				}),
			],
		} as unknown as ResolvedRecordType;
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'b',
				name: 'Bookings',
				theme: { personality: 'calm' },
				navigation: [{ kind: 'view', view: 'booking_list', icon: 'calendar' }],
			},
			recordTypes: { booking: polished },
			views: {
				booking_list: {
					...list({
						modes: ['table', 'board'],
						board: { groupField: 'status' },
						emptyState: { title: 'No bookings yet' },
					}),
					recordType: polished,
					columns: polished.fields,
				} as unknown as ResolvedView,
			},
			pages: {},
		});
		expect(r).toEqual({ ok: true, findings: [], summary: 'Everything on the checklist looks right.' });
	});

	it('flags colours that say the opposite', () => {
		const wrong = {
			...rt,
			fields: [
				field('name'),
				field('stage', {
					type: 'select',
					options: [
						{ value: 'won', label: 'Won', color: 'red' },
						{ value: 'lost', label: 'Lost', color: 'green' },
					],
				}),
			],
		} as unknown as ResolvedRecordType;
		const r = reviewDesign({
			app: { id: 'a', slug: 'b', name: 'Deals', theme: { personality: 'bold' }, navigation: [] },
			recordTypes: { deal: wrong },
			views: {},
			pages: {},
		});
		expect(r.findings.map((f) => f.check)).toEqual(['colour_meaning', 'colour_meaning']);
	});

	it('flags a dashboard with no summaries, redundant heading, narrow views, and duplicate nav lists', () => {
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'budget',
				name: 'Student Budgeting',
				theme: { personality: 'calm' },
				navigation: [
					{ kind: 'page', page: 'dashboard', icon: 'dashboard' },
					{ kind: 'view', view: 'expense_list', icon: 'cash' },
					{ kind: 'view', view: 'income_list', icon: 'cash' },
				],
			},
			recordTypes: {},
			views: {},
			pages: {
				dashboard: {
					id: 'pg_dash',
					name: 'dashboard',
					label: 'Budget Dashboard',
					path: '/dashboard',
					kind: 'dashboard',
					layout: {
						columns: 12,
						rows: [
							{
								cells: [
									{
										span: 12,
										block: { kind: 'markdown', content: '## Student Budget Dashboard\n\nTrack your spending.' },
									},
								],
							},
							{
								cells: [
									{ span: 6, block: { kind: 'view', view: 'expense_list', title: 'Expenses' } },
									{ span: 6, block: { kind: 'view', view: 'income_list', title: 'Income' } },
								],
							},
						],
					},
				},
			},
		});
		expect(r.ok).toBe(false);
		expect(r.findings.map((f) => f.check).sort()).toEqual(
			[
				'dashboard_duplicate_views',
				'dashboard_narrow_view',
				'dashboard_narrow_view',
				'dashboard_no_summary',
				'dashboard_redundant_heading',
			].sort(),
		);
		for (const f of r.findings) expect(f.fix).toMatch(/^upsert_page/);
	});

	it('passes a real dashboard with KPIs, charts, and a full-width list or master-detail picker', () => {
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'budget',
				name: 'Student Budgeting',
				theme: { personality: 'calm' },
				navigation: [
					{ kind: 'page', page: 'dashboard', icon: 'dashboard' },
					{ kind: 'view', view: 'expense_list', icon: 'cash' },
				],
			},
			recordTypes: {},
			views: {},
			pages: {
				dashboard: {
					id: 'pg_dash',
					name: 'dashboard',
					label: 'Budget Dashboard',
					path: '/dashboard',
					kind: 'dashboard',
					layout: {
						columns: 12,
						rows: [
							{
								cells: [
									{ span: 4, block: { kind: 'metric', query: 'total_spent', measure: 'sum', title: 'Total Spent' } },
									{ span: 4, block: { kind: 'metric', query: 'total_income', measure: 'sum', title: 'Total Income' } },
									{ span: 4, block: { kind: 'metric', query: 'expense_count', measure: 'n', title: 'Expenses' } },
								],
							},
							{
								cells: [
									{
										span: 4,
										block: { kind: 'view', view: 'category_list', selectParam: 'category', title: 'Categories' },
									},
									{
										span: 8,
										block: {
											kind: 'chart',
											query: 'by_cat',
											chart: 'bar',
											x: 'category',
											series: ['sum'],
											title: 'Spending by category',
										},
									},
								],
							},
							{
								cells: [{ span: 12, block: { kind: 'view', view: 'expense_list', title: 'Recent expenses' } }],
							},
						],
					},
				},
			},
		});
		expect(r).toEqual({ ok: true, findings: [], summary: 'Everything on the checklist looks right.' });
	});

	it('allows a leading quick-actions bar above KPI metric tiles without triggering dashboard_lead', () => {
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'budget',
				name: 'Student Budgeting',
				theme: { personality: 'calm' },
				navigation: [{ kind: 'page', page: 'dashboard', icon: 'dashboard' }],
			},
			recordTypes: {},
			views: {},
			pages: {
				dashboard: {
					id: 'pg_dash',
					name: 'dashboard',
					label: 'Budget Dashboard',
					path: '/dashboard',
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
													label: 'Scan Receipt',
													variant: 'primary',
													target: { kind: 'action', action: 'scan_receipt' },
												},
											],
										},
									},
								],
							},
							{
								cells: [
									{ span: 6, block: { kind: 'metric', query: 'total_spent', measure: 'sum', title: 'Total Spent' } },
									{ span: 6, block: { kind: 'metric', query: 'total_income', measure: 'sum', title: 'Total Income' } },
								],
							},
						],
					},
				},
			},
		});
		expect(r).toEqual({ ok: true, findings: [], summary: 'Everything on the checklist looks right.' });
	});

	it('flags unplaced standalone actions and inert legacy list view actions', () => {
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'budget',
				name: 'Student Budgeting',
				theme: { personality: 'playful' },
				navigation: [
					{ kind: 'page', page: 'dashboard', icon: 'dashboard' },
					{ kind: 'view', view: 'expense_list', icon: 'receipt' },
				],
			},
			recordTypes: {},
			views: {
				expense_list: {
					view: {
						id: 'vw_exp',
						name: 'expense_list',
						label: 'Expenses',
						kind: 'list',
						recordType: 'expense',
						modes: ['table'],
						defaultMode: 'table',
						columns: [{ field: 'title' }],
						emptyState: { title: 'No expenses yet' },
						// Legacy inert key left on list views before headerActions existed
						...({ actions: [{ label: 'Scan', action: 'scan_receipt' }] } as Record<string, unknown>),
					} as never,
					recordType: {
						id: 'rt_exp',
						name: 'expense',
						label: 'Expense',
						pluralLabel: 'Expenses',
						table: { id: 'tbl_exp', name: 'expense', storage: 'native' },
						fields: [{ id: 'f1', name: 'title', label: 'Title', type: 'text' }] as never,
						display: { title: { field: 'title' } },
						operations: { read: true, create: true, update: true, delete: true },
						actions: [],
						validations: [],
					} as never,
					columns: [{ id: 'f1', name: 'title', label: 'Title', type: 'text' }] as never,
				},
			},
			pages: {
				dashboard: {
					id: 'pg_dash',
					name: 'dashboard',
					label: 'Budget Dashboard',
					path: '/dashboard',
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
													label: 'Scan Receipt',
													variant: 'primary',
													target: { kind: 'action', action: 'scan_receipt' },
												},
											],
										},
									},
								],
							},
							{
								cells: [
									{ span: 12, block: { kind: 'metric', query: 'total_spent', measure: 'sum', title: 'Total Spent' } },
								],
							},
						],
					},
				},
			},
			actions: [
				{ name: 'scan_receipt', label: 'Scan Receipt', bulk: false, inputs: [] },
				{ name: 'test_action', label: 'Test Action', bulk: false, inputs: [] },
				{ name: 'close_expense', label: 'Approve', recordType: 'expense', bulk: false, inputs: [] },
				{ name: 'ai_only', label: 'AI Helper', bulk: false, inputs: [], ai: { expose: true } },
			],
		});
		expect(r.ok).toBe(false);
		expect(r.findings.map((f) => f.check).sort()).toEqual(['inert_view_actions', 'unplaced_action']);
		const unplaced = r.findings.find((f) => f.check === 'unplaced_action');
		expect(unplaced?.where).toContain('test_action');
		expect(unplaced?.fix).toContain('delete_function');
	});
});
