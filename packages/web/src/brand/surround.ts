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
		description: 'Soft atmospheric wash blending orchid, sky and warm linen. Default.',
		lightSwatch: 'linear-gradient(155deg, #f2ebf5 0%, #ebf2f6 52%, #f4ede5 100%)',
		darkSwatch: 'linear-gradient(155deg, #170d1e 0%, #0e141c 55%, #191215 100%)',
	},
	{
		id: 'plum-mist',
		label: 'Plum Mist',
		description: 'Deeper lavender-plum mat from the Sharable palette.',
		lightSwatch: '#efe9f3',
		darkSwatch: '#0f0813',
	},
	{
		id: 'cool-slate',
		label: 'Cool Slate',
		description: 'Neutral cool grey-blue canvas that lets warm apps stand out.',
		lightSwatch: '#eceff4',
		darkSwatch: '#0e1116',
	},
	{
		id: 'warm-linen',
		label: 'Warm Linen',
		description: 'Stepped-down warm sandstone paper.',
		lightSwatch: '#efeae2',
		darkSwatch: '#14100d',
	},
	{
		id: 'sky-wash',
		label: 'Sky Wash',
		description: 'Airy pale sky tint drawn from the logo’s blue petal.',
		lightSwatch: '#eaf2f6',
		darkSwatch: '#0c1319',
	},
	{
		id: 'paper',
		label: 'Warm Paper',
		description: 'Classic light paper matching the default app surface.',
		lightSwatch: '#faf7f5',
		darkSwatch: '#160c1a',
	},
];

export function isWorkspaceSurround(value: unknown): value is WorkspaceSurround {
	return typeof value === 'string' && SURROUND_OPTIONS.some((o) => o.id === value);
}

export function applySurround(surround: WorkspaceSurround = DEFAULT_SURROUND) {
	if (typeof document !== 'undefined') {
		document.documentElement.dataset.surround = surround;
	}
}
