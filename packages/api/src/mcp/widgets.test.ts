import type { AppRuntime, QueryResult, RecordOutput } from '@sharablework/core';
import {
	crmFixture,
	type PageDef,
	type ResolvedRecordType,
	type ResolvedView,
	resolveRecordType,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import {
	buildListDisplay,
	buildPageDisplay,
	buildRecordDisplay,
	collectPageQueries,
	pageBlocks,
	parsePageFilters,
	queryToSummaryWords,
} from './pages.ts';
import { formatMetricValue, formatWidgetCell, resolveQueryField, widgetTheme } from './theme.ts';
import { type WidgetName, widgetHtml, widgetUri } from './widgets.ts';

function makeCrmRuntime(): { runtime: AppRuntime; dealRt: ResolvedRecordType; companyRt: ResolvedRecordType } {
	const fx = crmFixture();
	// Add Negotiation stage + Logistics industry like the live CRM example
	const stageField = fx.deal.fields.find((f) => f.name === 'stage');
	if (stageField?.options) {
		stageField.options = [
			{ value: 'Lead', label: 'Lead' },
			{ value: 'Qualified', label: 'Qualified' },
			{ value: 'Proposal', label: 'Proposal' },
			{ value: 'Negotiation', label: 'Negotiation' },
			{ value: 'Won', label: 'Won' },
			{ value: 'Lost', label: 'Lost' },
		];
	}
	const industryField = fx.company.fields.find((f) => f.name === 'industry');
	if (industryField?.options) {
		industryField.options = [
			{ value: 'Software', label: 'Software' },
			{ value: 'Retail', label: 'Retail' },
			{ value: 'Manufacturing', label: 'Manufacturing' },
			{ value: 'Healthcare', label: 'Healthcare' },
			{ value: 'Logistics', label: 'Logistics' },
		];
	}
	const companyRt = resolveRecordType(fx.company, fx.recordTypes.company);
	const contactRt = resolveRecordType(fx.contact, fx.recordTypes.contact);
	const dealRt = resolveRecordType(fx.deal, fx.recordTypes.deal);

	const activeDealsView: ResolvedView = {
		recordType: dealRt,
		columns: ['title', 'company', 'stage', 'net_amount', 'close_date', 'owner']
			.map((n) => dealRt.fields.find((f) => f.name === n))
			.filter((f): f is NonNullable<typeof f> => Boolean(f)),
		view: {
			id: 'vw_activedeals',
			name: 'active_deals',
			label: 'Active deals',
			kind: 'list',
			recordType: 'deal',
			modes: ['table', 'board', 'cards'],
			defaultMode: 'table',
			columns: [
				{ field: 'title' },
				{ field: 'company' },
				{ field: 'stage' },
				{ field: 'net_amount' },
				{ field: 'close_date' },
				{ field: 'owner' },
			],
			userFilters: ['stage'],
			board: {
				groupField: 'stage',
				aggregate: { field: 'net_amount', fn: 'sum' },
			},
			totals: [{ field: 'net_amount', fn: 'sum' }],
			tabs: [
				{ label: 'Late stage', filter: { field: 'stage', op: 'in', value: ['Proposal', 'Negotiation'] } },
				{ label: 'Won', filter: { field: 'stage', op: 'eq', value: 'Won' } },
			],
			highlights: [{ when: { field: 'stage', op: 'eq', value: 'Won' }, color: 'green' }],
		},
	};

	const dealFormView: ResolvedView = {
		recordType: dealRt,
		columns: [],
		view: {
			id: 'vw_newdeal',
			name: 'new_deal',
			label: 'New deal',
			kind: 'form',
			recordType: 'deal',
			mode: 'create',
			sections: [
				{
					kind: 'fields',
					layout: {
						columns: 12,
						rows: [
							{
								cells: [
									{ field: 'title', span: 6 },
									{ field: 'amount', span: 6 },
								],
							},
						],
					},
				},
			],
		},
	};

	const runtime = {
		app: {
			id: 'app_crm00001',
			slug: 'crm',
			name: 'Team CRM',
			description: 'Track accounts, contacts, and deal stages.',
			navigation: [],
			theme: { personality: 'professional', accent: 'sharable' },
		},
		canBuild: true,
		roles: ['admin'],
		recordTypes: { company: companyRt, contact: contactRt, deal: dealRt },
		views: { active_deals: activeDealsView, new_deal: dealFormView },
		pages: {},
		members: [{ id: 'mem_1', displayName: 'Ada Lovelace' }],
		timeZone: 'UTC',
		environment: 'production',
		components: {
			pipeline_board: {
				label: 'Pipeline Board',
				description: 'Interactive board',
				code: '',
				hash: 'abc123',
				slots: ['page', 'mcpWidget'],
				capabilities: {},
			},
		},
	} as unknown as AppRuntime;
	return { runtime, dealRt, companyRt };
}

describe('MCP widgets', () => {
	it('produces valid, compact, CSP-safe self-contained HTML for every widget', () => {
		const names: WidgetName[] = ['record-list', 'record-detail', 'proposal-review', 'page'];
		for (const name of names) {
			const html = widgetHtml(name);
			expect(html).toContain('<!doctype html>');
			expect(html).toContain('ui/initialize');
			// Symmetrical outer margins on all four sides
			expect(html).toContain('padding:20px');
			// Keep well below ChatGPT widget cache limits (official MCP Apps client alone is ~600 KB)
			expect(html.length, name).toBeLessThan(name === 'page' ? 120_000 : 70_000);
			// Security: no raw innerHTML anywhere in widget scripts
			expect(html, name).not.toContain('innerHTML');
			// Zero external scripts/links (CSP connectDomains: [], resourceDomains: [])
			expect(html, name).not.toMatch(/<script[^>]+src=/i);
			expect(html, name).not.toMatch(/<link[^>]+href=/i);
			// Verify inline JavaScript parses with zero syntax errors
			const match = html.match(/<script>([\s\S]*?)<\/script>/);
			expect(match?.[1], `${name} script`).toBeTruthy();
			expect(() => new Function(match![1]), `${name} JS syntax`).not.toThrow();
			expect(widgetUri(name)).toMatch(new RegExp(`^ui://sharable/${name}\\.[0-9a-f]{12}\\.html$`));
		}
	});

	it('generates app theme tokens, chart series and chip colours matching Sharable themes', () => {
		const { runtime, dealRt } = makeCrmRuntime();
		const theme = widgetTheme(runtime);
		expect(theme.appName).toBe('Team CRM');
		expect(theme.badge.letter).toBe('T');
		expect(theme.light['--w-primary']).toMatch(/^#[0-9a-f]{6}$/);
		expect(theme.dark['--w-primary']).toMatch(/^#[0-9a-f]{6}$/);
		expect(theme.series.light).toHaveLength(10);
		expect(theme.series.light[0]).toBe('#2ccdf5'); // Golden Hour sky
		expect(theme.chips.light.green.dot).toMatch(/^#[0-9a-f]{6}$/);

		// Resolves both direct and joined fields (`company.industry`)
		expect(resolveQueryField(runtime, 'deal', 'net_amount')?.type).toBe('currency');
		expect(resolveQueryField(runtime, 'deal', 'company.industry')?.type).toBe('select');

		// Formats currency & select chips accurately
		const amountField = dealRt.fields.find((f) => f.name === 'net_amount')!;
		const stageField = dealRt.fields.find((f) => f.name === 'stage')!;
		expect(formatMetricValue(422150, amountField, undefined, { compact: true })).toBe('$422.2K');
		expect(formatMetricValue(422150, amountField, undefined, { compact: false })).toBe('$422,150');
		expect(formatMetricValue(39900, amountField, undefined, { compact: true })).toBe('$39,900');
		const stageCell = formatWidgetCell(stageField, 'Proposal');
		expect(stageCell.text).toBe('Proposal');
		expect(stageCell.segments?.[0]).toMatchObject({ presentation: 'badge', text: 'Proposal' });
		expect(stageCell.segments?.[0].color).toBeTruthy();
	});

	it('renders the CRM dashboard preserving layout, currency KPIs, exact chart series, stage order and embedded lists', async () => {
		const { runtime } = makeCrmRuntime();
		const salesPage: PageDef = {
			id: 'pg_sales001',
			name: 'sales',
			label: 'Sales',
			path: '/sales',
			kind: 'dashboard',
			parameters: [{ name: 'stage', label: 'Stage', type: 'select', field: 'stage' }],
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'markdown',
									content: '### Team CRM\nTrack accounts, contacts, and deal stages in one governed workspace.',
								},
							},
						],
					},
					{
						cells: [
							{
								span: 4,
								block: {
									kind: 'metric',
									query: 'pipeline_by_stage',
									measure: 'net_pipeline',
									title: 'Total net pipeline',
									target: 500_000,
								},
							},
							{
								span: 4,
								block: { kind: 'metric', query: 'pipeline_by_stage', measure: 'deals', title: 'Total deals' },
							},
							{ span: 4, block: { kind: 'metric', query: 'won_revenue', measure: 'won_total', title: 'Won revenue' } },
						],
					},
					{
						cells: [
							{
								span: 6,
								block: {
									kind: 'chart',
									query: 'pipeline_by_stage',
									chart: 'bar',
									x: 'stage',
									series: ['net_pipeline'],
									title: 'Net pipeline by stage',
									selectParam: 'stage',
								},
							},
							{
								span: 6,
								block: {
									kind: 'chart',
									query: 'pipeline_by_industry',
									chart: 'bar',
									x: 'company.industry',
									series: ['net_pipeline'],
									title: 'Net pipeline by industry',
								},
							},
						],
					},
					{
						cells: [{ span: 12, block: { kind: 'view', view: 'active_deals', title: 'Active deals' } }],
					},
				],
			},
		};
		runtime.pages.sales = salesPage;

		// Queries return `deals` (count) BEFORE `net_pipeline` (currency sum), sorted alphabetically by stage —
		// exactly the shape that previously caused MCP to plot counts (1, 1, 2) instead of $ net pipeline.
		const stageResult: QueryResult = {
			recordType: 'deal',
			columns: [
				{ name: 'stage', label: 'Stage', type: 'select', kind: 'group', field: 'stage' },
				{ name: 'deals', label: 'Count', type: 'number', kind: 'measure', fn: 'count' },
				{
					name: 'net_pipeline',
					label: 'Net pipeline',
					type: 'currency',
					kind: 'measure',
					fn: 'sum',
					field: 'net_amount',
				},
			],
			rows: [
				{ stage: 'Lead', deals: 1, net_pipeline: 45_000 },
				{ stage: 'Lost', deals: 1, net_pipeline: 28_000 },
				{ stage: 'Negotiation', deals: 1, net_pipeline: 95_000 },
				{ stage: 'Proposal', deals: 2, net_pipeline: 142_250 },
				{ stage: 'Qualified', deals: 1, net_pipeline: 72_000 },
				{ stage: 'Won', deals: 1, net_pipeline: 39_900 },
			],
			labels: {},
		};
		const industryResult: QueryResult = {
			recordType: 'deal',
			columns: [
				{ name: 'company.industry', label: 'Industry', type: 'select', kind: 'group', field: 'company.industry' },
				{ name: 'deals', label: 'Count', type: 'number', kind: 'measure', fn: 'count' },
				{
					name: 'net_pipeline',
					label: 'Net pipeline',
					type: 'currency',
					kind: 'measure',
					fn: 'sum',
					field: 'net_amount',
				},
			],
			rows: [
				{ 'company.industry': 'Healthcare', deals: 1, net_pipeline: 95_000 },
				{ 'company.industry': 'Logistics', deals: 1, net_pipeline: 75_000 },
				{ 'company.industry': 'Manufacturing', deals: 2, net_pipeline: 72_250 },
				{ 'company.industry': 'Retail', deals: 1, net_pipeline: 39_900 },
				{ 'company.industry': 'Software', deals: 2, net_pipeline: 140_000 },
			],
			labels: {},
		};
		const wonResult: QueryResult = {
			recordType: 'deal',
			columns: [
				{ name: 'won_total', label: 'Won revenue', type: 'currency', kind: 'measure', fn: 'sum', field: 'net_amount' },
			],
			rows: [{ won_total: 39_900 }],
			labels: {},
		};
		const sampleDeals: RecordOutput[] = [
			{
				id: 'rec_1',
				title: 'Northstar Renewal',
				company: { id: 'rec_c1', display: 'Northstar Health' },
				stage: 'Negotiation',
				net_amount: 95_000,
				close_date: '2026-03-15',
				owner: { id: 'mem_1', display: 'Ada Lovelace' },
			} as unknown as RecordOutput,
			{
				id: 'rec_2',
				title: 'Harbor POS Rollout',
				company: { id: 'rec_c2', display: 'Harbor Retail' },
				stage: 'Won',
				net_amount: 39_900,
				close_date: '2026-02-10',
				owner: { id: 'mem_1', display: 'Ada Lovelace' },
			} as unknown as RecordOutput,
		];

		const runQuery = async (q: string) => {
			if (q === 'pipeline_by_stage') return stageResult;
			if (q === 'pipeline_by_industry') return industryResult;
			if (q === 'won_revenue') return wonResult;
			throw new Error(`Unexpected query ${q}`);
		};

		const display = await buildPageDisplay(
			salesPage,
			runtime,
			{
				runQuery,
				listView: async () => ({ items: sampleDeals, total: 2 }),
			},
			{
				mode: 'preview',
				tool: { name: 'show_preview', baseArgs: { app: 'crm' } },
				links: { primary: 'https://app.example/w/acme/p/crm', primaryLabel: 'Open the preview' },
			},
		);

		// Layout preserved: 4 rows with exact spans
		expect(display.rows).toHaveLength(4);
		expect(display.rows[0].cells.map((c) => c.span)).toEqual([12]);
		expect(display.rows[1].cells.map((c) => c.span)).toEqual([4, 4, 4]);
		expect(display.rows[2].cells.map((c) => c.span)).toEqual([6, 6]);
		expect(display.rows[3].cells.map((c) => c.span)).toEqual([12]);

		// Row 0: Markdown block preserved
		expect(display.rows[0].cells[0].block).toMatchObject({ kind: 'markdown' });

		// Row 1: KPIs properly formatted with currency and target progress
		const [kpiPipeline, kpiDeals, kpiWon] = display.rows[1].cells.map((c) => c.block);
		expect(kpiPipeline).toMatchObject({
			kind: 'metric',
			formatted: '$422.2K',
			fullFormatted: '$422,150',
			goalPct: 84,
			targetFormatted: '$500K',
		});
		expect(kpiDeals).toMatchObject({ kind: 'metric', formatted: '7' });
		expect(kpiWon).toMatchObject({ kind: 'metric', formatted: '$39,900' });

		// Row 2: Charts use `block.series` (`net_pipeline` in USD, NOT `deals` count!), and Stage follows option order
		const stageChart = display.rows[2].cells[0].block;
		expect(stageChart.kind).toBe('chart');
		if (stageChart.kind === 'chart') {
			expect(stageChart.series).toEqual([
				{ key: 'net_pipeline', label: 'Net pipeline', format: 'currency', currency: 'USD' },
			]);
			expect(stageChart.rows.map((r) => r.x)).toEqual(['Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost']);
			expect(stageChart.rows.find((r) => r.x === 'Proposal')?.values).toEqual([142_250]);
			expect(stageChart.rows.find((r) => r.x === 'Won')?.formatted).toEqual(['$39,900']);
			expect(stageChart.selectParam).toBe('stage');
		}
		const industryChart = display.rows[2].cells[1].block;
		expect(industryChart.kind).toBe('chart');
		if (industryChart.kind === 'chart') {
			expect(industryChart.series[0]).toMatchObject({ key: 'net_pipeline', format: 'currency', currency: 'USD' });
			expect(industryChart.rows.find((r) => r.x === 'Software')?.formatted).toEqual(['$140,000']);
			expect(industryChart.rows.find((r) => r.x === 'Retail')?.formatted).toEqual(['$39,900']);
		}

		// Row 3: Embedded Active deals list carries real records, modes, tabs, quickFilters, board, highlights, totals & detail
		const listBlock = display.rows[3].cells[0].block;
		expect(listBlock.kind).toBe('view');
		if (listBlock.kind === 'view') {
			expect(listBlock.list.modes).toEqual(['table', 'board', 'cards']);
			expect(listBlock.list.items).toHaveLength(2);
			expect(listBlock.list.items[0].cells.net_amount.text).toBe('$95,000.00');
			expect(listBlock.list.items[1].highlightColor).toBe('green');
			expect(listBlock.list.tabs?.map((t) => `${t.label}:${t.count}`)).toEqual(['All:2', 'Late stage:1', 'Won:1']);
			expect(listBlock.list.quickFilters?.[0].field).toBe('stage');
			expect(listBlock.list.board?.groupField).toBe('stage');
			expect(listBlock.list.board?.aggregate).toMatchObject({ field: 'net_amount', fn: 'sum', format: 'currency' });
			expect(listBlock.list.totals?.net_amount.formatted).toBe('$134,900');
			expect(listBlock.list.items[0].detail.length).toBeGreaterThan(3);
		}

		// Page filter parameter options resolved with colors
		expect(display.parameters[0]).toMatchObject({ name: 'stage', label: 'Stage' });
		expect(display.parameters[0].options?.map((o) => o.value)).toEqual([
			'Lead',
			'Qualified',
			'Proposal',
			'Negotiation',
			'Won',
			'Lost',
		]);

		// Backward-compatible model-facing `pageBlocks` still matches expected kinds
		const modelBlocks = await pageBlocks(salesPage, runtime, async (q) =>
			queryToSummaryWords(await runQuery(q), runtime),
		);
		expect(modelBlocks.map((b) => b.kind)).toEqual([
			'text',
			'number',
			'number',
			'number',
			'bar chart',
			'bar chart',
			'list',
		]);
		expect(modelBlocks[1]).toEqual({ kind: 'number', title: 'Total net pipeline', value: 422_150 });
	});

	it('handles Wave 2 & Wave 3 blocks (pivot, callout, actions, tabs, accordion, detail, form, embed, image, component)', async () => {
		const { runtime, dealRt } = makeCrmRuntime();
		const richPage: PageDef = {
			id: 'pg_rich0001',
			name: 'ops',
			label: 'Ops',
			path: '/ops',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 6,
								block: {
									kind: 'callout',
									tone: 'warning',
									title: 'Quarter end',
									content: 'Close **all** negotiations by Friday.',
									action: { label: 'Open deals', variant: 'primary', target: { kind: 'view', view: 'active_deals' } },
								},
							},
							{
								span: 6,
								block: {
									kind: 'actions',
									title: 'Quick actions',
									items: [
										{ label: 'Go to Sales', variant: 'soft', target: { kind: 'page', page: 'sales' } },
										{ label: 'Docs', target: { kind: 'url', url: 'https://example.com/docs' } },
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
									kind: 'pivot',
									title: 'Pipeline matrix',
									query: 'pivot_q',
									rows: 'company.industry',
									columns: 'stage',
									measure: 'net_pipeline',
								},
							},
						],
					},
					{
						cells: [
							{
								span: 6,
								block: {
									kind: 'tabs',
									tabs: [
										{
											id: 'tab_a',
											label: 'Form',
											blocks: [{ span: 12, block: { kind: 'form', formView: 'new_deal', title: 'Add deal' } }],
										},
										{
											id: 'tab_b',
											label: 'Embed & Media',
											blocks: [
												{
													span: 6,
													block: { kind: 'embed', url: 'https://www.loom.com/embed/abc', title: 'Walkthrough' },
												},
												{ span: 6, block: { kind: 'image', file: 'f1.png', alt: 'Architecture' } },
											],
										},
									],
								},
							},
							{
								span: 6,
								block: {
									kind: 'accordion',
									items: [
										{
											id: 'acc_1',
											label: 'Inspector & Component',
											defaultOpen: true,
											blocks: [
												{
													span: 6,
													block: { kind: 'detail', recordType: 'deal', param: 'selected_deal', title: 'Deal detail' },
												},
												{ span: 6, block: { kind: 'component', component: 'pipeline_board', title: 'Custom board' } },
											],
										},
									],
								},
							},
						],
					},
				],
			},
		};

		expect(collectPageQueries(richPage).map((q) => q.query)).toEqual(['pivot_q']);

		const pivotQuery: QueryResult = {
			recordType: 'deal',
			columns: [
				{ name: 'company.industry', label: 'Industry', type: 'select', kind: 'group', field: 'company.industry' },
				{ name: 'stage', label: 'Stage', type: 'select', kind: 'group', field: 'stage' },
				{
					name: 'net_pipeline',
					label: 'Net pipeline',
					type: 'currency',
					kind: 'measure',
					fn: 'sum',
					field: 'net_amount',
				},
			],
			rows: [
				{ 'company.industry': 'Software', stage: 'Proposal', net_pipeline: 80_000 },
				{ 'company.industry': 'Software', stage: 'Won', net_pipeline: 60_000 },
				{ 'company.industry': 'Retail', stage: 'Won', net_pipeline: 39_900 },
			],
			labels: {},
		};

		const display = await buildPageDisplay(
			richPage,
			runtime,
			{
				runQuery: async () => pivotQuery,
				listView: async () => ({ items: [], total: 0 }),
			},
			{
				mode: 'live',
				tool: { name: 'show_page', baseArgs: {} },
				links: { primary: 'https://app.example/w/acme/a/crm', app: 'https://app.example/w/acme/a/crm' },
				allowInlineForms: true,
			},
		);

		expect(display.rows[0].cells[0].block).toMatchObject({ kind: 'callout', tone: 'warning', title: 'Quarter end' });
		expect(display.rows[0].cells[1].block).toMatchObject({ kind: 'actions', title: 'Quick actions' });

		const pivot = display.rows[1].cells[0].block;
		expect(pivot.kind).toBe('pivot');
		if (pivot.kind === 'pivot') {
			expect(pivot.rowKeys).toEqual(['Software', 'Retail']);
			expect(pivot.colKeys).toEqual(['Proposal', 'Won']);
			expect(pivot.rowTotals.Software).toBe('$140,000');
			expect(pivot.colTotals.Won).toBe('$99,900');
			expect(pivot.grandTotal).toBe('$179,900');
		}

		const tabs = display.rows[2].cells[0].block;
		expect(tabs.kind).toBe('tabs');
		if (tabs.kind === 'tabs') {
			expect(tabs.tabs[0].cells[0].block).toMatchObject({ kind: 'form', canSubmitInline: true, recordType: 'deal' });
			expect(tabs.tabs[1].cells[0].block).toMatchObject({ kind: 'embed', provider: 'Loom' });
			expect(tabs.tabs[1].cells[1].block).toMatchObject({ kind: 'image', alt: 'Architecture' });
		}

		const acc = display.rows[2].cells[1].block;
		expect(acc.kind).toBe('accordion');
		if (acc.kind === 'accordion') {
			expect(acc.items[0].cells[0].block).toMatchObject({ kind: 'detail', param: 'selected_deal', recordType: 'deal' });
			expect(acc.items[0].cells[1].block).toMatchObject({ kind: 'component', mcpTool: 'show_pipeline_board' });
		}

		// Record detail & standalone list display preserve backward compatibility + rich fields
		const rec: RecordOutput = {
			id: 'rec_d1',
			title: 'Enterprise Suite',
			stage: 'Proposal',
			amount: 50_000,
			net_amount: 45_000,
		} as unknown as RecordOutput;
		const recDisplay = buildRecordDisplay(dealRt, rec, runtime, {
			link: 'https://app.example/a/crm',
			includeTheme: true,
		});
		expect(recDisplay.title).toBe('Enterprise Suite');
		expect(recDisplay.fields.find((f) => f.label === 'Title')?.value).toBe('Enterprise Suite');
		expect(recDisplay.headerBadges?.[0].text).toBe('Proposal');
		expect(recDisplay.sections?.[0].fields.length).toBeGreaterThan(0);
		expect(recDisplay.theme?.appName).toBe('Team CRM');

		const listDisplay = buildListDisplay(dealRt, [rec], 1, runtime, { includeTheme: true });
		expect(listDisplay.items[0].title).toBe('Enterprise Suite');
		expect(listDisplay.theme?.appName).toBe('Team CRM');
	});

	it('builds Calendar, Timeline, Tree list modes and Record Lifecycle stage paths', () => {
		const { runtime, dealRt } = makeCrmRuntime();
		const rtWithLifecycle: ResolvedRecordType = {
			...dealRt,
			lifecycle: {
				field: 'stage',
				initial: 'Lead',
				terminal: ['Won', 'Lost'],
				transitions: [
					{ from: 'Lead', to: 'Qualified', label: 'Qualify' },
					{ from: 'Qualified', to: 'Proposal', label: 'Send proposal' },
					{ from: 'Proposal', to: 'Negotiation' },
					{ from: 'Negotiation', to: 'Won', approval: { roles: ['admin'] } },
				],
			},
		};
		const rec: RecordOutput = {
			id: 'rec_lc1',
			title: 'Global Rollout',
			stage: 'Negotiation',
			close_date: '2026-04-15',
		} as unknown as RecordOutput;
		const detail = buildRecordDisplay(rtWithLifecycle, rec, runtime, { includeTheme: true });
		expect(detail.lifecycle).toBeDefined();
		expect(detail.lifecycle?.current).toBe('Negotiation');
		expect(detail.lifecycle?.steps.find((s) => s.value === 'Lead')?.state).toBe('done');
		expect(detail.lifecycle?.steps.find((s) => s.value === 'Negotiation')?.state).toBe('current');
		expect(detail.lifecycle?.steps.find((s) => s.value === 'Won')).toMatchObject({
			state: 'terminal',
			requiresApproval: true,
		});

		const multiModeView: ResolvedView = {
			recordType: dealRt,
			columns: dealRt.fields.slice(0, 4),
			view: {
				id: 'vw_allmodes',
				name: 'all_modes',
				label: 'All modes',
				kind: 'list',
				recordType: 'deal',
				modes: ['table', 'cards', 'board', 'calendar', 'timeline', 'tree'],
				defaultMode: 'calendar',
				columns: [{ field: 'title' }, { field: 'stage' }, { field: 'close_date' }],
				calendar: { startField: 'close_date' },
				timeline: { startField: 'close_date', endField: 'close_date', groupField: 'stage' },
				tree: { parentField: 'company' },
			},
		};
		const list = buildListDisplay(
			dealRt,
			[
				{
					id: 'rec_p',
					title: 'Parent',
					stage: 'Proposal',
					close_date: '2026-04-10',
					company: null,
				} as unknown as RecordOutput,
				{
					id: 'rec_c',
					title: 'Child',
					stage: 'Proposal',
					close_date: '2026-04-18',
					company: { id: 'rec_p', display: 'Parent' },
				} as unknown as RecordOutput,
			],
			2,
			runtime,
			{ resolved: multiModeView },
		);
		expect(list.modes).toEqual(['table', 'cards', 'board', 'calendar', 'timeline', 'tree']);
		expect(list.defaultMode).toBe('calendar');
		expect(list.calendar).toEqual({ startField: 'close_date' });
		expect(list.timeline).toEqual({ startField: 'close_date', endField: 'close_date', groupField: 'stage' });
		expect(list.tree).toEqual({ parentField: 'company' });
		expect(list.items[1].raw.__parentId).toBe('rec_p');
	});

	it('parses page filter parameters and cross-filter selectParams accurately', () => {
		const page: PageDef = {
			id: 'pg_flt0001',
			name: 'f',
			label: 'F',
			path: '/f',
			kind: 'dashboard',
			parameters: [
				{ name: 'stage', label: 'Stage', type: 'select', field: 'stage' },
				{ name: 'amount', label: 'Amount', type: 'currency', field: 'amount' },
				{ name: 'closed', label: 'Closed', type: 'boolean', field: 'is_closed' },
				{ name: 'owner', label: 'Owner', type: 'reference', field: 'owner' },
				{ name: 'close_date', label: 'Close date', type: 'date', field: 'close_date' },
			],
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'chart',
									query: 'q',
									chart: 'bar',
									x: 'industry',
									series: ['n'],
									selectParam: 'industry',
								},
							},
						],
					},
				],
			},
		};
		const conds = parsePageFilters(page, {
			stage: 'Won',
			amount: '10000..50000',
			closed: 'yes',
			owner: 'me',
			close_date: 'last30',
			industry: 'Software',
		});
		expect(conds).toEqual([
			{ field: 'stage', op: 'eq', value: 'Won' },
			{ field: 'amount', op: 'between', value: [10000, 50000] },
			{ field: 'is_closed', op: 'eq', value: true },
			{ field: 'owner', op: 'eq', value: { context: 'currentUser' } },
			{ field: 'close_date', op: 'lastDays', value: 30 },
			{ field: 'industry', op: 'eq', value: 'Software' },
		]);
	});
});
