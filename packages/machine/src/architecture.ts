/**
 * The multi-floor architectural projection of a Sharable app's machine:
 *
 * - Floor 1 (Screens & Summaries): pages, lists, forms, record pages and summaries. (Data API and AI assistants are
 *   surfaced as transaction channel badges rather than sideways wires across the building.)
 * - Floor 2 (Engine Room): validation rules as physical gates, formulas as calculators, workspace data rules as
 *   privacy shields, and automations/buttons right beside the data they govern.
 * - Floor 3 (Data Storage): native tables in Sharable storage and connected live/synced table storage.
 * - Floor 4 (External Systems): connected external systems (Salesforce, Snowflake, Google Sheets, Airtable), shown
 *   as a dedicated floor beneath Floor 3 whenever the app connects to external systems.
 *
 * Pure functions over the existing `Machine`, `MachineActivity`, `TrailSummary[]` and `TrailDetail` API payloads.
 */
import type {
	Machine,
	MachineActivity,
	MachineBlock,
	TrailDetail,
	TrailStepView,
	TrailSummary,
} from '@sharablework/metadata';

export type ArchFloorId = 'screens' | 'engine' | 'vaults' | 'external';

export type ArchNodeKind =
	| 'page'
	| 'list'
	| 'detail'
	| 'formView'
	| 'query'
	| 'rule'
	| 'formula'
	| 'dataType'
	| 'dataRule'
	| 'automation'
	| 'action'
	| 'endpoint'
	| 'component'
	| 'table'
	| 'dataFlow'
	| 'storage'
	| 'connection';

export interface ArchNode {
	/** Unique node id in the 3-floor world (e.g. `rule:deal:0`, `view:deal_list`, `table:deal`). */
	id: string;
	/** Underlying `MachineBlock.ref` (for trail filtering, activity lookups and Configure editors). */
	blockRef: string;
	floor: ArchFloorId;
	/** External connection dock on the right edge of Floor 3. */
	side?: 'dock';
	kind: ArchNodeKind;
	label: string;
	sub: string;
	/** Expression or technical detail (shown in Inspector). */
	detail?: string;
	passed: number;
	stopped: number;
	/** Stored row count for table vaults on Floor 3. */
	recordCount?: number;
	stuckReason?: string;
	shared?: boolean;
	usedBy?: string[];
	warnings?: string[];
	summary: { label: string; value: string }[];
}

export interface ArchFloor {
	id: ArchFloorId;
	number: 1 | 2 | 3 | 4;
	name: string;
	caption: string;
	nodes: ArchNode[];
	sides: ArchNode[];
	stuck: number;
}

export interface ArchPipe {
	from: string;
	to: string;
	stuck: boolean;
	active: boolean;
}

export type ArchDependencyDirection = 'up' | 'sideways' | 'down';

export interface ArchDependencyHotspot {
	id: string;
	blockRef: string;
	focus?: string;
}

export interface ArchDependencyEdge {
	/** Source node id (arrow tail), always oriented outward from the focused block. */
	from: string;
	/** Destination node id (arrow head). */
	to: string;
	/** When pointing up to a specific active-screen Floor 1 button/control hotspot, its hotspot id. */
	toHotspotId?: string;
	direction: ArchDependencyDirection;
	/** `'direct'` for edges leaving the focused block itself; `'transitive'` for continuation hops. */
	hop: 'direct' | 'transitive';
}

export interface ArchDependencyGraph {
	focusId: string;
	edges: ArchDependencyEdge[];
	/** Related node ids (excluding `focusId`) mapped to their direction relative to `focusId`. */
	relatedById: Record<string, ArchDependencyDirection>;
	/** Active-screen hotspot ids targeted by upward arrows. */
	hotspotIds: string[];
}

export interface ArchModel {
	app: { slug: string; name: string };
	originId?: string;
	floors: ArchFloor[];
	nodesById: Record<string, ArchNode>;
	pipes: ArchPipe[];
}

/** One playable hop of a single transaction moving through the 3-floor building. */
export interface TransactionHop {
	stepIndex: number;
	nodeId: string;
	floor: ArchFloorId;
	fromNodeId?: string;
	step: TrailStepView;
}

