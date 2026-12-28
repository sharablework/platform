/**
 * The machine (§7.11): an app drawn from its definitions as layers of building blocks, with the wires between them.
 * Block names are the record trails' (§12.9), so what passed through each block can be laid on it. Pure.
 */

import type { Machine, MachineBlock, MachineLayer, MachinePart } from '@sharablework/metadata';
import {
	type AppDef,
	type Channel,
	describeLifecycle,
	describeWorkflowSteps,
	type FunctionDef,
	type PolicySet,
	type ResolvedField,
	type ShapeRule,
	shapeFields,
	shapeRuleWords,
	type TableDef,
	type ViewDef,
	type WorkflowStep,
} from '@sharablework/metadata';
import { ownsFunction } from './functions/actions.ts';
import { appRecordTypes } from './records/access.ts';
import type { Snapshot } from './snapshot.ts';
import { LAYERS, type TrailLayer } from './trails/trail.ts';

export type { Machine, MachineBlock, MachineLayer };

const LAYER_WORDS: Record<TrailLayer, { name: string; caption: string }> = {
	surfaces: { name: 'Surfaces', caption: 'Who reaches it' },
	views: { name: 'Views & pages', caption: 'How people see it' },
	logic: { name: 'Logic', caption: 'What runs by itself' },
	types: { name: 'Data types & rules', caption: 'How data is used' },
	tables: { name: 'Tables', caption: 'What data exists' },
	storage: { name: 'Storage', caption: 'Where data lives' },
};

const AUDIENCE_WORDS: Record<string, string> = {
	private: 'Only me',
	members: 'Specific people',
	workspace: 'Everyone in the workspace',
	authenticated: 'Signed-in people',
	public: 'Anyone with the link',
};

