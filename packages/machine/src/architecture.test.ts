import type { Machine, MachineActivity, TrailDetail, TrailSummary } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import {
	blockFloor,
	buildArchitecture,
	dependenciesOfArch,
	isWriteTrail,
	neighboursOfArch,
	resolveArchNode,
	resolveHotspotTarget,
	transactionPath,
} from './architecture.ts';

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
		expect(arch.floors.map((f) => f.id)).toEqual(['screens', 'engine', 'vaults', 'external']);
		expect(arch.floors[0].sides).toEqual([]);
		expect(arch.nodesById['surface:api']).toBeUndefined();
		expect(arch.nodesById['surface:mcp']).toBeUndefined();
		expect(arch.floors[2].sides).toEqual([]);
		expect(arch.floors[3].nodes.map((n) => n.id)).toEqual(['connection:salesforce']);
		expect(arch.nodesById['connection:salesforce']?.floor).toBe('external');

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

	it('omits Floor 4 when an app has no external connections', () => {
		const nativeOnly: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'storage' ? { ...l, blocks: l.blocks.filter((b) => b.kind !== 'connection') } : l,
			),
			wires: SAMPLE.wires.filter((w) => !w.to.startsWith('connection:')),
		};
		const arch = buildArchitecture(nativeOnly, undefined, undefined, 'page:dashboard');
		expect(arch.floors.map((f) => f.id)).toEqual(['screens', 'engine', 'vaults']);
	});

	it('normalizes live write-through trails so flow passes Floor 1 → Floor 2 → Floor 3 → Floor 4 (External)', () => {
		const liveApp: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'types'
					? {
							...l,
							blocks: [
								{
									ref: 'recordType:opportunity',
									layer: 'types',
									kind: 'dataType',
									label: 'Opportunities',
									sub: '46 fields',
									summary: [],
								},
							],
						}
					: l.id === 'tables'
						? {
								...l,
								blocks: [
									{
										ref: 'table:opportunity',
										layer: 'tables',
										kind: 'table',
										label: 'Opportunities',
										sub: 'Live · 46 columns',
										summary: [],
									},
								],
							}
						: l.id === 'views'
							? {
									...l,
									blocks: [
										{
											ref: 'view:opp_list',
											layer: 'views',
											kind: 'list',
											label: 'Opportunities',
											sub: 'Table',
											summary: [],
										},
									],
								}
							: l,
			),
			wires: [
				{ from: 'view:opp_list', to: 'recordType:opportunity' },
				{ from: 'recordType:opportunity', to: 'table:opportunity' },
				{ from: 'table:opportunity', to: 'connection:salesforce' },
			],
		};
		const arch = buildArchitecture(liveApp, undefined, undefined, 'view:opp_list');
		const now = new Date().toISOString();
		// Matches real backend writeThrough() ordering where `connection:salesforce` is traced before `table:opportunity`.
		const liveTrail: TrailDetail = {
			id: 'trl_sf',
			app: 'crm',
			at: now,
			surface: 'surface:web',
			channel: 'ui',
			principal: 'm1',
			recordType: 'opportunity',
			recordId: 'o1',
			recordTitle: 'Kasasa',
			operation: 'update',
			outcome: 'ok',
			stoppedAt: null,
			durationMs: 120,
			summary: 'Updated Kasasa',
			recordCount: null,
			steps: [
				{
					seq: 0,
					at: now,
					ms: 0,
					block: 'view:opp_list',
					layer: 'views',
					kind: 'view',
					outcome: 'ok',
					title: 'Opportunities',
					detail: null,
				},
				{
					seq: 1,
					at: now,
					ms: 110,
					block: 'connection:salesforce',
					layer: 'storage',
					kind: 'connector',
					outcome: 'ok',
					title: "Written to Opportunities's system",
					detail: { object: 'Opportunity' },
				},
				{
					seq: 2,
					at: now,
					ms: 1,
					block: 'table:opportunity',
					layer: 'tables',
					kind: 'table',
					outcome: 'ok',
					title: '1 column changed',
					detail: { changed: ['Stage'] },
				},
			],
		};

		const hops = transactionPath(arch, liveTrail);
		expect(hops.map((h) => h.floor)).toEqual(['screens', 'engine', 'vaults', 'external']);
		expect(hops.map((h) => h.nodeId)).toEqual([
			'view:opp_list',
			'recordType:opportunity',
			'table:opportunity',
			'connection:salesforce',
		]);
		expect(hops[1].fromNodeId).toBe('view:opp_list');
		expect(hops[2].fromNodeId).toBe('recordType:opportunity');
		expect(hops[3].fromNodeId).toBe('table:opportunity');

		// Even if a write fails at Salesforce before `traceWrite` logs `table:opportunity`, it still routes through Floor 3.
		const stoppedTrail: TrailDetail = {
			...liveTrail,
			id: 'trl_sf_stop',
			outcome: 'stopped',
			stoppedAt: 'connection:salesforce',
			steps: [
				liveTrail.steps[0],
				{ ...liveTrail.steps[1], outcome: 'stopped', title: 'Salesforce rejected the update' },
			],
		};
		const stoppedHops = transactionPath(arch, stoppedTrail);
		expect(stoppedHops.map((h) => h.floor)).toEqual(['screens', 'engine', 'vaults', 'external']);
		expect(stoppedHops.map((h) => h.nodeId)).toEqual([
			'view:opp_list',
			'recordType:opportunity',
			'table:opportunity',
			'connection:salesforce',
		]);
		expect(stoppedHops[3].fromNodeId).toBe('table:opportunity');
	});

	it('places data flows on Floor 3 (Data Storage) with shared, usedBy, warnings, and source/output pipes', () => {
		const withFlow: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'tables'
					? {
							...l,
							blocks: [
								...l.blocks,
								{
									ref: 'table:deal_summary',
									layer: 'tables',
									kind: 'table',
									label: 'Deal summaries',
									sub: 'Data flow output · 2 columns',
									summary: [],
								},
								{
									ref: 'pipeline:deal_summary_flow',
									layer: 'tables',
									kind: 'dataFlow',
									label: 'Deal summary',
									sub: 'Data flow · 1 step',
									shared: true,
									usedBy: ['Executive Dashboard'],
									warnings: ['Last run failed: timeout'],
									summary: [
										{ label: 'Reads', value: 'Deals' },
										{ label: 'Makes', value: 'Deal summaries' },
									],
								},
							],
						}
					: l,
			),
			wires: [
				...SAMPLE.wires,
				{ from: 'table:deal_summary', to: 'pipeline:deal_summary_flow' },
				{ from: 'pipeline:deal_summary_flow', to: 'table:deal' },
			],
		};

		const arch = buildArchitecture(withFlow, undefined, undefined, 'page:dashboard');
		const vaults = arch.floors.find((f) => f.id === 'vaults')!;
		expect(vaults.name).toBe('Data Storage');
		const flow = vaults.nodes.find((n) => n.id === 'pipeline:deal_summary_flow');
		expect(flow).toMatchObject({
			kind: 'dataFlow',
			floor: 'vaults',
			label: 'Deal summary',
			shared: true,
			usedBy: ['Executive Dashboard'],
			warnings: ['Last run failed: timeout'],
		});
		expect(arch.pipes).toContainEqual(
			expect.objectContaining({ from: 'table:deal_summary', to: 'pipeline:deal_summary_flow' }),
		);
		expect(arch.pipes).toContainEqual(
			expect.objectContaining({ from: 'pipeline:deal_summary_flow', to: 'table:deal' }),
		);
	});

	it('resolves Floor 1 button hotspots to their Floor 2 actions and falls through self-referencing form buttons', () => {
		const withAction: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'logic'
					? {
							...l,
							blocks: [
								{
									ref: 'function:scan_receipt',
									layer: 'logic',
									kind: 'action',
									label: 'Scan Receipt',
									sub: 'A screen flow (2 screens) · 1 step',
									summary: [],
								},
							],
						}
					: l,
			),
		};

		const arch = buildArchitecture(withAction, undefined, undefined, 'page:dashboard');
		expect(resolveHotspotTarget(arch, 'function:scan_receipt')).toBe('function:scan_receipt');
		expect(resolveHotspotTarget(arch, 'view:deal_list')).toBe('view:deal_list');
		expect(resolveHotspotTarget(arch, 'function:nonexistent')).toBeUndefined();

		// When the active screen itself is targeted (e.g. a submit button on that screen), resolve to its Floor 2 engine node.
		const formArch = buildArchitecture(withAction, undefined, undefined, 'view:deal_list');
		expect(resolveHotspotTarget(formArch, 'view:deal_list')).toBe('rule:deal:0');
	});

	it('maps every machine block layer and kind to its architectural floor', () => {
		expect(blockFloor({ layer: 'surfaces', kind: 'surface' })).toBe('screens');
		expect(blockFloor({ layer: 'surfaces', kind: 'form' })).toBe('screens');
		expect(blockFloor({ layer: 'views', kind: 'page' })).toBe('screens');
		expect(blockFloor({ layer: 'views', kind: 'list' })).toBe('screens');
		expect(blockFloor({ layer: 'logic', kind: 'action' })).toBe('engine');
		expect(blockFloor({ layer: 'logic', kind: 'automation' })).toBe('engine');
		expect(blockFloor({ layer: 'logic', kind: 'endpoint' })).toBe('engine');
		expect(blockFloor({ layer: 'logic', kind: 'component' })).toBe('engine');
		expect(blockFloor({ layer: 'types', kind: 'dataType' })).toBe('engine');
		expect(blockFloor({ layer: 'types', kind: 'dataRule' })).toBe('engine');
		expect(blockFloor({ layer: 'tables', kind: 'table' })).toBe('vaults');
		expect(blockFloor({ layer: 'tables', kind: 'dataFlow' })).toBe('vaults');
		expect(blockFloor({ layer: 'storage', kind: 'storage' })).toBe('vaults');
		expect(blockFloor({ layer: 'storage', kind: 'connection' })).toBe('external');
	});

	it('projects full up/sideways/down dependency graphs for Floor 2 and Floor 3 blocks, including Floor 1 button hotspots and unrendered queries', () => {
		const rich: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'logic'
					? {
							...l,
							blocks: [
								{
									ref: 'function:close_deal',
									layer: 'logic',
									kind: 'action',
									label: 'Close Deal',
									sub: 'A button',
									summary: [],
								},
								{
									ref: 'function:deal_hook',
									layer: 'logic',
									kind: 'automation',
									label: 'Notify Sales',
									sub: 'When something happens',
									summary: [],
								},
							],
						}
					: l.id === 'types'
						? {
								...l,
								blocks: [
									...l.blocks,
									{
										ref: 'policy:pii',
										layer: 'types',
										kind: 'dataRule',
										label: 'Data rule',
										sub: 'Masks PII',
										summary: [],
									},
								],
							}
						: l.id === 'tables'
							? {
									...l,
									blocks: [
										...l.blocks,
										{
											ref: 'table:deal_summary',
											layer: 'tables',
											kind: 'table',
											label: 'Deal summaries',
											sub: 'Data flow output',
											summary: [],
										},
										{
											ref: 'pipeline:deal_summary_flow',
											layer: 'tables',
											kind: 'dataFlow',
											label: 'Deal summary flow',
											sub: 'Data flow · 1 step',
											summary: [],
										},
									],
								}
							: l,
			),
			wires: [
				...SAMPLE.wires,
				{ from: 'page:dashboard', to: 'function:close_deal' },
				{ from: 'function:close_deal', to: 'recordType:deal' },
				{ from: 'recordType:deal', to: 'function:deal_hook' },
				{ from: 'policy:pii', to: 'recordType:deal' },
				{ from: 'table:deal_summary', to: 'pipeline:deal_summary_flow' },
				{ from: 'pipeline:deal_summary_flow', to: 'table:deal' },
			],
		};

		const arch = buildArchitecture(rich, undefined, undefined, 'page:dashboard');
		const hotspots = [{ id: 'function:close_deal:0', blockRef: 'function:close_deal', focus: 'action' }];

		// 1. Floor 2 action: up to exact Floor 1 button hotspot, sideways to rules/formulas/workflows, down to table + external system.
		const actionDeps = dependenciesOfArch(arch, 'function:close_deal', hotspots);
		expect(actionDeps.hotspotIds).toEqual(['function:close_deal:0']);
		expect(actionDeps.edges).toContainEqual({
			from: 'function:close_deal',
			to: 'page:dashboard',
			toHotspotId: 'function:close_deal:0',
			direction: 'up',
			hop: 'direct',
		});
		// Should NOT emit a duplicate generic edge to page:dashboard when matched to an exact button hotspot.
		expect(
			actionDeps.edges.some((e) => e.from === 'function:close_deal' && e.to === 'page:dashboard' && !e.toHotspotId),
		).toBe(false);
		expect(actionDeps.edges).toContainEqual({
			from: 'function:close_deal',
			to: 'rule:deal:0',
			direction: 'sideways',
			hop: 'direct',
		});
		expect(actionDeps.edges).toContainEqual({
			from: 'function:close_deal',
			to: 'formula:deal:net',
			direction: 'sideways',
			hop: 'direct',
		});
		// Transitive sideways workflow + downward storage deduplicated across sibling parts of recordType:deal.
		const downToTable = actionDeps.edges.filter((e) => e.to === 'table:deal');
		expect(downToTable).toHaveLength(1);
		expect(downToTable[0]).toMatchObject({ direction: 'down', hop: 'transitive' });
		expect(actionDeps.edges).toContainEqual({
			from: 'table:deal',
			to: 'connection:salesforce',
			direction: 'down',
			hop: 'transitive',
		});
		expect(actionDeps.edges.some((e) => e.to === 'function:deal_hook' && e.direction === 'sideways')).toBe(true);
		// Focusing Floor 2 action does not spill sideways across Floor 3 data flows.
		expect(actionDeps.relatedById['pipeline:deal_summary_flow']).toBeUndefined();

		// 2. Floor 2 validation rule: bridges unrendered query:pipeline up to page:dashboard, sideways to action/policy/hook, down to table.
		const ruleDeps = dependenciesOfArch(arch, 'rule:deal:0', hotspots);
		expect(ruleDeps.edges).toContainEqual({
			from: 'rule:deal:0',
			to: 'page:dashboard',
			direction: 'up',
			hop: 'direct',
		});
		expect(ruleDeps.edges).toContainEqual({
			from: 'rule:deal:0',
			to: 'view:deal_list',
			direction: 'up',
			hop: 'direct',
		});
		expect(ruleDeps.edges.some((e) => e.to === 'query:pipeline')).toBe(false);
		expect(ruleDeps.relatedById['function:close_deal']).toBe('sideways');
		expect(ruleDeps.relatedById['policy:pii']).toBe('sideways');
		expect(ruleDeps.relatedById['function:deal_hook']).toBe('sideways');
		expect(ruleDeps.relatedById['table:deal']).toBe('down');
		expect(ruleDeps.relatedById['connection:salesforce']).toBe('down');

		// 3. Floor 3 table: up to Floor 2 parts + Floor 1 screens/hotspots (deduplicated), sideways to data flow, down to Floor 4 connection.
		const tableDeps = dependenciesOfArch(arch, 'table:deal', hotspots);
		expect(tableDeps.edges).toContainEqual({
			from: 'table:deal',
			to: 'rule:deal:0',
			direction: 'up',
			hop: 'direct',
		});
		expect(tableDeps.edges).toContainEqual({
			from: 'table:deal',
			to: 'formula:deal:net',
			direction: 'up',
			hop: 'direct',
		});
		expect(tableDeps.edges).toContainEqual({
			from: 'table:deal',
			to: 'pipeline:deal_summary_flow',
			direction: 'sideways',
			hop: 'direct',
		});
		expect(tableDeps.edges).toContainEqual({
			from: 'table:deal',
			to: 'connection:salesforce',
			direction: 'down',
			hop: 'direct',
		});
		// Only one representative Floor 2 part of recordType:deal expands to Floor 1 screens (N + M, not N × M).
		const viewEdges = tableDeps.edges.filter((e) => e.to === 'view:deal_list');
		expect(viewEdges).toHaveLength(1);
		expect(tableDeps.hotspotIds).toContain('function:close_deal:0');
		expect(tableDeps.relatedById['page:dashboard']).toBe('up');
		expect(tableDeps.relatedById['table:deal_summary']).toBe('sideways');
	});

	it('handles cyclic Floor 2 wires safely without infinite recursion', () => {
		const cyclic: Machine = {
			...SAMPLE,
			layers: SAMPLE.layers.map((l) =>
				l.id === 'logic'
					? {
							...l,
							blocks: [
								{
									ref: 'function:sync_deal',
									layer: 'logic',
									kind: 'automation',
									label: 'Sync Deal',
									sub: 'When something happens',
									summary: [],
								},
							],
						}
					: l,
			),
			wires: [
				...SAMPLE.wires,
				{ from: 'recordType:deal', to: 'function:sync_deal' },
				{ from: 'function:sync_deal', to: 'recordType:deal' },
			],
		};
		const arch = buildArchitecture(cyclic, undefined, undefined, 'page:dashboard');
		const deps = dependenciesOfArch(arch, 'function:sync_deal');
		expect(deps.relatedById['rule:deal:0']).toBe('sideways');
		expect(deps.relatedById['table:deal']).toBe('down');
	});
});