export const FLOOR_META: Record<ArchFloorId, { number: 1 | 2 | 3 | 4; name: string; caption: string }> = {
	screens: { number: 1, name: 'Screens & Summaries', caption: 'what people see' },
	engine: { number: 2, name: 'Engine Room', caption: 'rules, formulas & automations' },
	vaults: { number: 3, name: 'Data Storage', caption: 'where records live' },
	external: { number: 4, name: 'External Systems', caption: 'connected apps & databases' },
};

/** Architectural floor a `MachineBlock` belongs to (Floors 1 → 4 top to bottom). */
export function blockFloor(block: Pick<MachineBlock, 'layer' | 'kind'>): ArchFloorId {
	if (block.layer === 'views' || block.layer === 'surfaces') return 'screens';
	if (block.layer === 'logic' || block.layer === 'types') return 'engine';
	if (block.layer === 'storage' && block.kind === 'connection') return 'external';
	return 'vaults';
}

/** Only changes (writes & actions) appear in the transaction player for now; reads (`list`, `get`) are left out. */
export function isWriteTrail(t: Pick<TrailSummary, 'operation'>): boolean {
	return t.operation !== 'list' && t.operation !== 'get';
}

function allBlocks(machine: Machine): MachineBlock[] {
	return machine.layers.flatMap((l) => l.blocks);
}

/** Find the most recent stopped write trail matching a block. */
function findStuckTrails(trails: TrailSummary[] | undefined, blockRef: string): TrailSummary[] {
	if (!trails?.length) return [];
	return trails.filter(
		(t) =>
			isWriteTrail(t) &&
			t.outcome !== 'ok' &&
			(t.stoppedAt === blockRef || (blockRef.startsWith('recordType:') && t.recordType === blockRef.slice(11))),
	);
}

const SCREEN_SORT: Record<ArchNodeKind, number> = {
	page: 0,
	list: 1,
	formView: 2,
	query: 3,
	detail: 4,
	rule: 9,
	formula: 9,
	dataType: 9,
	dataRule: 9,
	automation: 9,
	action: 9,
	endpoint: 9,
	component: 9,
	table: 9,
	dataFlow: 9,
	storage: 9,
	connection: 9,
};