const CHANNELS: Channel[] = ['ui', 'api', 'mcp', 'ai', 'export', 'function'];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function buildMachine(snap: Snapshot, app: AppDef, policies: PolicySet): Machine {
	const blocks: MachineBlock[] = [];
	const wires: { from: string; to: string }[] = [];
	const add = (b: MachineBlock) => {
		if (!blocks.some((x) => x.ref === b.ref)) blocks.push(b);
	};
	const wire = (from: string, to: string) => {
		if (from !== to && !wires.some((w) => w.from === from && w.to === to)) wires.push({ from, to });
	};
	const isShared = (kind: string, name: string) => snap.meta.get(`${kind}:${name}`)?.scope === 'workspace';
	const otherApps = (rtName: string) =>
		[...snap.apps.values()].filter((a) => a.id !== app.id && appRecordTypes(a).has(rtName)).map((a) => a.name);
	const otherAppsForTable = (tableName: string) =>
		[...snap.apps.values()]
			.filter((a) => {
				if (a.id === app.id) return false;
				for (const rtName of appRecordTypes(a)) {
					if (snap.recordType(rtName)?.table === tableName) return true;
				}
				return false;
			})
			.map((a) => a.name);
	const otherAppsForPipeline = (plName: string, outTable: string) =>
		[...snap.apps.values()]
			.filter((a) => {
				if (a.id === app.id) return false;
				const key = `pipeline:${plName}`;
				if (a.assets.includes(key) || a.uses.some((u) => u.asset === key)) return true;
				for (const rtName of appRecordTypes(a)) {
					if (snap.recordType(rtName)?.table === outTable) return true;
				}
				return false;
			})
			.map((a) => a.name);

	// Data types, and the tables and storage under them.
	const rtNames = [...appRecordTypes(app)].filter((n) => snap.storedRecordTypes.has(n));
	const tables = new Map<string, TableDef>();
	for (const name of rtNames) {
		const rt = snap.recordType(name);
		if (!rt) continue;
		const table = snap.table(rt.table);
		const derived = (f: { formula?: string; lookup?: unknown; rollup?: unknown }) =>
			Boolean(f.formula || f.lookup || f.rollup);
		const derivedDetail = (f: TableDef['fields'][number]) =>
			f.formula
				? f.formula
				: f.lookup
					? `Lookup ${f.lookup.reference}.${f.lookup.field}`
					: f.rollup
						? `Rollup ${f.rollup.fn}(${f.rollup.table}${f.rollup.field ? `.${f.rollup.field}` : ''}) via ${f.rollup.via}`
						: undefined;
		const formulas = table?.fields.filter(derived).length ?? 0;
		const lifecycleSummary = rt.lifecycle ? describeLifecycle(rt.lifecycle) : [];
		const rules = (rt.validations?.length ?? 0) + lifecycleSummary.length;
		const usedBy = otherApps(name);
		const parts: MachinePart[] = [
			...(rt.validations ?? []).map((v, idx) => ({
				id: `rule:${name}:${idx}`,
				kind: 'rule' as const,
				label: v.message,
				detail: v.rule,
				...(v.fields?.length ? { fields: v.fields } : {}),
			})),
			...lifecycleSummary.map((text, idx) => ({
				id: `lifecycle:${name}:${idx}`,
				kind: 'rule' as const,
				label: text,
				detail: `Lifecycle on ${rt.lifecycle!.field}`,
				fields: [rt.lifecycle!.field],
			})),
			...(table?.fields.filter(derived).map((f) => ({
				id: `formula:${name}:${f.name}`,
				kind: 'formula' as const,
				label: f.label,
				detail: derivedDetail(f),
				fields: [f.name],
			})) ?? []),
		];
		add({
			ref: `recordType:${name}`,
			layer: 'types',
			kind: 'dataType',
			label: rt.pluralLabel,
			sub:
				[rules ? plural(rules, 'rule') : '', formulas ? plural(formulas, 'formula') : ''].filter(Boolean).join(' · ') ||
				plural(rt.fields.length, 'field'),
			shared: isShared('recordType', name),
			...(usedBy.length ? { usedBy } : {}),
			...(parts.length ? { parts } : {}),
			summary: [
				...(rt.validations ?? []).map((v) => ({ label: 'Rule', value: v.message })),
				...lifecycleSummary.map((text) => ({ label: 'Lifecycle', value: text })),
				...(table?.fields.filter(derived).map((f) => ({ label: 'Worked out', value: f.label })) ?? []),
				{ label: 'Who can add', value: rt.operations.create ? 'Anyone with access' : 'Nobody here' },
				{ label: 'Who can delete', value: rt.operations.delete ? 'Anyone with access' : 'Nobody here' },
				...(rt.hooks?.length
					? [
							{
								label: 'Runs',
								value: rt.hooks.map((h) => snap.functions.get(h.function)?.label ?? h.function).join(', '),
							},
						]
					: []),
			],
		});
		if (!table) continue;
		tables.set(table.name, table);
		wire(`recordType:${name}`, `table:${table.name}`);
		for (const h of rt.hooks ?? []) wire(`recordType:${name}`, `function:${h.function}`);
	}
	for (const table of tables.values()) {
		const sensitive = table.fields.filter(
			(f) => f.classification && f.classification.level !== 'internal' && f.classification.level !== 'public',
		);
		const tableUsedBy = otherAppsForTable(table.name);
		add({
			ref: `table:${table.name}`,
			layer: 'tables',
			kind: 'table',
			label: table.pluralLabel,
			sub:
				table.storage === 'native'
					? table.pipeline
						? `Data flow output · ${plural(table.fields.length, 'column')}`
						: plural(table.fields.length, 'column')
					: `${table.storage === 'live' ? 'Live' : 'Copied'} · ${plural(table.fields.length, 'column')}`,
			shared: isShared('table', table.name),
			...(tableUsedBy.length ? { usedBy: tableUsedBy } : {}),
			summary: [
				{ label: 'Columns', value: String(table.fields.length) },
				{
					label: 'Kept',
					value:
						table.storage === 'native'
							? table.pipeline
								? `Built by data flow "${snap.pipelines.get(table.pipeline)?.label ?? table.pipeline}"`
								: 'In Sharable'
							: table.storage === 'live'
								? 'In its system, read live'
								: 'Copied from its system',
				},
				...(sensitive.length ? [{ label: 'Sensitive', value: sensitive.map((f) => f.label).join(', ') }] : []),
			],
		});
		if (table.storage !== 'live') wire(`table:${table.name}`, 'storage:native');
		if (table.connection) {
			const conn = table.connection.connection;
			add({
				ref: `connection:${conn}`,
				layer: 'storage',
				kind: 'connection',
				label: conn,
				sub: 'Connected system',
				summary: [{ label: 'Tables from it', value: table.pluralLabel }],
			});
			wire(`table:${table.name}`, `connection:${conn}`);
		}
	}
	if ([...tables.values()].some((t) => t.storage !== 'live'))
		add({
			ref: 'storage:native',
			layer: 'storage',
			kind: 'storage',
			label: 'Sharable storage',
			sub: plural([...tables.values()].filter((t) => t.storage !== 'live').length, 'table'),
			summary: [
				{ label: 'History', value: 'Every change kept' },
				{ label: 'Deleted rows', value: 'Restorable for 90 days' },
			],
		});
	// Data flows owned by or used by this app, or feeding one of its tables.
	for (const pl of snap.pipelines.values()) {
		const out = pl.output;
		const plKey = `pipeline:${pl.name}`;
		const meta = snap.meta.get(plKey);
		const inApp =
			app.assets.includes(plKey) ||
			app.uses.some((u) => u.asset === plKey) ||
			meta?.scope === app.id ||
			(Boolean(out) && tables.has(out));
		if (!inApp) continue;
		const plUsedBy = otherAppsForPipeline(pl.name, out);
		const sourceLabels = pl.sources.map((s) => snap.table(s.table)?.pluralLabel ?? s.table);
		const stepCount = pl.steps?.length ?? 0;
		const refreshParts = [
			(pl.refresh?.afterSources ?? true) ? 'After sources change' : '',
			pl.refresh?.schedule ? `Scheduled (${pl.refresh.schedule.cron})` : '',
		].filter(Boolean);
		const isComms = pl.kind === 'communications';
		const matchTargets = (pl.steps ?? [])
			.filter((st): st is Extract<(typeof pl.steps)[number], { step: 'matchRecords' }> => st.step === 'matchRecords')
			.map((st) => snap.table(st.targetTable)?.pluralLabel ?? st.targetTable);
		add({
			ref: plKey,
			layer: 'tables',
			kind: 'dataFlow',
			label: pl.label || pl.name,
			sub: isComms
				? stepCount
					? `Communications flow · ${plural(stepCount, 'step')}`
					: 'Communications flow'
				: stepCount
					? `Data flow · ${plural(stepCount, 'step')}`
					: 'Data flow',
			shared: isShared('pipeline', pl.name),
			...(plUsedBy.length ? { usedBy: plUsedBy } : {}),
			summary: [
				{ label: 'Reads', value: sourceLabels.join(', ') },
				{ label: 'Makes', value: snap.table(out)?.pluralLabel ?? out },
				...(matchTargets.length ? [{ label: 'Attached to', value: matchTargets.join(', ') }] : []),
				...(stepCount ? [{ label: 'Steps', value: plural(stepCount, 'step') }] : []),
				{ label: 'Runs', value: refreshParts.length ? refreshParts.join(' · ') : 'Manual' },
			],
		});
		// Dependent → dependency direction so sidebar "Uses" shows source tables & code steps, and "Used by" shows the output table.
		if (out && tables.has(out)) wire(`table:${out}`, plKey);
		for (const s of pl.sources) {
			if (tables.has(s.table)) wire(plKey, `table:${s.table}`);
		}
		for (const st of pl.steps ?? []) {
			if (st.step === 'function' && snap.functions.has(st.function)) wire(plKey, `function:${st.function}`);
			if (st.step === 'matchRecords' && tables.has(st.targetTable)) wire(plKey, `table:${st.targetTable}`);
		}
	}

	// Data rules that shape any of these tables' fields, on any channel.
	for (const policy of policies.policies) {
		const touched: string[] = [];
		for (const table of tables.values()) {
			const fields = table.fields as unknown as Parameters<typeof shapeFields>[1];
			const hit = CHANNELS.some((channel) =>
				['member', 'external'].some((who) => {
					const s = shapeFields({ ...policies, policies: [policy] }, fields, {
						channel,
						principal: {
							appRoles: [],
							workspaceRole: who === 'member' ? 'member' : undefined,
							external: who === 'external',
						},
						operation: 'read',
					});
					return s.excluded.length > 0 || Object.keys(s.masks).length > 0;
				}),
			);
			if (hit) touched.push(table.name);
		}
		if (!touched.length) continue;
		const words = policy.rule ? shapeRuleWords(policy.rule as ShapeRule) : (policy.description ?? 'A custom data rule');
		add({
			ref: `policy:${policy.id}`,
			layer: 'types',
			kind: 'dataRule',
			label: 'Data rule',
			sub: words.length > 48 ? `${words.slice(0, 46)}…` : words,
			shared: true,
			summary: [
				{ label: 'Rule', value: words },
				{ label: 'Set by', value: 'Workspace admins, for every app' },
			],
		});
		for (const t of touched)
			for (const rt of rtNames) if (snap.recordType(rt)?.table === t) wire(`policy:${policy.id}`, `recordType:${rt}`);
	}

	// Logic: the app's own code.
	const labelOf = (n: string) => snap.recordType(n)?.pluralLabel ?? n;
	const ownedFunctions: FunctionDef[] = [];
	for (const fn of snap.functions.values()) {
		if (!ownsFunction(snap, app, fn.name)) continue;
		ownedFunctions.push(fn);
		const t = fn.trigger;
		const kind: MachineBlock['kind'] = t.kind === 'action' ? 'action' : t.kind === 'http' ? 'endpoint' : 'automation';
		const when =
			t.kind === 'action'
				? fn.screens?.length
					? `A screen flow (${fn.screens.length} screens)`
					: 'A button'
				: t.kind === 'schedule'
					? 'On a schedule'
					: t.kind === 'event'
						? 'When something happens'
						: t.kind === 'http'
							? 'A web address'
							: t.kind === 'hook'
								? 'Before or after saving'
								: t.kind === 'pipelineStep'
									? 'In a data flow'
									: 'When run';
		const stepSummary = fn.steps?.length ? describeWorkflowSteps(fn.steps, labelOf) : undefined;
		const screenEntries: { label: string; value: string }[] = [];
		let midFlowStepCount = 0;
		for (const [idx, s] of (fn.screens ?? []).entries()) {
			screenEntries.push({
				label: `Screen ${idx + 1}`,
				value: `${s.title}${s.branches?.length ? ` (${s.branches.length} conditional branch${s.branches.length === 1 ? '' : 'es'})` : ''}`,
			});
			if (s.steps?.length) {
				const midSteps = describeWorkflowSteps(s.steps, labelOf);
				midFlowStepCount += midSteps.length;
				for (const ms of midSteps) {
					screenEntries.push({ label: `After Screen ${idx + 1}`, value: ms });
				}
			}
		}
		const submitStepCount = stepSummary?.length ?? 0;
		const totalSteps = midFlowStepCount + submitStepCount;
		const sub =
			midFlowStepCount > 0
				? `${when} · ${plural(totalSteps, 'step')} (${midFlowStepCount} mid-flow, ${submitStepCount} on submit)`
				: stepSummary
					? `${when} · ${plural(stepSummary.length, 'step')}`
					: when;
		add({
			ref: `function:${fn.name}`,
			layer: 'logic',
			kind,
			label: t.kind === 'action' ? t.label : fn.label,
			sub,
			shared: isShared('function', fn.name),
			summary: [
				{ label: 'Runs', value: when },
				...screenEntries,
				...(stepSummary
					? stepSummary.map((s, idx) => ({
							label: fn.screens?.length ? 'On submit' : `Step ${idx + 1}`,
							value: s,
						}))
					: []),
				...(fn.capabilities.data
					? [
							{
								label: 'May use',
								value: Object.keys(fn.capabilities.data)
									.map((n) => snap.recordType(n)?.pluralLabel ?? n)
									.join(', '),
							},
						]
					: []),
				...(fn.capabilities.network?.length ? [{ label: 'Reaches', value: fn.capabilities.network.join(', ') }] : []),
				...(fn.longRunning ? [{ label: 'Runs up to', value: `${fn.longRunning.minutes} minutes` }] : []),
			],
		});
		for (const rt of Object.keys(fn.capabilities.data ?? {}))
			if (rtNames.includes(rt)) wire(`function:${fn.name}`, `recordType:${rt}`);
		if (t.kind === 'action' && t.recordType && rtNames.includes(t.recordType))
			wire(`function:${fn.name}`, `recordType:${t.recordType}`);
		if (t.kind === 'event') {
			for (const rt of t.recordTypes ?? []) {
				if (rtNames.includes(rt)) wire(`recordType:${rt}`, `function:${fn.name}`);
			}
		}
		const stepRecordTypes = new Set<string>();
		collectWorkflowRecordTypes(fn.steps, stepRecordTypes);
		for (const scr of fn.screens ?? []) collectWorkflowRecordTypes(scr.steps, stepRecordTypes);
		for (const rt of stepRecordTypes) {
			if (rtNames.includes(rt)) wire(`function:${fn.name}`, `recordType:${rt}`);
		}
	}
	const placedActions = new Set<string>();
	const wireAction = (from: string, actionName: string) => {
		if (!blocks.some((x) => x.ref === `function:${actionName}`)) return;
		wire(from, `function:${actionName}`);
		placedActions.add(actionName);
	};
	for (const c of snap.components.values()) {
		const scope = snap.meta.get(`component:${c.name}`)?.scope;
		if (!app.assets.includes(`component:${c.name}`) && scope !== app.id) continue;
		add({
			ref: `component:${c.name}`,
			layer: 'logic',
			kind: 'component',
			label: c.label,
			sub: 'Custom block',
			summary: [{ label: 'Shows in', value: (c as { slots?: string[] }).slots?.join(', ') ?? 'pages' }],
		});
		const capActions = (c as { capabilities?: { actions?: string[] } }).capabilities?.actions ?? [];
		for (const act of capActions) wireAction(`component:${c.name}`, act);
	}

	// Views of these data types, and the app's pages.
	for (const name of snap.storedViews.keys()) {
		const view = snap.view(name) as ViewDef | undefined;
		if (!view || !rtNames.includes(view.recordType)) continue;
		const scope = snap.meta.get(`view:${name}`)?.scope;
		if (scope && scope !== 'workspace' && scope !== app.id) continue;
		const kind = view.kind === 'list' ? 'list' : view.kind === 'detail' ? 'detail' : 'formView';
		add({
			ref: `view:${name}`,
			layer: 'views',
			kind,
			label: view.label,
			sub:
				view.kind === 'list'
					? view.modes
							.map(
								(m) =>
									({
										table: 'Table',
										cards: 'Cards',
										board: 'Board',
										calendar: 'Calendar',
										timeline: 'Timeline',
										tree: 'Tree',
										feed: 'Activity feed',
									})[m],
							)
							.join(' · ')
					: view.kind === 'detail'
						? 'Record page'
						: 'Form',
			shared: scope === 'workspace',
			summary:
				view.kind === 'list'
					? [
							{ label: 'Shows as', value: view.modes.join(', ') },
							{ label: 'Columns', value: String(view.columns.length) },
							...(view.highlights?.length ? [{ label: 'Colour rules', value: String(view.highlights.length) }] : []),
						]
					: [{ label: 'Sections', value: String(view.sections.length) }],
		});
		wire(`view:${name}`, `recordType:${view.recordType}`);
		if (view.kind === 'list') {
			for (const h of view.headerActions ?? []) wireAction(`view:${name}`, h.action);
			for (const a of [...(view.rowActions ?? []), ...(view.bulkActions ?? [])]) {
				if ('action' in a && a.action) wireAction(`view:${name}`, a.action);
			}
		} else if (view.kind === 'detail') {
			for (const a of view.header?.actions ?? []) {
				if ('action' in a && a.action) wireAction(`view:${name}`, a.action);
			}
		}
	}
	const pageNames = new Set([
		...app.assets.filter((a) => a.startsWith('page:')).map((a) => a.slice(5)),
		...navTargets(app.navigation, 'page'),
	]);
	for (const name of pageNames) {
		const page = snap.page(name);
		if (!page) continue;
		const cells = page.layout.rows.flatMap((r) => r.cells);
		add({
			ref: `page:${name}`,
			layer: 'views',
			kind: 'page',
			label: page.label,
			sub: page.kind === 'dashboard' ? 'Dashboard' : page.kind === 'site' ? 'Web page' : 'Page',
			summary: [{ label: 'Blocks', value: String(cells.filter((c) => c.block).length) }],
		});
		const allPageBlocks = cells.flatMap((c) => {
			if (!c.block) return [];
			if (c.block.kind === 'tabs') return c.block.tabs.flatMap((t) => t.blocks.map((x) => x.block));
			if (c.block.kind === 'accordion') return c.block.items.flatMap((it) => it.blocks.map((x) => x.block));
			return [c.block];
		});
		for (const b of allPageBlocks) {
			if (b.kind === 'view') wire(`page:${name}`, `view:${b.view}`);
			if (b.kind === 'form') wire(`page:${name}`, `view:${b.formView}`);
			if (b.kind === 'detail') wire(`page:${name}`, `recordType:${b.recordType}`);
			if (b.kind === 'component' && blocks.some((x) => x.ref === `component:${b.component}`))
				wire(`page:${name}`, `component:${b.component}`);
			if (b.kind === 'actions') {
				for (const item of b.items) {
					if (item.target.kind === 'action') wireAction(`page:${name}`, item.target.action);
				}
			}
			if (b.kind === 'callout' && b.action?.target.kind === 'action') {
				wireAction(`page:${name}`, b.action.target.action);
			}
			if (b.kind === 'metric' || b.kind === 'chart' || b.kind === 'table' || b.kind === 'pivot') {
				const q = snap.query(b.query);
				if (q && rtNames.includes(q.recordType)) {
					const rtLabel = snap.recordType(q.recordType)?.pluralLabel ?? q.recordType;
					const measureWords = q.measures.map((m) => (m.field ? `${m.fn}(${m.field})` : m.fn)).join(', ');
					add({
						ref: `query:${q.name}`,
						layer: 'views',
						kind: 'query',
						label: b.title || q.name.replace(/_/g, ' '),
						sub: `Summary of ${rtLabel}`,
						summary: [
							{ label: 'Data type', value: rtLabel },
							{ label: 'Computes', value: measureWords || 'count' },
							...(q.groupBy?.length ? [{ label: 'Grouped by', value: q.groupBy.map((g) => g.field).join(', ') }] : []),
						],
					});
					wire(`page:${name}`, `query:${q.name}`);
					wire(`query:${q.name}`, `recordType:${q.recordType}`);
				}
			}
		}
	}

	// Flag standalone actions that have no button wired on Floor 1 so orphaned Floor 2 buttons are immediately visible.
	for (const fn of ownedFunctions) {
		if (fn.trigger.kind !== 'action' || fn.trigger.recordType || fn.trigger.ai?.expose) continue;
		if (placedActions.has(fn.name)) continue;
		const blk = blocks.find((b) => b.ref === `function:${fn.name}`);
		if (blk) {
			blk.warnings = [
				...(blk.warnings ?? []),
				'Not linked to any button on Floor 1 — place it on a page or list toolbar, or remove it.',
			];
		}
	}

	// Surfaces: who reaches the app, and how.
	const audience = AUDIENCE_WORDS[app.audience.kind] ?? app.audience.kind;
	add({
		ref: 'surface:web',
		layer: 'surfaces',
		kind: 'surface',
		label: 'Web app',
		sub: audience,
		summary: [
			{ label: 'Who', value: audience },
			...(app.roles.length ? [{ label: 'Roles', value: app.roles.map((r) => r.label).join(', ') }] : []),
		],
	});
	for (const v of navTargets(app.navigation, 'view')) wire('surface:web', `view:${v}`);
	for (const p of pageNames) {
		const page = snap.page(p);
		if (page?.audience) {
			const who = AUDIENCE_WORDS[page.audience.kind] ?? page.audience.kind;
			add({
				ref: `surface:form:${p}`,
				layer: 'surfaces',
				kind: 'form',
				label: page.label,
				sub: who,
				summary: [
					{ label: 'Who', value: who },
					{ label: 'Can', value: 'Send the form, nothing else' },
				],
			});
			wire(`surface:form:${p}`, `page:${p}`);
		} else wire('surface:web', `page:${p}`);
	}
	if (app.api.enabled) {
		add({
			ref: 'surface:api',
			layer: 'surfaces',
			kind: 'surface',
			label: 'Data API',
			sub: AUDIENCE_WORDS[app.api.audience?.kind ?? app.audience.kind] ?? 'Programs',
			summary: [{ label: 'For', value: 'Programs, with keys or a sign-in' }],
		});
		for (const rt of rtNames) wire('surface:api', `recordType:${rt}`);
	}
	if (app.mcp.enabled) {
		add({
			ref: 'surface:mcp',
			layer: 'surfaces',
			kind: 'surface',
			label: 'AI assistants',
			sub: 'Claude and others',
			summary: [
				{ label: 'Who', value: AUDIENCE_WORDS[app.mcp.audience?.kind ?? app.audience.kind] ?? audience },
				{ label: 'Changes', value: 'Confirmed by the person when the app asks' },
			],
		});
		for (const rt of rtNames) if (snap.recordType(rt)?.ai?.expose) wire('surface:mcp', `recordType:${rt}`);
	}

	const layers = [...LAYERS].reverse().map((id) => ({
		id,
		...LAYER_WORDS[id],
		blocks: blocks.filter((b) => b.layer === id),
	}));
	return { app: { slug: app.slug, name: app.name }, layers, wires, blockCount: blocks.length };
}

function collectWorkflowRecordTypes(steps: WorkflowStep[] | undefined, out: Set<string>) {
	if (!steps?.length) return;
	for (const s of steps) {
		if (
			s.step === 'createRecord' ||
			s.step === 'updateRecord' ||
			s.step === 'deleteRecord' ||
			s.step === 'findRecords'
		) {
			out.add(s.recordType);
		} else if (s.step === 'forEach') {
			collectWorkflowRecordTypes(s.steps, out);
		} else if (s.step === 'if') {
			collectWorkflowRecordTypes(s.do, out);
			collectWorkflowRecordTypes(s.otherwise, out);
		}
	}
}

function navTargets(items: AppDef['navigation'], kind: 'view' | 'page'): string[] {
	return items.flatMap((i) =>
		i.kind === 'group'
			? navTargets(i.items, kind)
			: i.kind === kind
				? [kind === 'view' ? (i as { view: string }).view : (i as { page: string }).page]
				: [],
	);
}

export type { ResolvedField };
