/**
 * Workspace surround colour/backdrop options: tints the canvas around Workspace, Workspace Home, Build with AI and
 * standalone Preview cards so Sharable's chrome stands apart from the app inside. Default is 70s Sunset (`sunset-mist`).
 *
 * Dark-chrome options (`chrome: 'dark'`) keep inner workspace and app cards crisp white in light mode while flipping
 * the surrounding sidebar, top bar and logo to light-on-dark. Every option also has a tuned dark-mode backdrop.
 */
import { useSyncExternalStore } from 'react';

export type WorkspaceSurround =
	| 'aubergine'
	| 'dusk-sunset'
	| 'midnight-sky'
	| 'deep-forest'
	| 'sunset-mist'
	| 'berry-blossom'
	| 'coastal-breeze'
	| 'golden-hour'
	| 'cool-slate'
	| 'paper';

export type SurroundGroup = 'dark' | 'light' | 'neutral';
export type SurroundChrome = 'dark' | 'light';

export const DEFAULT_SURROUND: WorkspaceSurround = 'sunset-mist';

export interface SurroundOption {
	id: WorkspaceSurround;
	group: SurroundGroup;
	/** Chrome text/logo polarity in light mode (dark mode always uses dark chrome). */
	chrome: SurroundChrome;
	label: string;
	tag?: string;
	description: string;
	lightSwatch: string;
	darkSwatch: string;
}

export const SURROUND_GROUPS: { id: SurroundGroup; title: string; description: string }[] = [
	{
		id: 'dark',
		title: 'Rich dark chrome',
		description: 'Deep brand surrounds with crisp light sidebar controls that make the workspace card pop.',
	},
	{
		id: 'light',
		title: 'Luminous light chrome',
		description: 'Atmospheric colour drawn from Sharable’s five petals with high-contrast plum text.',
	},
	{
		id: 'neutral',
		title: 'Clean neutrals',
		description: 'Quiet, distraction-free frames for teams that prefer a minimal backdrop.',
	},
];

export const SURROUND_OPTIONS: SurroundOption[] = [
	{
		id: 'aubergine',
		group: 'dark',
		chrome: 'dark',
		label: 'Aubergine',
		tag: 'Brand',
		description: 'Sharable’s signature deep plum rail with velvety berry depth.',
		lightSwatch: 'radial-gradient(125% 95% at 0% 0%, #592266 0%, #381540 52%, #240c2b 100%)',
		darkSwatch: 'radial-gradient(125% 95% at 0% 0%, #3c1645 0%, #220b28 55%, #140618 100%)',
	},
	{
		id: 'dusk-sunset',
		group: 'dark',
		chrome: 'dark',
		label: 'Dusk Sunset',
		tag: '70s Glow',
		description: 'Moody twilight horizon blending deep indigo, berry and ember.',
		lightSwatch: 'radial-gradient(140% 110% at 4% 100%, #862b52 0%, #441a4f 44%, #1b233d 100%)',
		darkSwatch: 'radial-gradient(140% 110% at 4% 100%, #521a35 0%, #2b1033 46%, #111626 100%)',
	},
	{
		id: 'midnight-sky',
		group: 'dark',
		chrome: 'dark',
		label: 'Midnight Sky',
		description: 'Deep ocean cerulean drawn from the logo’s Sky and Mint petals.',
		lightSwatch: 'linear-gradient(150deg, #0f293d 0%, #163d52 54%, #112e33 100%)',
		darkSwatch: 'linear-gradient(150deg, #091926 0%, #0e2533 54%, #0a1d21 100%)',
	},
	{
		id: 'deep-forest',
		group: 'dark',
		chrome: 'dark',
		label: 'Deep Forest',
		description: 'Calm botanical emerald-pine pulled from the Mint petal.',
		lightSwatch: 'linear-gradient(150deg, #102b22 0%, #194234 55%, #11292a 100%)',
		darkSwatch: 'linear-gradient(150deg, #091b15 0%, #0f2920 55%, #0a1a1c 100%)',
	},
	{
		id: 'sunset-mist',
		group: 'light',
		chrome: 'light',
		label: '70s Sunset',
		tag: 'Default',
		description: 'Vivid orchid, sky and warm marigold — unmistakably Sharable.',
		lightSwatch: 'linear-gradient(142deg, #f0cde6 0%, #cfeaf7 48%, #fae0bd 100%)',
		darkSwatch: 'linear-gradient(142deg, #2b142f 0%, #132533 50%, #2e1f14 100%)',
	},
	{
		id: 'berry-blossom',
		group: 'light',
		chrome: 'light',
		label: 'Berry Blossom',
		description: 'Soft-luminous orchid and rose-crimson wash.',
		lightSwatch: 'linear-gradient(150deg, #e9ccee 0%, #f7d2e2 54%, #fae0d2 100%)',
		darkSwatch: 'linear-gradient(150deg, #291430 0%, #301525 54%, #2b1917 100%)',
	},
	{
		id: 'coastal-breeze',
		group: 'light',
		chrome: 'light',
		label: 'Coastal Breeze',
		description: 'Fresh airy blend of the Sky and Mint petals.',
		lightSwatch: 'linear-gradient(150deg, #c8e8f6 0%, #c9eee2 55%, #dcebf7 100%)',
		darkSwatch: 'linear-gradient(150deg, #0f2330 0%, #0f2924 55%, #152130 100%)',
	},
	{
		id: 'golden-hour',
		group: 'light',
		chrome: 'light',
		label: 'Golden Hour',
		description: 'Warm sunlit marigold fading into rose-peach.',
		lightSwatch: 'linear-gradient(150deg, #f9dfb4 0%, #f8d4cb 55%, #f0d7e9 100%)',
		darkSwatch: 'linear-gradient(150deg, #2e2011 0%, #2e1819 55%, #271528 100%)',
	},
	{
		id: 'cool-slate',
		group: 'neutral',
		chrome: 'light',
		label: 'Cool Slate',
		description: 'Stepped-down neutral blue-grey canvas that lets warm apps stand out.',
		lightSwatch: '#dfe5ee',
		darkSwatch: '#0e1218',
	},
	{
		id: 'paper',
		group: 'neutral',
		chrome: 'light',
		label: 'Warm Paper',
		description: 'Minimal light paper matching the default app surface.',
		lightSwatch: '#faf7f5',
		darkSwatch: '#160c1a',
	},
];