export function buildArchitecture(
	machine: Machine,
	activity?: MachineActivity,
	trails?: TrailSummary[],
	activeScreenRef?: string,
): ArchModel {
	const blocks = allBlocks(machine);
	const blockByRef = new Map(blocks.map((b) => [b.ref, b]));
	/** For each `recordType:*`, find the label of its underlying `table:*` when named differently (e.g. Accounts → Companies). */
	const tableNameOf = (rtRef: string): string | undefined => {
		const w = machine.wires.find((x) => x.from === rtRef && x.to.startsWith('table:'));
		return w ? blockByRef.get(w.to)?.label : undefined;
	};
	const nodesById: Record<string, ArchNode> = {};
	const floorNodes: Record<ArchFloorId, ArchNode[]> = { screens: [], engine: [], vaults: [], external: [] };
	const floorSides: Record<ArchFloorId, ArchNode[]> = { screens: [], engine: [], vaults: [], external: [] };
	/** Maps each original `MachineBlock.ref` to the node id(s) representing it in the 3-floor model. */
	const refTargets = new Map<string, string[]>();

	const pushNode = (node: ArchNode) => {
		if (nodesById[node.id]) return;
		nodesById[node.id] = node;
		if (node.side) floorSides[node.floor].push(node);
		else floorNodes[node.floor].push(node);
	};

	const stats = (ref: string) => activity?.blocks[ref] ?? { passed: 0, stopped: 0 };

	// 1. Floor 1: Screens & Summaries (Data API & AI assistants omitted to keep vertical transaction flow clean)
	for (const b of blocks) {
		if (b.layer !== 'views') continue;
		const st = stats(b.ref);
		const kind: ArchNodeKind =
			b.kind === 'page' || b.kind === 'list' || b.kind === 'detail' || b.kind === 'formView' || b.kind === 'query'
				? b.kind
				: 'page';
		pushNode({
			id: b.ref,
			blockRef: b.ref,
			floor: 'screens',
			kind,
			label: b.label,
			sub: b.sub,
			passed: st.passed,
			stopped: st.stopped,
			shared: b.shared,
			usedBy: b.usedBy,
			warnings: b.warnings,
			summary: b.summary,
		});
		refTargets.set(b.ref, [b.ref]);
	}
	floorNodes.screens.sort((a, b) => SCREEN_SORT[a.kind] - SCREEN_SORT[b.kind] || a.label.localeCompare(b.label));

	// 2. Floor 2: Engine Room — Validation Rule Gates, Formula Calculators, Data Types, Data Rules, Logic
	for (const b of blocks) {
		if (b.layer === 'types' && b.kind === 'dataType') {
			const st = stats(b.ref);
			const stoppedTrails = findStuckTrails(trails, b.ref);
			const parts = b.parts ?? [];
			const rules = parts.filter((p) => p.kind === 'rule');
			const formulas = parts.filter((p) => p.kind === 'formula');

			if (rules.length > 0 || formulas.length > 0) {
				const ids: string[] = [];
				let assignedStops = 0;
				for (const r of rules) {
					const matched = stoppedTrails.filter((t) =>
						t.summary.toLowerCase().includes(r.label.toLowerCase().slice(0, 18)),
					);
					const count = matched.length;
					assignedStops += count;
					pushNode({
						id: r.id,
						blockRef: b.ref,
						floor: 'engine',
						kind: 'rule',
						label: r.label,
						sub: `${b.label} gate`,
						detail: r.detail,
						passed: st.passed,
						stopped: count,
						stuckReason: matched[0]?.summary,
						shared: b.shared,
						usedBy: b.usedBy,
						warnings: b.warnings,
						summary: [
							{ label: 'Data type', value: b.label },
							...(r.fields?.length ? [{ label: 'Fields', value: r.fields.join(', ') }] : []),
							...b.summary.filter((s) => s.label !== 'Rule' && s.label !== 'Worked out'),
						],
					});
					ids.push(r.id);
				}
				const unmatchedStops = Math.max(0, Math.max(st.stopped, stoppedTrails.length) - assignedStops);
				if (unmatchedStops > 0 && rules[0]) {
					const first = nodesById[rules[0].id];
					if (first) {
						first.stopped += unmatchedStops;
						first.stuckReason ??= stoppedTrails[0]?.summary;
					}
				}
				for (const f of formulas) {
					pushNode({
						id: f.id,
						blockRef: b.ref,
						floor: 'engine',
						kind: 'formula',
						label: f.label,
						sub: `${b.label} formula`,
						detail: f.detail,
						passed: st.passed,
						stopped: 0,
						shared: b.shared,
						usedBy: b.usedBy,
						summary: [
							{ label: 'Data type', value: b.label },
							...(f.detail ? [{ label: 'Formula', value: f.detail }] : []),
						],
					});
					ids.push(f.id);
				}
				if (rules.length === 0) {
					const tbl = tableNameOf(b.ref);
					const sub = tbl && tbl !== b.label ? `on ${tbl} table · ${b.sub}` : b.sub;
					pushNode({
						id: b.ref,
						blockRef: b.ref,
						floor: 'engine',
						kind: 'dataType',
						label: b.label,
						sub,
						passed: st.passed,
						stopped: Math.max(st.stopped, stoppedTrails.length),
						stuckReason: stoppedTrails[0]?.summary,
						shared: b.shared,
						usedBy: b.usedBy,
						warnings: b.warnings,
						summary: [...(tbl && tbl !== b.label ? [{ label: 'Table', value: tbl }] : []), ...b.summary],
					});
					ids.unshift(b.ref);
				}
				refTargets.set(b.ref, ids);
			} else {
				const tbl = tableNameOf(b.ref);
				const sub = tbl && tbl !== b.label ? `on ${tbl} table · ${b.sub}` : b.sub;
				pushNode({
					id: b.ref,
					blockRef: b.ref,
					floor: 'engine',
					kind: 'dataType',
					label: b.label,
					sub,
					passed: st.passed,
					stopped: Math.max(st.stopped, stoppedTrails.length),
					stuckReason: stoppedTrails[0]?.summary,
					shared: b.shared,
					usedBy: b.usedBy,
					warnings: b.warnings,
					summary: [...(tbl && tbl !== b.label ? [{ label: 'Table', value: tbl }] : []), ...b.summary],
				});
				refTargets.set(b.ref, [b.ref]);
			}
		} else if (b.layer === 'types' && b.kind === 'dataRule') {
			const st = stats(b.ref);
			pushNode({
				id: b.ref,
				blockRef: b.ref,
				floor: 'engine',
				kind: 'dataRule',
				label: b.label,
				sub: b.sub,
				passed: st.passed,
				stopped: st.stopped,
				shared: true,
				warnings: b.warnings,
				summary: b.summary,
			});
			refTargets.set(b.ref, [b.ref]);
		} else if (b.layer === 'logic') {
			const st = stats(b.ref);
			const kind: ArchNodeKind =
				b.kind === 'action' || b.kind === 'endpoint' || b.kind === 'component' ? b.kind : 'automation';
			pushNode({
				id: b.ref,
				blockRef: b.ref,
				floor: 'engine',
				kind,
				label: b.label,
				sub: b.sub,
				passed: st.passed,
				stopped: st.stopped,
				shared: b.shared,
				usedBy: b.usedBy,
				warnings: b.warnings,
				summary: b.summary,
			});
			refTargets.set(b.ref, [b.ref]);
		}
	}

	// 3. Floor 3 (Data Storage) & Floor 4 (External Systems)
	for (const b of blocks) {
		if (b.layer === 'tables') {
			const st = stats(b.ref);
			pushNode({
				id: b.ref,
				blockRef: b.ref,
				floor: 'vaults',
				kind: b.kind === 'dataFlow' ? 'dataFlow' : 'table',
				label: b.label,
				sub: b.sub,
				passed: st.passed,
				stopped: st.stopped,
				recordCount: b.recordCount,
				shared: b.shared,
				usedBy: b.usedBy,
				warnings: b.warnings,
				summary: b.summary,
			});
			refTargets.set(b.ref, [b.ref]);
		} else if (b.layer === 'storage' && b.kind === 'connection') {
			const st = stats(b.ref);
			pushNode({
				id: b.ref,
				blockRef: b.ref,
				floor: 'external',
				kind: 'connection',
				label: b.label,
				sub: b.sub,
				passed: st.passed,
				stopped: st.stopped,
				warnings: b.warnings,
				summary: b.summary,
			});
			refTargets.set(b.ref, [b.ref]);
		}
	}

	// 4. Pipes: project machine wires cleanly downwards across the 3 floors (skipping surfaces & storage:native)
	const seenPipes = new Set<string>();
	const pipes: ArchPipe[] = [];
	const addPipe = (from: string, to: string) => {
		if (from === to || !nodesById[from] || !nodesById[to]) return;
		const key = `${from}>${to}`;
		if (seenPipes.has(key)) return;
		seenPipes.add(key);
		const a = nodesById[from];
		const b = nodesById[to];
		const stuck = a.stopped > 0 || b.stopped > 0;
		const active = a.passed + b.passed > 0;
		pipes.push({ from, to, stuck, active });
	};

	for (const w of machine.wires) {
		if (w.from.startsWith('surface:') || w.to === 'storage:native') continue;
		const froms = refTargets.get(w.from) ?? [];
		const tos = refTargets.get(w.to) ?? [];
		for (const f of froms) for (const t of tos) addPipe(f, t);
	}

	// Pick the Floor 1 origin room: active screen if known, else first page, else first list.
	const originId =
		(activeScreenRef && nodesById[activeScreenRef]?.floor === 'screens' ? activeScreenRef : undefined) ??
		floorNodes.screens.find((n) => n.kind === 'page')?.id ??
		floorNodes.screens[0]?.id;

	const floorIds: ArchFloorId[] =
		floorNodes.external.length > 0 ? ['screens', 'engine', 'vaults', 'external'] : ['screens', 'engine', 'vaults'];
	const floors: ArchFloor[] = floorIds.map((id) => {
		const nodes = floorNodes[id];
		const sides = floorSides[id];
		const stuck = [...nodes, ...sides].reduce((sum, n) => sum + n.stopped, 0);
		return { id, ...FLOOR_META[id], nodes, sides, stuck };
	});

	return { app: machine.app, originId, floors, nodesById, pipes };
}

