/**
 * The machine's layout, worked out without drawing: which tiles each layer shows (a block, or a stack of many of one
 * kind), which tile stands for a block, what passed through each layer, and the path a spark takes for a trail.
 */
import type {
	Machine,
	MachineActivity,
	MachineBlock,
	MachineBlockKind,
	TrailLayer,
	TrailStepView,
} from '@sharablework/metadata';
import { KIND_WORDS } from './kinds.ts';

/** More than this many blocks of one kind in a layer show as one stack until the layer is lifted out (§7.11.1). */
export const STACK_OVER = 8;

export type Tile =
	| { type: 'block'; ref: string; block: MachineBlock }
	| { type: 'stack'; ref: string; kind: MachineBlockKind; label: string; blocks: MachineBlock[] }
	| { type: 'extra'; ref: string; layer: TrailLayer; label: string; kind: MachineBlockKind };

/**
 * Something on a layer that the app's definitions don't make a block of, such as its webhooks: the host offers it, and
 * it opens like a block. Its address is `extra:<id>`.
 */
export interface LayerExtra {
	id: string;
	label: string;
	/** What it is, in a sentence. */
	what: string;
	/** Which kind of block it looks like (its icon and size). */
	kind?: MachineBlockKind;
}

export const EXTRA = 'extra:';
export const extraTile = (layer: TrailLayer, x: LayerExtra): Tile => ({
	type: 'extra',
	ref: `${EXTRA}${x.id}`,
	layer,
	label: x.label,
	kind: x.kind ?? 'endpoint',
});

/** The tiles a layer shows: blocks in order, with kinds that have too many folded into a stack (unless fanned). */
export function tilesOf(blocks: MachineBlock[], fanned: boolean): Tile[] {
	if (fanned) return blocks.map((b) => ({ type: 'block', ref: b.ref, block: b }));
	const byKind = new Map<MachineBlockKind, MachineBlock[]>();
	for (const b of blocks) byKind.set(b.kind, [...(byKind.get(b.kind) ?? []), b]);
	const tiles: Tile[] = [];
	const stacked = new Set<MachineBlockKind>();
	for (const b of blocks) {
		const same = byKind.get(b.kind) ?? [];
		if (same.length > STACK_OVER) {
			if (stacked.has(b.kind)) continue;
			stacked.add(b.kind);
			tiles.push({
				type: 'stack',
				ref: `stack:${b.layer}:${b.kind}`,
				kind: b.kind,
				label: `${same.length} ${KIND_WORDS[b.kind].many}`,
				blocks: same,
			});
		} else tiles.push({ type: 'block', ref: b.ref, block: b });
	}
	return tiles;
}

/** Which tile shows a block: the block itself, or the stack it is folded into. */
export function tileFor(machine: Machine, fannedLayer: string | undefined): Map<string, string> {
	const out = new Map<string, string>();
	for (const l of machine.layers)
		for (const t of tilesOf(l.blocks, l.id === fannedLayer)) {
			if (t.type === 'block') out.set(t.ref, t.ref);
			else if (t.type === 'stack') for (const b of t.blocks) out.set(b.ref, t.ref);
		}
	return out;
}

/** The layer a block (or an extra) sits on. */
export function layerOf(
	machine: Machine,
	ref: string | undefined,
	extras?: Partial<Record<TrailLayer, LayerExtra[]>>,
): TrailLayer | undefined {
	if (!ref) return undefined;
	if (ref.startsWith(EXTRA)) {
		const id = ref.slice(EXTRA.length);
		for (const [layer, xs] of Object.entries(extras ?? {}))
			if (xs?.some((x) => x.id === id)) return layer as TrailLayer;
		return undefined;
	}
	return machine.layers.find((l) => l.blocks.some((b) => b.ref === ref))?.id;
}

/** The blocks wired to a block, both ways: what it depends on and what depends on it, in layer order. */
export function neighboursOf(machine: Machine, ref: string): { uses: MachineBlock[]; usedBy: MachineBlock[] } {
	const uses = new Set<string>();
	const usedBy = new Set<string>();
	for (const w of machine.wires) {
		if (w.from === ref) uses.add(w.to);
		if (w.to === ref) usedBy.add(w.from);
	}
	const pick = (refs: Set<string>) =>
		machine.layers.flatMap((l) => l.blocks).filter((b) => refs.has(b.ref) && b.ref !== ref);
	return { uses: pick(uses), usedBy: pick(usedBy) };
}

export function findBlock(machine: Machine, ref: string | undefined): MachineBlock | undefined {
	if (!ref) return undefined;
	for (const l of machine.layers) for (const b of l.blocks) if (b.ref === ref) return b;
	return undefined;
}

/**
 * What passed through a layer in the window: the most any of its blocks saw (a record passes several blocks in one
 * layer, so adding them up would count it twice), and what stopped there in all.
 */
export function layerActivity(
	blocks: MachineBlock[],
	activity: MachineActivity | undefined,
): { passed: number; stopped: number } {
	let passed = 0;
	let stopped = 0;
	for (const b of blocks) {
		const a = activity?.blocks[b.ref];
		if (!a) continue;
		passed = Math.max(passed, a.passed + a.stopped);
		stopped += a.stopped;
	}
	return { passed, stopped };
}

/** The blocks a wire touches, for the selected block only (§7.11.1: the machine stays calm). */
export function wiresOf(machine: Machine, ref: string | undefined): { from: string; to: string }[] {
	if (!ref) return [];
	return machine.wires.filter((w) => w.from === ref || w.to === ref);
}

/** The spark's path: one stop per block in the order they happened, with the step that ends it. */
export function sparkPath(steps: TrailStepView[]): { block: string; steps: number[]; stopped: boolean }[] {
	const out: { block: string; steps: number[]; stopped: boolean }[] = [];
	steps.forEach((s, i) => {
		const last = out.at(-1);
		if (last && last.block === s.block) {
			last.steps.push(i);
			last.stopped ||= s.outcome === 'stopped';
		} else out.push({ block: s.block, steps: [i], stopped: s.outcome === 'stopped' });
	});
	return out;
}

const CHANNEL_WORDS: Record<string, string> = {
	ui: 'in the app',
	api: 'through the data API',
	mcp: 'from an AI assistant',
	ai: 'from an AI assistant',
	export: 'in an export',
	function: 'by an automation',
};

export function channelWords(channel: string): string {
	return CHANNEL_WORDS[channel] ?? channel;
}

export const isFromAssistant = (channel: string) => channel === 'mcp' || channel === 'ai';

const OPERATION_WORDS: Record<string, string> = {
	create: 'Added',
	update: 'Changed',
	delete: 'Deleted',
	restore: 'Restored',
	get: 'Opened',
	list: 'Listed',
	action: 'Ran',
};

export function operationWords(op: string): string {
	return OPERATION_WORDS[op] ?? op;
}

export const WINDOW_WORDS = { hour: 'Last hour', day: 'Last day', week: 'Last week' } as const;
export const WINDOW_MS = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 } as const;
