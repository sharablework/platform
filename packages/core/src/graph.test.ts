import type { PageDef } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { dependenciesOf } from './graph.ts';
import { Snapshot } from './snapshot.ts';

describe('dependenciesOf (page blocks)', () => {
	it('finds dependencies inside nested tabs, accordion, detail, callout, and actions blocks', () => {
		const page: PageDef = {
			id: 'pg_nested',
			name: 'ops_hub',
			label: 'Ops Hub',
			path: '/ops',
			kind: 'app',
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
											id: 'overview',
											label: 'Overview',
											blocks: [
												{ span: 6, block: { kind: 'view', view: 'deal_list' } },
												{ span: 6, block: { kind: 'detail', recordType: 'deal', param: 'deal_id' } },
											],
										},
										{
											id: 'metrics',
											label: 'Metrics',
											blocks: [
												{
													span: 6,
													block: {
														kind: 'metric',
														query: 'deal_total',
														measure: 'total',
														compare: { query: 'deal_prev', measure: 'total' },
													},
												},
												{
													span: 6,
													block: {
														kind: 'callout',
														content: 'Create a new deal',
														action: { label: 'New', target: { kind: 'create', recordType: 'company' } },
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
											id: 'quick',
											label: 'Quick actions',
											blocks: [
												{
													span: 12,
													block: {
														kind: 'actions',
														items: [
															{ label: 'Run sync', target: { kind: 'action', action: 'sync_crm' } },
															{ label: 'Go to list', target: { kind: 'view', view: 'task_list' } },
															{ label: 'Other page', target: { kind: 'page', page: 'settings_page' } },
														],
													},
												},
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

		const snap = new Snapshot([
			{
				id: page.id,
				kind: 'page',
				name: page.name,
				body: page as unknown as Record<string, unknown>,
				revision: 1,
				updatedAt: new Date(),
				updatedBy: 'member:m1',
			},
		]);

		const deps = dependenciesOf(snap, 'page', 'ops_hub');
		expect(deps).toEqual(
			expect.arrayContaining([
				'view:deal_list',
				'recordType:deal',
				'query:deal_total',
				'query:deal_prev',
				'recordType:company',
				'function:sync_crm',
				'view:task_list',
				'page:settings_page',
			]),
		);
	});
});