/** Direct upstream and downstream neighbours of a node in the 3-floor model, for pipe-walking. */
export function neighboursOfArch(model: ArchModel, nodeId: string): { upstream: ArchNode[]; downstream: ArchNode[] } {
	const upIds = new Set<string>();
	const downIds = new Set<string>();
	for (const p of model.pipes) {
		if (p.to === nodeId) upIds.add(p.from);
		if (p.from === nodeId) downIds.add(p.to);
	}
	return {
		upstream: [...upIds].map((id) => model.nodesById[id]).filter(Boolean),
		downstream: [...downIds].map((id) => model.nodesById[id]).filter(Boolean),
	};
}

/** Map a `MachineBlock.ref` (like `recordType:deal` or `view:deal_list`) to the best initial node in the 3-floor model. */
export function resolveArchNode(model: ArchModel, ref: string | undefined): string | undefined {
	if (!ref) return model.originId;
	if (model.nodesById[ref]) return ref;
	const matching = Object.values(model.nodesById).filter((n) => n.blockRef === ref);
	return (
		matching.find((n) => n.kind === 'rule' && n.stopped > 0)?.id ??
		matching.find((n) => n.kind === 'rule')?.id ??
		matching[0]?.id ??
		model.originId
	);
}

/**
 * Resolve the target node in the 3D building for a Floor 1 button/control hotspot (`data-inspect-action`).
 * Returns the directly matching Floor 2 action/component/data type (or other screen), or when a form's submit button
 * targets the currently open screen itself, falls through to its downstream Floor 2 Engine Room node.
 */
