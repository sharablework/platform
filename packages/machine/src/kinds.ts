/**
 * How each kind of block looks (§7.11.1): its colour comes from its layer, its shape and height from its kind, so the
 * same piece looks the same in every machine. Words for each kind, in the product's language.
 */
import type { MachineBlockKind, TrailLayer } from '@sharablework/metadata';

/** OKLCH hue and chroma per layer; lightness follows the scheme. */
export const LAYER_HUE: Record<TrailLayer, { h: number; c: number }> = {
	// Golden Hour 5-petal colours (D50): pool sky, berry/orchid, teal, marigold sun, groovy mint, and plum-grey.
	surfaces: { h: 220, c: 0.13 },
	views: { h: 328, c: 0.14 },
	logic: { h: 185, c: 0.1 },
	types: { h: 79, c: 0.125 },
	tables: { h: 158, c: 0.135 },
	storage: { h: 315, c: 0.035 },
};

/**
 * A block's footprint on its layer, in grid units (one unit is BLOCK_UNIT px). Every block is the same kind of solid:
 * a flat chip of one thickness with pins along its edges, so the machine reads as one board. Kinds differ by size and
 * icon, never by silhouette.
 */
export interface Shape {
	w: number;
	d: number;
}

export const BLOCK_UNIT = 84;
/** How thick every chip is, and every layer's board, in px. */
export const CHIP_HEIGHT = 9;
export const SLAB_HEIGHT = 10;

export const SHAPES: Record<MachineBlockKind, Shape> = {
	surface: { w: 2, d: 1 },
	form: { w: 1.5, d: 1 },
	list: { w: 1.5, d: 1 },
	detail: { w: 1.5, d: 1 },
	formView: { w: 1.5, d: 1 },
	page: { w: 1.5, d: 1 },
	query: { w: 1, d: 1 },
	action: { w: 1, d: 1 },
	automation: { w: 1.5, d: 1 },
	endpoint: { w: 1.5, d: 1 },
	component: { w: 1, d: 1 },
	dataType: { w: 2, d: 1 },
	dataRule: { w: 1.5, d: 1 },
	table: { w: 2, d: 1 },
	dataFlow: { w: 1.5, d: 1 },
	storage: { w: 3, d: 1.25 },
	connection: { w: 2, d: 1.25 },
};

export const KIND_WORDS: Record<MachineBlockKind, { one: string; many: string; what: string }> = {
	surface: { one: 'Way in', many: 'ways in', what: 'How people and programs reach the app.' },
	form: { one: 'Form page', many: 'form pages', what: 'A page or form with its own audience.' },
	list: { one: 'List', many: 'lists', what: 'A list of records people can sort, filter and edit.' },
	detail: { one: 'Record page', many: 'record pages', what: 'How one record shows.' },
	formView: { one: 'Form', many: 'forms', what: 'The fields people fill in to add or change a record.' },
	page: { one: 'Page', many: 'pages', what: 'A page of blocks: lists, charts and numbers.' },
	query: { one: 'Summary', many: 'summaries', what: 'Numbers worked out from the records, for charts and totals.' },
	action: { one: 'Button', many: 'buttons', what: 'Something people start with a button.' },
	automation: { one: 'Automation', many: 'automations', what: 'Something that runs by itself.' },
	endpoint: { one: 'Web endpoint', many: 'web endpoints', what: 'An address other systems can call.' },
	component: { one: 'Custom block', many: 'custom blocks', what: 'A block made in code for this app.' },
	dataType: {
		one: 'Data type',
		many: 'data types',
		what: 'How a kind of record is used: its rules, formulas and roles.',
	},
	dataRule: {
		one: 'Data rule',
		many: 'data rules',
		what: "A workspace rule about who sees what. It's the workspace's.",
	},
	table: { one: 'Table', many: 'tables', what: 'Where the records are kept, and their fields.' },
	dataFlow: { one: 'Data flow', many: 'data flows', what: 'Builds and keeps a table up to date from other tables.' },
	storage: { one: 'Storage', many: 'storage', what: 'Where the data lives.' },
	connection: { one: 'Connection', many: 'connections', what: 'Another system the data comes from or goes to.' },
};

export type Scheme = 'light' | 'dark';

/** The three visible faces of a block: top, front and side, lit from the upper left. */
export function faceColors(
	layer: TrailLayer,
	scheme: Scheme,
): { top: string; front: string; side: string; ink: string } {
	const { h, c } = LAYER_HUE[layer];
	if (scheme === 'dark')
		return {
			top: `oklch(0.46 ${c} ${h})`,
			front: `oklch(0.36 ${c} ${h})`,
			side: `oklch(0.3 ${c} ${h})`,
			ink: `oklch(0.97 ${c / 4} ${h})`,
		};
	return {
		top: `oklch(0.94 ${c * 0.55} ${h})`,
		front: `oklch(0.8 ${c} ${h})`,
		side: `oklch(0.72 ${c} ${h})`,
		ink: `oklch(0.3 ${c} ${h})`,
	};
}

/** The slab a layer sits on: a board, with its edge (front and side) and the faint grid of traces printed on it. */
export function slabColors(
	layer: TrailLayer,
	scheme: Scheme,
): { face: string; edge: string; front: string; side: string; trace: string; ink: string } {
	const { h, c } = LAYER_HUE[layer];
	return scheme === 'dark'
		? {
				face: `oklch(0.25 ${c / 2.5} ${h})`,
				edge: `oklch(0.38 ${c / 2} ${h})`,
				front: `oklch(0.2 ${c / 2.5} ${h})`,
				side: `oklch(0.17 ${c / 2.5} ${h})`,
				trace: `oklch(0.34 ${c / 2} ${h})`,
				ink: `oklch(0.78 ${c} ${h})`,
			}
		: {
				face: `oklch(0.965 ${c / 5} ${h})`,
				edge: `oklch(0.86 ${c / 2} ${h})`,
				front: `oklch(0.88 ${c / 2} ${h})`,
				side: `oklch(0.83 ${c / 2} ${h})`,
				trace: `oklch(0.9 ${c / 2.5} ${h})`,
				ink: `oklch(0.45 ${c} ${h})`,
			};
}

/**
 * A chip: its top (the body, tinted by its layer, with a stripe of the layer's colour), its two visible sides, the
 * text on it, and its metal pins.
 */
export function chipColors(
	layer: TrailLayer,
	scheme: Scheme,
): { top: string; stripe: string; front: string; side: string; ink: string; pin: string; line: string } {
	const { h, c } = LAYER_HUE[layer];
	return scheme === 'dark'
		? {
				top: `oklch(0.33 ${c * 0.7} ${h})`,
				stripe: `oklch(0.68 ${c * 1.4} ${h})`,
				front: `oklch(0.24 ${c * 0.6} ${h})`,
				side: `oklch(0.2 ${c * 0.6} ${h})`,
				ink: `oklch(0.96 ${c / 4} ${h})`,
				pin: `oklch(0.72 0.015 ${h})`,
				line: `oklch(0.45 ${c} ${h})`,
			}
		: {
				top: `oklch(0.995 ${c / 8} ${h})`,
				stripe: `oklch(0.6 ${c * 1.4} ${h})`,
				front: `oklch(0.82 ${c * 0.8} ${h})`,
				side: `oklch(0.75 ${c * 0.8} ${h})`,
				ink: `oklch(0.28 ${c} ${h})`,
				pin: `oklch(0.66 0.012 ${h})`,
				line: `oklch(0.84 ${c / 1.5} ${h})`,
			};
}
