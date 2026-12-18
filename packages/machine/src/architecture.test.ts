import type { Machine, MachineActivity, TrailDetail, TrailSummary } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { buildArchitecture, isWriteTrail, neighboursOfArch, resolveArchNode, transactionPath } from './architecture.ts';

const SAMPLE: Machine = {
	app: { slug: 'crm', name: 'CRM' },
	blockCount: 9,
	layers: [
		{
			id: 'surfaces',
			name: 'Surfaces',
			caption: 'Who reaches it',
			blocks: [
				{ ref: 'surface:web', layer: 'surfaces', kind: 'surface', label: 'Web app', sub: 'Workspace', summary: [] },
				{ ref: 'surface:api', layer: 'surfaces', kind: 'surface', label: 'Data API', sub: 'Workspace', summary: [] },
				{ ref: 'surface:mcp', layer: 'surfaces', kind: 'surface', label: 'AI assistants', sub: 'Claude', summary: [] },
			],
		},
		{
			id: 'views',
			name: 'Views & pages',
			caption: 'How people see it',
			blocks: [
				{ ref: 'page:dashboard', layer: 'views', kind: 'page', label: 'CRM Dashboard', sub: 'Dashboard', summary: [] },
				{ ref: 'view:deal_list', layer: 'views', kind: 'list', label: 'Deals', sub: 'Table', summary: [] },
				{ ref: 'query:pipeline', layer: 'views', kind: 'query', label: 'Open Pipeline', sub: 'Summary', summary: [] },
			],
		},
		{ id: 'logic', name: 'Logic', caption: 'What runs by itself', blocks: [] },
		{
			id: 'types',
			name: 'Data types & rules',
			caption: 'How data is used',
			blocks: [
				{
					ref: 'recordType:deal',
					layer: 'types',
					kind: 'dataType',
					label: 'Deals',
					sub: '1 rule · 1 formula',
					shared: true,
					usedBy: ['Forecast'],
					parts: [
						{
							id: 'rule:deal:0',
							kind: 'rule',
							label: 'Say why the deal was lost.',
							detail: '!((stage == "Lost") && isEmpty(loss_reason))',
							fields: ['loss_reason'],
						},
						{
							id: 'formula:deal:net',
							kind: 'formula',
							label: 'Net amount',
							detail: 'amount * (1.0 - discount / 100.0)',
							fields: ['net'],
						},
					],
					summary: [{ label: 'Rule', value: 'Say why the deal was lost.' }],
				},
			],
		},
		{
			id: 'tables',
			name: 'Tables',
			caption: 'What data exists',
			blocks: [{ ref: 'table:deal', layer: 'tables', kind: 'table', label: 'Deals', sub: '9 columns', summary: [] }],
		},
		{
			id: 'storage',
			name: 'Storage',
			caption: 'Where data lives',
			blocks: [
				{
					ref: 'storage:native',
					layer: 'storage',
					kind: 'storage',
					label: 'Sharable storage',
					sub: '1 table',
					summary: [],
				},
				{
					ref: 'connection:salesforce',
					layer: 'storage',
					kind: 'connection',
					label: 'salesforce',
					sub: 'Connected',
					summary: [],
				},
			],
		},
	],
	wires: [
		{ from: 'surface:web', to: 'page:dashboard' },
		{ from: 'surface:api', to: 'recordType:deal' },
		{ from: 'surface:mcp', to: 'recordType:deal' },
		{ from: 'page:dashboard', to: 'view:deal_list' },
		{ from: 'page:dashboard', to: 'query:pipeline' },
		{ from: 'view:deal_list', to: 'recordType:deal' },
		{ from: 'query:pipeline', to: 'recordType:deal' },
		{ from: 'recordType:deal', to: 'table:deal' },
		{ from: 'table:deal', to: 'storage:native' },
		{ from: 'table:deal', to: 'connection:salesforce' },
	],
};