export function resolveHotspotTarget(model: ArchModel, blockRef: string | undefined): string | undefined {
	if (!blockRef) return undefined;
	const direct = model.nodesById[blockRef]
		? blockRef
		: (() => {
				const matching = Object.values(model.nodesById).filter((n) => n.blockRef === blockRef);
				return (
					matching.find((n) => n.kind === 'rule' && n.stopped > 0)?.id ??
					matching.find((n) => n.kind === 'rule')?.id ??
					matching[0]?.id
				);
			})();
	if (!direct) return undefined;
	if (direct !== model.originId) return direct;
	return model.pipes.find((p) => p.from === direct && model.nodesById[p.to]?.floor === 'engine')?.to;
}

const ARCH_FLOOR_RANK: Record<ArchFloorId, number> = {
	screens: 1,
	engine: 2,
	vaults: 3,
	external: 4,
};

function dependencyDirection(fromFloor: ArchFloorId, toFloor: ArchFloorId): ArchDependencyDirection {
	const delta = ARCH_FLOOR_RANK[toFloor] - ARCH_FLOOR_RANK[fromFloor];
	return delta < 0 ? 'up' : delta > 0 ? 'down' : 'sideways';
}

function isRenderedArchNode(model: ArchModel, node: ArchNode): boolean {
	if (node.floor !== 'screens') return true;
	if (node.id === model.originId) return true;
	return node.kind === 'page' || node.kind === 'list' || node.kind === 'formView';
}

/**
 * Compute all architectural dependencies radiating outward from a focused block (Floor 2, 3, or 4):
 * - upward to Floor 1 screens and exact active-screen action/submit button hotspots (bridging unrendered `query`/`detail` nodes),
 * - sideways to rules, validations, formulas, workflows, data rules, components, and data flows,
 * - downward to Floor 3 Data Storage tables and Floor 4 External Systems.
 */
