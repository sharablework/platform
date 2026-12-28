/**
 * The asset graph over a snapshot (§8.9, §8.11): what each definition depends on, which definitions an app owns
 * (its app-local closure), and which shared assets it reaches.
 *
 * Asset references are `kind:name` (e.g. `recordType:deal`, `table:deal`): tables and data types often share a name.
 * A bare name means a data type, as in Phase 1 app definitions.
 */
import {
	type AppDef,
	type Block,
	type DefinitionKind,
	MEMBER_TARGET,
	type NavItem,
	type PageActionTarget,
	ProblemError,
	type WorkflowStep,
} from '@sharablework/metadata';
import type { Snapshot } from './snapshot.ts';

export type AssetKey = `${DefinitionKind}:${string}`;

export function assetKey(kind: DefinitionKind, name: string): AssetKey {
	return `${kind}:${name}`;
}

export function parseAssetRef(ref: string): { kind: DefinitionKind; name: string; key: AssetKey } {
	const i = ref.indexOf(':');
	const kind = (i > 0 ? ref.slice(0, i) : 'recordType') as DefinitionKind;
	const name = i > 0 ? ref.slice(i + 1) : ref;
	if (!['table', 'recordType', 'view', 'query', 'page', 'function', 'component', 'pipeline'].includes(kind))
		throw new ProblemError(
			'validation',
			`'${ref}' is not an asset. Use table:, recordType:, view:, query:, page:, function:, component: or pipeline:.`,
		);
	return { kind, name, key: assetKey(kind, name) };
}

/** Order in which kinds are prepared and validated: dependencies first. */
export const KIND_ORDER: DefinitionKind[] = [
	'component',
	'table',
	'recordType',
	'query',
	'view',
	'page',
	'function',
	'pipeline',
	'app',
];

function stepRecordTypes(steps: WorkflowStep[] | undefined, out: Set<AssetKey>): void {
	for (const s of steps ?? []) {
		if (
			s.step === 'updateRecord' ||
			s.step === 'createRecord' ||
			s.step === 'deleteRecord' ||
			s.step === 'findRecords'
		) {
			out.add(assetKey('recordType', s.recordType));
		} else if (s.step === 'forEach') {
			stepRecordTypes(s.steps, out);
		} else if (s.step === 'if') {
			stepRecordTypes(s.do, out);
			stepRecordTypes(s.otherwise, out);
		}
	}
}

function pageActionDeps(target: PageActionTarget | undefined, out: Set<AssetKey>): void {
	if (!target) return;
	if (target.kind === 'view') out.add(assetKey('view', target.view));
	else if (target.kind === 'page') out.add(assetKey('page', target.page));
	else if (target.kind === 'create') out.add(assetKey('recordType', target.recordType));
	else if (target.kind === 'action') out.add(assetKey('function', target.action));
}

function pageBlockDeps(b: Block | undefined, out: Set<AssetKey>): void {
	if (!b) return;
	if ('query' in b) out.add(assetKey('query', b.query));
	if (b.kind === 'metric' && b.compare) out.add(assetKey('query', b.compare.query));
	if (b.kind === 'view') out.add(assetKey('view', b.view));
	if (b.kind === 'form') out.add(assetKey('view', b.formView));
	if (b.kind === 'component') out.add(assetKey('component', b.component));
	if (b.kind === 'detail') out.add(assetKey('recordType', b.recordType));
	if (b.kind === 'callout') pageActionDeps(b.action?.target, out);
	if (b.kind === 'actions') {
		for (const item of b.items) pageActionDeps(item.target, out);
	}
	if (b.kind === 'tabs') {
		for (const tab of b.tabs) {
			for (const cell of tab.blocks) pageBlockDeps(cell.block, out);
		}
	}
	if (b.kind === 'accordion') {
		for (const item of b.items) {
			for (const cell of item.blocks) pageBlockDeps(cell.block, out);
		}
	}
}

