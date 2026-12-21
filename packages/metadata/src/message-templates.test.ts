import { describe, expect, it } from 'vitest';
import { crmFixture, emptyApp } from './fixtures.ts';
import { type DefinitionContext, type ListViewDef, validateApp, validatePage } from './index.ts';

const fx = crmFixture();
const ctx: DefinitionContext = {
	table: (n) => (n === 'deal' ? fx.deal : n === 'company' ? fx.company : undefined),
	recordType: (n) => (n === 'deal' ? fx.recordTypes.deal : n === 'company' ? fx.recordTypes.company : undefined),
	view: (n) =>
		n === 'company_list'
			? ({
					id: 'vw_1',
					name: 'company_list',
					label: 'Companies',
					kind: 'list',
					recordType: 'company',
					modes: ['table'],
					defaultMode: 'table',
					columns: [{ field: 'name' }],
				} satisfies ListViewDef)
			: n === 'deal_list'
				? ({
						id: 'vw_2',
						name: 'deal_list',
						label: 'Deals',
						kind: 'list',
						recordType: 'deal',
						modes: ['table'],
						defaultMode: 'table',
						columns: [{ field: 'title' }],
					} satisfies ListViewDef)
				: undefined,
	tableNames: () => ['company', 'contact', 'deal'],
};

describe('declarative templates and page cross-filtering metadata', () => {
	it('validates clean app templates and catches unknown recordTypes, bad fields, or invalid Liquid', () => {
		const app = emptyApp({
			slug: 'crm',
			name: 'CRM',
			owner: 'mem_1',
			assets: ['company', 'deal'],
			templates: [
				{
					name: 'deal_receipt',
					label: 'Deal summary',
					kind: 'document',
					recordType: 'deal',
					subject: 'Summary for {{ title }}',
					body: 'Amount: {{ amount }}',
				},
			],
		});
		expect(validateApp(app, ctx)).toEqual([]);

		// Unknown recordType fails cleanly
		const badRt = validateApp(
			{
				...app,
				templates: [{ ...app.templates![0], recordType: 'nonexistent' }],
			},
			ctx,
		);
		expect(badRt[0]?.code).toBe('unknown_record_type');

		// Invalid Liquid syntax fails cleanly
		const badLiquid = validateApp(
			{
				...app,
				templates: [{ ...app.templates![0], body: 'Broken {{ unclosed' }],
			},
			ctx,
		);
		expect(badLiquid[0]?.code).toBe('invalid_template');
	});

	it('accepts selectParam on view blocks for master-detail cross-filtering', () => {
		const page = {
			id: 'pg_1',
			name: 'accounts_hub',
			label: 'Accounts hub',
			path: '/accounts-hub',
			kind: 'dashboard' as const,
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 5,
								block: { kind: 'view' as const, view: 'company_list', selectParam: 'company', title: 'Companies' },
							},
							{ span: 7, block: { kind: 'view' as const, view: 'deal_list', title: 'Deals' } },
						],
					},
				],
			},
		};
		expect(validatePage(page, ctx)).toEqual([]);
	});

	it('accepts selectParam on chart blocks and explicit options on page parameters', () => {
		const page = {
			id: 'pg_2',
			name: 'pipeline_board',
			label: 'Pipeline',
			path: '/pipeline',
			kind: 'dashboard' as const,
			parameters: [
				{
					name: 'stage',
					label: 'Stage',
					type: 'select' as const,
					field: 'stage',
					options: ['Lead', 'Proposal', 'Won'],
				},
			],
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 6,
								block: {
									kind: 'chart' as const,
									query: 'deals_by_stage',
									chart: 'donut' as const,
									x: 'stage',
									series: ['value'],
									selectParam: 'stage',
									title: 'Deals by stage',
								},
							},
						],
					},
				],
			},
		};
		const chartCtx: DefinitionContext = {
			...ctx,
			query: (n) =>
				n === 'deals_by_stage'
					? {
							id: 'qry_1',
							name: 'deals_by_stage',
							recordType: 'deal',
							groupBy: [{ field: 'stage' }],
							measures: [{ name: 'value', fn: 'count' }],
						}
					: undefined,
		};
		expect(validatePage(page, chartCtx)).toEqual([]);
	});
});