export function dependenciesOfArch(
	model: ArchModel,
	focusId: string,
	hotspots?: readonly ArchDependencyHotspot[],
): ArchDependencyGraph {
	const focusNode = model.nodesById[focusId];
	if (!focusNode) return { focusId, edges: [], relatedById: {}, hotspotIds: [] };

	const incoming = new Map<string, string[]>();
	const outgoing = new Map<string, string[]>();
	for (const p of model.pipes) {
		const inc = incoming.get(p.to);
		if (inc) inc.push(p.from);
		else incoming.set(p.to, [p.from]);

		const out = outgoing.get(p.from);
		if (out) out.push(p.to);
		else outgoing.set(p.from, [p.to]);
	}

	const edges: ArchDependencyEdge[] = [];
	const seenEdges = new Set<string>();
	const relatedById: Record<string, ArchDependencyDirection> = {};
	const hotspotSet = new Set<string>();

	const markRelated = (id: string) => {
		if (id === focusId) return;
		const n = model.nodesById[id];
		if (!n) return;
		relatedById[id] ??= dependencyDirection(focusNode.floor, n.floor);
	};

	const addEdge = (from: string, to: string, hop: 'direct' | 'transitive', toHotspotId?: string) => {
		if (from === to) return;
		const a = model.nodesById[from];
		const b = model.nodesById[to];
		if (!a || !b) return;
		const key = `${from}>${to}${toHotspotId ? `#${toHotspotId}` : ''}`;
		if (seenEdges.has(key)) return;
		seenEdges.add(key);
		edges.push({
			from,
			to,
			...(toHotspotId ? { toHotspotId } : {}),
			direction: dependencyDirection(a.floor, b.floor),
			hop,
		});
		markRelated(from);
		markRelated(to);
		if (toHotspotId) hotspotSet.add(toHotspotId);
	};

	/** Active-screen Floor 1 button/control hotspots that directly trigger a given Floor 2 node. */
	const matchingHotspotsFor = (engineNodeId: string): ArchDependencyHotspot[] => {
		if (!hotspots?.length || !model.originId) return [];
		const node = model.nodesById[engineNodeId];
		if (node?.floor !== 'engine') return [];
		const matched: ArchDependencyHotspot[] = [];
		for (const h of hotspots) {
			const resolved = resolveHotspotTarget(model, h.blockRef);
			const directHit = resolved === engineNodeId || h.blockRef === node.blockRef;
			const submitHit =
				!directHit &&
				h.focus === 'submit-button' &&
				(incoming.get(engineNodeId)?.includes(h.blockRef) ||
					(resolved ? model.nodesById[resolved]?.blockRef === node.blockRef : false));
			if (directHit || submitHit) matched.push(h);
		}
		return matched;
	};

	/** Collect rendered Floor 1 screens reachable upstream from an unrendered Floor 1 node (`query` or non-active `detail`). */
	const resolveRenderedScreens = (startId: string): string[] => {
		const out: string[] = [];
		const seen = new Set<string>([startId]);
		const q = [startId];
		while (q.length > 0) {
			const cur = q.shift()!;
			const n = model.nodesById[cur];
			if (!n) continue;
			if (isRenderedArchNode(model, n)) {
				out.push(cur);
				continue;
			}
			for (const prev of incoming.get(cur) ?? []) {
				if (seen.has(prev)) continue;
				seen.add(prev);
				q.push(prev);
			}
		}
		return out;
	};

	// 1. Upstream cone (incoming pipes: who triggers / uses / governs this block)
	const visitedUp = new Set<string>([focusId]);
	const expandedEngineRefUp = new Set<string>();
	const upQueue: { id: string; depth: number; viaPipeline: boolean }[] = [
		{ id: focusId, depth: 0, viaPipeline: false },
	];

	while (upQueue.length > 0) {
		const { id: cur, depth, viaPipeline } = upQueue.shift()!;
		const curNode = model.nodesById[cur];
		if (!curNode || curNode.floor === 'screens') continue;

		// Stop upstream expansion at another Floor 3 table reached via a data flow so unrelated tables' screens don't fan out.
		if (cur !== focusId && curNode.floor === 'vaults' && curNode.kind === 'table' && viaPipeline) continue;

		// Deduplicate sibling parts of the same recordType on transitive upward hops (prevents N×M fan-out from rules/formulas).
		if (curNode.floor === 'engine' && depth > 0) {
			if (expandedEngineRefUp.has(curNode.blockRef)) continue;
			expandedEngineRefUp.add(curNode.blockRef);
		}

		const hop: 'direct' | 'transitive' = depth === 0 ? 'direct' : 'transitive';

		// Match exact active-screen Floor 1 hotspots (action/submit/create buttons) for Floor 2 nodes.
		let originMatchedByHotspot = false;
		if (curNode.floor === 'engine' && model.originId) {
			const hs = matchingHotspotsFor(cur);
			if (hs.length > 0) {
				originMatchedByHotspot = true;
				for (const h of hs) addEdge(cur, model.originId, hop, h.id);
			}
		}

		for (const prev of incoming.get(cur) ?? []) {
			const prevNode = model.nodesById[prev];
			if (!prevNode) continue;

			if (prevNode.floor === 'screens') {
				const targets = isRenderedArchNode(model, prevNode) ? [prev] : resolveRenderedScreens(prev);
				for (const screenId of targets) {
					if (screenId === model.originId && originMatchedByHotspot) continue;
					addEdge(cur, screenId, hop);
					// If the active live screen (`originId`) embeds this Floor 1 list/form screen, also link up to the live screen.
					if (
						model.originId &&
						screenId !== model.originId &&
						!originMatchedByHotspot &&
						(incoming.get(screenId) ?? []).includes(model.originId)
					) {
						addEdge(cur, model.originId, hop);
					}
				}
				continue;
			}

			addEdge(cur, prev, hop);
			if (!visitedUp.has(prev)) {
				visitedUp.add(prev);
				upQueue.push({
					id: prev,
					depth: depth + 1,
					viaPipeline: viaPipeline || prevNode.kind === 'dataFlow' || curNode.kind === 'dataFlow',
				});
			}
		}
	}

	// 2. Downstream cone (outgoing pipes: what rules, workflows, tables & external systems this block flows into)
	const visitedDown = new Set<string>([focusId]);
	const expandedEngineRefDown = new Set<string>();
	const downQueue: { id: string; depth: number; viaPipeline: boolean }[] = [
		{ id: focusId, depth: 0, viaPipeline: false },
	];

	while (downQueue.length > 0) {
		const { id: cur, depth, viaPipeline } = downQueue.shift()!;
		const curNode = model.nodesById[cur];
		if (!curNode) continue;

		// Stop downstream expansion at a source table reached through a Floor 3 data flow.
		if (cur !== focusId && curNode.floor === 'vaults' && curNode.kind === 'table' && viaPipeline) continue;

		// Deduplicate sibling parts of the same recordType on transitive downward hops (e.g. Action → N rules → Table).
		if (curNode.floor === 'engine' && depth > 0) {
			if (expandedEngineRefDown.has(curNode.blockRef)) continue;
			expandedEngineRefDown.add(curNode.blockRef);
		}

		const hop: 'direct' | 'transitive' = depth === 0 ? 'direct' : 'transitive';
		for (const next of outgoing.get(cur) ?? []) {
			const nextNode = model.nodesById[next];
			if (!nextNode) continue;

			// When focusing a Floor 2 block, don't spill sideways across Floor 3 data flows into other tables.
			if (focusNode.floor === 'engine' && curNode.floor === 'vaults' && nextNode.floor === 'vaults') continue;

			addEdge(cur, next, hop);
			if (!visitedDown.has(next)) {
				visitedDown.add(next);
				downQueue.push({
					id: next,
					depth: depth + 1,
					viaPipeline: viaPipeline || nextNode.kind === 'dataFlow' || curNode.kind === 'dataFlow',
				});
			}
		}
	}

	return {
		focusId,
		edges,
		relatedById,
		hotspotIds: [...hotspotSet],
	};
}