/** Direct dependencies of one definition (authored form). */
export function dependenciesOf(snap: Snapshot, kind: DefinitionKind, name: string): AssetKey[] {
	const out = new Set<AssetKey>();
	if (kind === 'table') {
		const t = snap.table(name);
		for (const f of t?.fields ?? []) {
			for (const target of f.reference?.targets ?? [])
				if (target !== MEMBER_TARGET && target !== name) out.add(assetKey('table', target));
			if (f.rollup && f.rollup.table !== name) out.add(assetKey('table', f.rollup.table));
		}
	} else if (kind === 'recordType') {
		const rt = snap.recordType(name);
		if (rt) out.add(assetKey('table', rt.table));
		// Render functions and editors its fields use.
		for (const f of rt?.fields ?? []) {
			if (f.component?.display) out.add(assetKey('component', f.component.display));
			if (f.component?.edit) out.add(assetKey('component', f.component.edit));
		}
		for (const h of rt?.hooks ?? []) out.add(assetKey('function', h.function));
	} else if (kind === 'view') {
		const v = snap.view(name);
		if (v) {
			out.add(assetKey('recordType', v.recordType));
			if (v.kind === 'list') {
				if (v.open?.detailView) out.add(assetKey('view', v.open.detailView));
				if (v.open?.formView) out.add(assetKey('view', v.open.formView));
				for (const c of v.columns) if (c.renderer) out.add(assetKey('component', c.renderer));
			} else {
				for (const s of v.sections) {
					if (s.kind === 'related') {
						out.add(assetKey('recordType', s.recordType));
						if (s.listView) out.add(assetKey('view', s.listView));
					}
					if (s.kind === 'component') out.add(assetKey('component', s.component));
				}
			}
		}
	} else if (kind === 'query') {
		const q = snap.query(name);
		if (q) {
			out.add(assetKey('recordType', q.recordType));
			const table = snap.tableOfRecordType(q.recordType);
			for (const j of q.joins ?? []) {
				const refField = table?.fields.find((f) => f.name === j.via);
				for (const target of refField?.reference?.targets ?? []) {
					if (target !== MEMBER_TARGET && target !== table?.name) out.add(assetKey('table', target));
				}
			}
		}
	} else if (kind === 'page') {
		// A page needs the summaries, views, actions, and nested tab/accordion blocks it shows.
		for (const row of snap.page(name)?.layout.rows ?? []) {
			for (const cell of row.cells) pageBlockDeps(cell.block, out);
		}
	} else if (kind === 'function') {
		const fn = snap.functions.get(name);
		if (fn) {
			// A function needs the data it declares, triggers on, or accesses in declarative steps.
			for (const target of Object.keys(fn.capabilities.data ?? {}))
				out.add(snap.recordType(target) ? assetKey('recordType', target) : assetKey('table', target));
			if (fn.trigger.kind === 'action' && fn.trigger.recordType) out.add(assetKey('recordType', fn.trigger.recordType));
			if (fn.trigger.kind === 'event')
				for (const rt of fn.trigger.recordTypes ?? []) out.add(assetKey('recordType', rt));
			stepRecordTypes(fn.steps, out);
		}
	} else if (kind === 'pipeline') {
		const pl = snap.pipelines.get(name);
		if (pl) {
			for (const s of pl.sources) out.add(assetKey('table', s.table));
			if (pl.output) out.add(assetKey('table', pl.output));
			for (const st of pl.steps) {
				if (st.step === 'function') out.add(assetKey('function', st.function));
				if (st.step === 'matchRecords') out.add(assetKey('table', st.targetTable));
			}
		}
	}
	return [...out].filter((k) => k !== assetKey(kind, name));
}

function navTargets(items: NavItem[], out: AssetKey[]): AssetKey[] {
	for (const n of items) {
		if (n.kind === 'view') out.push(assetKey('view', n.view));
		else if (n.kind === 'page') out.push(assetKey('page', n.page));
		else if (n.kind === 'group') navTargets(n.items, out);
	}
	return out;
}

export function exists(snap: Snapshot, key: AssetKey): boolean {
	return snap.meta.has(key);
}