const OPTION_BY_ID = new Map<WorkspaceSurround, SurroundOption>(SURROUND_OPTIONS.map((o) => [o.id, o]));

const LEGACY_SURROUNDS: Record<string, WorkspaceSurround> = {
	'plum-mist': 'berry-blossom',
	'sky-wash': 'coastal-breeze',
	'warm-linen': 'golden-hour',
};

export function isWorkspaceSurround(value: unknown): value is WorkspaceSurround {
	return typeof value === 'string' && OPTION_BY_ID.has(value as WorkspaceSurround);
}

export function normalizeSurround(value: unknown): WorkspaceSurround {
	if (isWorkspaceSurround(value)) return value;
	if (typeof value === 'string' && value in LEGACY_SURROUNDS) return LEGACY_SURROUNDS[value];
	return DEFAULT_SURROUND;
}

export function surroundChromeOf(surround: WorkspaceSurround = DEFAULT_SURROUND): SurroundChrome {
	return OPTION_BY_ID.get(normalizeSurround(surround))?.chrome ?? 'light';
}

let activeChrome: SurroundChrome = surroundChromeOf(DEFAULT_SURROUND);
const listeners = new Set<() => void>();

export function applySurround(surround: WorkspaceSurround = DEFAULT_SURROUND) {
	const normalized = normalizeSurround(surround);
	const chrome = surroundChromeOf(normalized);
	if (typeof document !== 'undefined') {
		document.documentElement.dataset.surround = normalized;
		document.documentElement.dataset.surroundChrome = chrome;
	}
	if (chrome !== activeChrome) {
		activeChrome = chrome;
		for (const fn of listeners) fn();
	}
}

/** Reactive chrome polarity (`'dark'` or `'light'`) for controls like the Sharable logo on the surround. */
export function useSurroundChrome(): SurroundChrome {
	return useSyncExternalStore(
		(onStoreChange) => {
			listeners.add(onStoreChange);
			return () => {
				listeners.delete(onStoreChange);
			};
		},
		() => activeChrome,
		() => 'light',
	);
}