/** Map one `TrailStepView` to its exact node in the 3-floor building. */
function stepNodeId(model: ArchModel, step: TrailStepView, prevNodeId?: string): string | undefined {
	const rt = step.block.startsWith('recordType:') ? step.block.slice(11) : undefined;
	if (step.kind === 'rule' && rt) {
		const m = /^validations\[(\d+)\]$/.exec(String(step.detail?.rule ?? ''));
		if (m && model.nodesById[`rule:${rt}:${m[1]}`]) return `rule:${rt}:${m[1]}`;
	}
	if (step.kind === 'formula' && rt) {
		const f = typeof step.detail?.field === 'string' ? step.detail.field : undefined;
		if (f && model.nodesById[`formula:${rt}:${f}`]) return `formula:${rt}:${f}`;
	}
	if (step.block === 'storage:native') {
		// Merge storage write step onto the table vault it just wrote to.
		if (prevNodeId && model.nodesById[prevNodeId]?.floor === 'vaults') return prevNodeId;
		return model.floors[2].nodes[0]?.id;
	}
	if (step.block.startsWith('surface:')) return model.originId;
	return resolveArchNode(model, step.block);
}

/**
 * Turn one `TrailDetail` into an ordered list of playable hops across Floors 1 → 2 → 3 so the user can step or
 * auto-play through the exact journey of a single transaction.
 */