export interface AppGraph {
	/** App-local definitions (drafts the app version snapshots). */
	local: AssetKey[];
	/** Shared assets the app reaches directly from its own definitions or `uses`. */
	shared: AssetKey[];
	/** Definitions the app reaches that belong to another app. */
	foreign: { key: AssetKey; app: string }[];
	missing: AssetKey[];
}

/**
 * The app's closure over a snapshot. Starts from `assets`, `uses`, navigation and role permissions, follows
 * dependencies, and adds the views of the app's data types that are the app's own (or not yet in any app).
 */
export function appGraph(snap: Snapshot, app: AppDef): AppGraph {
	const local = new Set<AssetKey>();
	const shared = new Set<AssetKey>();
	const foreign = new Map<AssetKey, string>();
	const missing = new Set<AssetKey>();
	const queue: AssetKey[] = [
		...app.assets.map((a) => parseAssetRef(a).key),
		...app.uses.map((u) => parseAssetRef(u.asset).key),
		...navTargets(app.navigation, []),
		...app.roles.flatMap((r) => r.permissions.map((p) => assetKey('recordType', p.recordType))),
		...(app.templates ?? []).map((t) => assetKey('recordType', t.recordType)),
	];
	const seen = new Set<AssetKey>();
	const visit = (key: AssetKey) => {
		if (seen.has(key)) return;
		seen.add(key);
		const m = snap.meta.get(key);
		if (!m) {
			missing.add(key);
			return;
		}
		if (m.scope === 'workspace') shared.add(key);
		else if (m.scope && m.scope !== app.id) foreign.set(key, m.scope);
		else local.add(key);
		const [kind, ...rest] = key.split(':');
		for (const d of dependenciesOf(snap, kind as DefinitionKind, rest.join(':'))) {
			// A shared data flow shared in 'flow' mode keeps its raw source tables private to the owning app;
			// consuming apps only pull in its workspace-shared dependencies (output table, shared functions/sources).
			if (kind === 'pipeline' && m.scope === 'workspace' && snap.meta.get(d)?.scope !== 'workspace') continue;
			queue.push(d);
		}
	};
	while (queue.length) {
		const next = queue.shift();
		if (next) visit(next);
		if (!queue.length) {
			// Views, queries, and local data flows belonging to this app's data types / tables.
			for (const [key, m] of snap.meta) {
				if (seen.has(key as AssetKey)) continue;
				if (m.scope && m.scope !== app.id) continue;
				if (m.kind === 'view' || m.kind === 'query') {
					const rtName =
						m.kind === 'view' ? snap.storedViews.get(m.name)?.recordType : snap.storedQueries.get(m.name)?.recordType;
					const rtKey = assetKey('recordType', rtName ?? '');
					if (local.has(rtKey) || shared.has(rtKey)) queue.push(key as AssetKey);
				} else if (m.kind === 'pipeline' && m.scope === app.id) {
					const pl = snap.pipelines.get(m.name);
					if (pl?.output && local.has(assetKey('table', pl.output))) queue.push(key as AssetKey);
				}
			}
		}
	}
	return {
		local: [...local],
		shared: [...shared],
		foreign: [...foreign].map(([key, a]) => ({ key, app: a })),
		missing: [...missing],
	};
}

/** Every shared asset reachable from `roots` through shared dependencies. */
export function sharedClosure(snap: Snapshot, roots: AssetKey[]): AssetKey[] {
	const out = new Set<AssetKey>();
	const queue = [...roots];
	while (queue.length) {
		const key = queue.shift() as AssetKey;
		if (out.has(key)) continue;
		const m = snap.meta.get(key);
		if (m?.scope !== 'workspace') continue;
		out.add(key);
		const [kind, ...rest] = key.split(':');
		queue.push(...dependenciesOf(snap, kind as DefinitionKind, rest.join(':')));
	}
	return [...out];
}

export function sortByKind(keys: AssetKey[]): AssetKey[] {
	return [...keys].sort((a, b) => {
		const ka = KIND_ORDER.indexOf(a.split(':')[0] as DefinitionKind);
		const kb = KIND_ORDER.indexOf(b.split(':')[0] as DefinitionKind);
		return ka - kb || a.localeCompare(b);
	});
}
