/**
 * Workspace surround colour/backdrop options: tints the canvas around Workspace, Workspace Home, Build with AI and
 * standalone Preview cards so Sharable's chrome stands apart from the app inside. Default is Sunset Mist.
 */
export type WorkspaceSurround = 'sunset-mist' | 'plum-mist' | 'cool-slate' | 'warm-linen' | 'sky-wash' | 'paper';

export const DEFAULT_SURROUND: WorkspaceSurround = 'sunset-mist';

export interface SurroundOption {
	id: WorkspaceSurround;
	label: string;
	description: string;
	lightSwatch: string;
	darkSwatch: string;
}

export const SURROUND_OPTIONS: SurroundOption[] = [
	{
		id: 'sunset-mist',
		label: 'Sunset Mist',
		description: 'Airy Golden Hour wash blending sunlit orchid, pool sky and warm marigold. Default.',
		lightSwatch: 'linear-gradient(145deg, #f5eaff 0%, #e9f6ff 52%, #fff1e4 100%)',
		darkSwatch: 'linear-gradient(145deg, #20102b 0%, #111b26 54%, #24161a 100%)',
	},
	{
		id: 'plum-mist',
		label: 'Plum Mist',
		description: 'Luminous lavender-plum wash from the Golden Hour palette.',
		lightSwatch: 'linear-gradient(145deg, #f5ebfc 0%, #f1e6f9 55%, #faedf7 100%)',
		darkSwatch: 'linear-gradient(145deg, #1b0e26 0%, #150b1f 100%)',
	},
	{
		id: 'cool-slate',
		label: 'Cool Slate',
		description: 'Neutral cool grey-blue canvas that lets warm apps stand out.',
		lightSwatch: 'linear-gradient(150deg, #eff3f8 0%, #e8eef5 100%)',
		darkSwatch: '#0e1218',
	},
	{
		id: 'warm-linen',
		label: 'Warm Linen',
		description: 'Sunlit marigold-sandstone wash with soft rose warmth.',
		lightSwatch: 'linear-gradient(145deg, #fbf0e1 0%, #f8ece5 56%, #f8ebf0 100%)',
		darkSwatch: 'linear-gradient(145deg, #1e1610 0%, #1a1214 100%)',
	},
	{
		id: 'sky-wash',
		label: 'Sky Wash',
		description: 'Airy pool-sky and mint tint drawn from the bright petal swatches.',
		lightSwatch: 'linear-gradient(145deg, #e5f6ff 0%, #e8faf5 56%, #ecf7ff 100%)',
		darkSwatch: 'linear-gradient(145deg, #0e1c26 0%, #0f201e 100%)',
	},
	{
		id: 'paper',
		label: 'Warm Paper',
		description: 'Classic warm paper matching the default app surface.',
		lightSwatch: '#fffbf8',
		darkSwatch: '#160c1a',
	},
];

export function isWorkspaceSurround(value: unknown): value is WorkspaceSurround {
	return typeof value === 'string' && SURROUND_OPTIONS.some((o) => o.id === value);
}

export function applySurround(surround: WorkspaceSurround = DEFAULT_SURROUND) {
	if (typeof document !== 'undefined' && document.documentElement.dataset.surround !== surround) {
		document.documentElement.dataset.surround = surround;
	}
}
