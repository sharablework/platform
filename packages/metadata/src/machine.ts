/**
 * The machine (§7.11) and record trails (§12.9) as the API sends them: shared by the platform, which builds and
 * records them, and the Studio, which draws and replays them.
 */

/** Layers from the bottom up, in the order a record travels in reverse. */
export const LAYERS = ['storage', 'tables', 'types', 'logic', 'views', 'surfaces'] as const;
export type TrailLayer = (typeof LAYERS)[number];

export type MachineBlockKind =
	| 'surface'
	| 'form'
	| 'list'
	| 'detail'
	| 'formView'
	| 'page'
	| 'query'
	| 'action'
	| 'automation'
	| 'endpoint'
	| 'component'
	| 'dataType'
	| 'dataRule'
	| 'table'
	| 'dataFlow'
	| 'storage'
	| 'connection';

/** One rule or formula inside a data type: shown as a physical gate or calculator in the 3D Engine Room. */
export interface MachinePart {
	id: string;
	kind: 'rule' | 'formula';
	label: string;
	detail?: string;
	fields?: string[];
}

export interface MachineBlock {
	/** The block's name, as trails name it: `recordType:booking`, `view:booking_list`, `surface:web`. */
	ref: string;
	layer: TrailLayer;
	/** What kind of piece it is, for its shape and colour. */
	kind: MachineBlockKind;
	label: string;
	/** One line under the label, in the product's words. */
	sub: string;
	/** A shared building block (§8.7): the same piece in every app that uses it. */
	shared?: boolean;
	/** Other apps that use it, by name. */
	usedBy?: string[];
	/** Settings in a few words, for the inspector. */
	summary: { label: string; value: string }[];
	/** Rules and formulas inside a data type, so Inspect can show each rule as its own physical gate. */
	parts?: MachinePart[];
	/** Amber marks (§7.11.1): something needs attention. */
	warnings?: string[];
	/** Actual stored row count for native/synced tables in the current environment. */
	recordCount?: number;
}

export interface MachineLayer {
	id: TrailLayer;
	name: string;
	caption: string;
	blocks: MachineBlock[];
}

export interface Machine {
	app: { slug: string; name: string };
	/** Top to bottom: surfaces first. */
	layers: MachineLayer[];
	wires: { from: string; to: string }[];
	blockCount: number;
}

/** An app on the workspace's shelf (§7.11.4). */
export interface ShelfApp {
	slug: string;
	name: string;
	layers: { id: string; blocks: number; kinds: string[] }[];
	blocks: number;
	today: number;
}

export type TrailWindow = 'hour' | 'day' | 'week';

/** What passed and stopped at each block in a window (§7.11.1). */
export interface MachineActivity {
	window: TrailWindow;
	blocks: Record<string, { passed: number; stopped: number }>;
}

export interface TrailSummary {
	id: string;
	at: string;
	surface: string;
	channel: string;
	principal: string;
	recordType: string | null;
	recordId: string | null;
	recordTitle: string | null;
	operation: string;
	outcome: string;
	stoppedAt: string | null;
	durationMs: number;
	summary: string;
	recordCount: number | null;
}

export interface TrailStepView {
	seq: number;
	at: string;
	ms: number | null;
	block: string;
	layer: string;
	kind: string;
	outcome: string;
	title: string;
	detail: Record<string, unknown> | null;
}

export interface TrailDetail extends TrailSummary {
	app: string;
	steps: TrailStepView[];
}