describe('3-floor architectural projection', () => {
	it('omits Data API & AI assistants side ports so pipes drop cleanly vertically', () => {
		const activity: MachineActivity = {
			window: 'day',
			blocks: {
				'view:deal_list': { passed: 12, stopped: 0 },
				'recordType:deal': { passed: 12, stopped: 2 },
				'table:deal': { passed: 12, stopped: 0 },
			},
		};
		const trails: TrailSummary[] = [
			{
				id: 'trl_1',
				at: new Date().toISOString(),
				surface: 'web',
				channel: 'ui',
				principal: 'm1',
				recordType: 'deal',
				recordId: 'r1',
				recordTitle: 'Acme Renewal',
				operation: 'update',
				outcome: 'stopped',
				stoppedAt: 'recordType:deal',
				durationMs: 6,
				summary: 'Say why the deal was lost.',
				recordCount: null,
			},
		];

		const arch = buildArchitecture(SAMPLE, activity, trails, 'page:dashboard');
		expect(arch.floors.map((f) => f.id)).toEqual(['screens', 'engine', 'vaults']);
		expect(arch.floors[0].sides).toEqual([]);
		expect(arch.nodesById['surface:api']).toBeUndefined();
		expect(arch.nodesById['surface:mcp']).toBeUndefined();
		expect(arch.floors[2].sides.map((n) => n.id)).toEqual(['connection:salesforce']);

		const rule = arch.nodesById['rule:deal:0'];
		expect(rule.stopped).toBe(2);
		expect(neighboursOfArch(arch, 'rule:deal:0').downstream.map((n) => n.id)).toEqual(['table:deal']);
		expect(resolveArchNode(arch, 'recordType:deal')).toBe('rule:deal:0');
	});

	it('maps a write trail into ordered playable hops across Floors 1 → 2 → 3', () => {
		const arch = buildArchitecture(SAMPLE, undefined, undefined, 'page:dashboard');
		const now = new Date().toISOString();
		const detail: TrailDetail = {
			id: 'trl_play',
			app: 'crm',
			at: now,
			surface: 'surface:web',
			channel: 'ui',
			principal: 'm1',
			recordType: 'deal',
			recordId: 'r1',
			recordTitle: 'Acme Renewal',
			operation: 'update',
			outcome: 'ok',
			stoppedAt: null,
			durationMs: 14,
			summary: 'Updated Acme Renewal',
			recordCount: null,
			steps: [
				{
					seq: 0,
					at: now,
					ms: 0,
					block: 'surface:web',
					layer: 'surfaces',
					kind: 'surface',
					outcome: 'ok',
					title: 'Web app',
					detail: null,
				},
				{
					seq: 1,
					at: now,
					ms: 1,
					block: 'view:deal_list',
					layer: 'views',
					kind: 'view',
					outcome: 'ok',
					title: 'Deals',
					detail: null,
				},
				{
					seq: 2,
					at: now,
					ms: 2,
					block: 'recordType:deal',
					layer: 'types',
					kind: 'formula',
					outcome: 'ok',
					title: 'Net amount = 50000',
					detail: { field: 'net', value: 50000 },
				},
				{
					seq: 3,
					at: now,
					ms: 2,
					block: 'recordType:deal',
					layer: 'types',
					kind: 'rule',
					outcome: 'ok',
					title: 'Say why the deal was lost.',
					detail: { rule: 'validations[0]', passed: true, field: 'loss_reason', value: null },
				},
				{
					seq: 4,
					at: now,
					ms: 6,
					block: 'table:deal',
					layer: 'tables',
					kind: 'table',
					outcome: 'ok',
					title: '1 column changed',
					detail: { changed: ['Amount'] },
				},
				{
					seq: 5,
					at: now,
					ms: 3,
					block: 'storage:native',
					layer: 'storage',
					kind: 'storage',
					outcome: 'ok',
					title: 'Stored, version 2',
					detail: { version: 2 },
				},
			],
		};

		const hops = transactionPath(arch, detail);
		expect(hops.map((h) => h.nodeId)).toEqual([
			'view:deal_list',
			'formula:deal:net',
			'rule:deal:0',
			'table:deal',
			'table:deal',
		]);
		expect(hops[1].fromNodeId).toBe('view:deal_list');
		expect(hops[3].fromNodeId).toBe('rule:deal:0');
		expect(hops[4].fromNodeId).toBeUndefined();
		expect(isWriteTrail({ operation: 'create' })).toBe(true);
		expect(isWriteTrail({ operation: 'list' })).toBe(false);
		expect(isWriteTrail({ operation: 'get' })).toBe(false);
	});

	it('routes writes on rule-free data types cleanly through Floor 2 (Engine Room) to Floor 3 (Vault)', () => {
		const simple: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'types'
					? {
							...l,
							blocks: [
								{
									ref: 'recordType:company',
									layer: 'types',
									kind: 'dataType',
									label: 'Accounts',
									sub: '3 fields',
									summary: [],
								},
							],
						}
					: l.id === 'tables'
						? {
								...l,
								blocks: [
									{
										ref: 'table:company',
										layer: 'tables',
										kind: 'table',
										label: 'Companies',
										sub: '3 columns',
										summary: [],
									},
								],
							}
						: l.id === 'views'
							? {
									...l,
									blocks: [
										{
											ref: 'view:company_form',
											layer: 'views',
											kind: 'formView',
											label: 'Company',
											sub: 'Form',
											summary: [],
										},
									],
								}
							: l,
			),
			wires: [
				{ from: 'view:company_form', to: 'recordType:company' },
				{ from: 'recordType:company', to: 'table:company' },
			],
		};
		const arch = buildArchitecture(simple, undefined, undefined, 'view:company_form');
		const now = new Date().toISOString();
		const trail: TrailDetail = {
			id: 'trl_co',
			app: 'crm',
			at: now,
			surface: 'surface:web',
			channel: 'ui',
			principal: 'm1',
			recordType: 'company',
			recordId: 'c1',
			recordTitle: 'Bessemer',
			operation: 'create',
			outcome: 'ok',
			stoppedAt: null,
			durationMs: 12,
			summary: 'Added Bessemer',
			recordCount: null,
			steps: [
				{
					seq: 0,
					at: now,
					ms: 0,
					block: 'view:company_form',
					layer: 'views',
					kind: 'view',
					outcome: 'ok',
					title: 'Company',
					detail: null,
				},
				{
					seq: 1,
					at: now,
					ms: 8,
					block: 'table:company',
					layer: 'tables',
					kind: 'table',
					outcome: 'ok',
					title: 'Row added to Companies',
					detail: null,
				},
				{
					seq: 2,
					at: now,
					ms: 2,
					block: 'storage:native',
					layer: 'storage',
					kind: 'storage',
					outcome: 'ok',
					title: 'Stored, version 1',
					detail: { version: 1 },
				},
			],
		};
		const hops = transactionPath(arch, trail);
		expect(hops.map((h) => h.floor)).toEqual(['screens', 'engine', 'vaults', 'vaults']);
		expect(hops.map((h) => h.nodeId)).toEqual([
			'view:company_form',
			'recordType:company',
			'table:company',
			'table:company',
		]);
		expect(hops[1].fromNodeId).toBe('view:company_form');
		expect(hops[2].fromNodeId).toBe('recordType:company');
	});
});