export function transactionPath(model: ArchModel, trail: TrailDetail): TransactionHop[] {
	const hops: TransactionHop[] = [];
	const hasViewStep = trail.steps.some((s) => s.kind === 'view' && model.nodesById[s.block]);

	for (let i = 0; i < trail.steps.length; i++) {
		const step = trail.steps[i];
		// When a real view step exists right after `surface:web`, let the story start cleanly on that screen.
		if (step.kind === 'surface' && hasViewStep) continue;
		const prev = hops.at(-1)?.nodeId;
		const nodeId = stepNodeId(model, step, prev);
		if (!nodeId) continue;
		const node = model.nodesById[nodeId];
		if (!node) continue;
		hops.push({
			stepIndex: i,
			nodeId,
			floor: node.floor,
			...(prev && prev !== nodeId ? { fromNodeId: prev } : {}),
			step,
		});
	}

	// Connected write-through trails log the external connector call (`floor: 'external'`) inside `writeThrough()`
	// right before `traceWrite()` logs `data_rule` / `table:*` (`floor: 'vaults'`). Reorder so the architectural flow
	// travels cleanly down the stack: Floor 1 (Screen) → Floor 2 (Engine) → Floor 3 (Data Storage) → Floor 4 (External).
	for (let i = 0; i < hops.length; i++) {
		if (hops[i].floor !== 'external') continue;
		let lastVault = -1;
		for (let j = i + 1; j < hops.length; j++) {
			if (hops[j].step.kind === 'after' || hops[j].step.kind === 'hook') break;
			if (hops[j].floor === 'vaults') lastVault = j;
		}
		if (lastVault > i) {
			const [extHop] = hops.splice(i, 1);
			hops.splice(lastVault, 0, extHop);
			i--;
		}
	}

	// If a write went straight from Floor 1 (Screen) to Floor 3 (Vault) or Floor 4 (External) with no custom
	// rules/formulas logged on Floor 2, route it cleanly through the data type's Engine Room node so the flow stays continuous.
	if (trail.recordType && hops.length >= 2 && !hops.some((h) => h.floor === 'engine')) {
		const engineId = resolveArchNode(model, `recordType:${trail.recordType}`);
		const engineNode = engineId ? model.nodesById[engineId] : undefined;
		const lowerIdx = hops.findIndex((h) => h.floor === 'vaults' || h.floor === 'external');
		if (engineNode && engineNode.floor === 'engine' && lowerIdx > 0) {
			const target = hops[lowerIdx];
			hops.splice(lowerIdx, 0, {
				stepIndex: -1,
				nodeId: engineNode.id,
				floor: 'engine',
				step: {
					seq: -1,
					at: target.step.at,
					ms: 0,
					block: engineNode.blockRef,
					layer: 'types',
					kind: 'access',
					outcome: 'ok',
					title: `Passed ${engineNode.label} checks`,
					detail: { message: 'Schema, required fields and permissions verified.' },
				},
			});
		}
	}

	// If a connected write reached Floor 4 (External) without a Floor 3 (Vault) step (e.g. stopped at the external
	// system before `traceWrite` ran), route it cleanly through its table vault on Floor 3 so no floor is skipped.
	if (
		trail.recordType &&
		hops.length >= 2 &&
		!hops.some((h) => h.floor === 'vaults') &&
		hops.some((h) => h.floor === 'external')
	) {
		const rtRef = `recordType:${trail.recordType}`;
		const vaultPipe = model.pipes.find(
			(p) => model.nodesById[p.from]?.blockRef === rtRef && model.nodesById[p.to]?.floor === 'vaults',
		);
		const vaultNode =
			(vaultPipe ? model.nodesById[vaultPipe.to] : undefined) ?? model.nodesById[`table:${trail.recordType}`];
		const extIdx = hops.findIndex((h) => h.floor === 'external');
		if (vaultNode && vaultNode.floor === 'vaults' && extIdx > 0) {
			const ext = hops[extIdx];
			hops.splice(extIdx, 0, {
				stepIndex: -2,
				nodeId: vaultNode.id,
				floor: 'vaults',
				step: {
					seq: -2,
					at: ext.step.at,
					ms: 0,
					block: vaultNode.blockRef,
					layer: 'tables',
					kind: 'table',
					outcome: 'ok',
					title: `Mapped to ${vaultNode.label}`,
					detail: { message: 'Prepared connected table write.' },
				},
			});
		}
	}

	// Recompute `fromNodeId` cleanly across the normalized sequence so every segment matches the rendered order.
	for (let i = 0; i < hops.length; i++) {
		const prev = i > 0 ? hops[i - 1].nodeId : undefined;
		hops[i] = {
			...hops[i],
			...(prev && prev !== hops[i].nodeId ? { fromNodeId: prev } : { fromNodeId: undefined }),
		};
	}

	return hops;
}
