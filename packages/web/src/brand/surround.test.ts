import { afterEach, describe, expect, it } from 'vitest';
import {
	applySurround,
	DEFAULT_SURROUND,
	isWorkspaceSurround,
	normalizeSurround,
	SURROUND_GROUPS,
	SURROUND_OPTIONS,
	surroundChromeOf,
} from './surround.ts';

describe('workspace surrounds', () => {
	const origDoc = globalThis.document;

	afterEach(() => {
		if (origDoc === undefined) {
			delete (globalThis as { document?: Document }).document;
		} else {
			(globalThis as { document?: Document }).document = origDoc;
		}
	});

	it('covers every group with both light and dark swatches', () => {
		const groups = new Set(SURROUND_OPTIONS.map((o) => o.group));
		for (const g of SURROUND_GROUPS) {
			expect(groups.has(g.id)).toBe(true);
		}
		for (const opt of SURROUND_OPTIONS) {
			expect(opt.lightSwatch.length).toBeGreaterThan(0);
			expect(opt.darkSwatch.length).toBeGreaterThan(0);
			expect(isWorkspaceSurround(opt.id)).toBe(true);
		}
	});

	it('maps legacy surround IDs to their upgraded equivalents and falls back to default', () => {
		expect(normalizeSurround('plum-mist')).toBe('berry-blossom');
		expect(normalizeSurround('sky-wash')).toBe('coastal-breeze');
		expect(normalizeSurround('warm-linen')).toBe('golden-hour');
		expect(normalizeSurround('aubergine')).toBe('aubergine');
		expect(normalizeSurround('unknown-id')).toBe(DEFAULT_SURROUND);
		expect(normalizeSurround(undefined)).toBe(DEFAULT_SURROUND);
	});

	it('reports dark chrome for dark surrounds and light chrome for light/neutral surrounds', () => {
		expect(surroundChromeOf('aubergine')).toBe('dark');
		expect(surroundChromeOf('dusk-sunset')).toBe('dark');
		expect(surroundChromeOf('midnight-sky')).toBe('dark');
		expect(surroundChromeOf('deep-forest')).toBe('dark');
		expect(surroundChromeOf('sunset-mist')).toBe('light');
		expect(surroundChromeOf('berry-blossom')).toBe('light');
		expect(surroundChromeOf('cool-slate')).toBe('light');
		expect(surroundChromeOf('paper')).toBe('light');
	});

	it('sets both data-surround and data-surround-chrome on the document root', () => {
		const dataset: Record<string, string> = {};
		(globalThis as unknown as { document: { documentElement: { dataset: Record<string, string> } } }).document = {
			documentElement: { dataset },
		};

		applySurround('aubergine');
		expect(dataset.surround).toBe('aubergine');
		expect(dataset.surroundChrome).toBe('dark');

		applySurround('sunset-mist');
		expect(dataset.surround).toBe('sunset-mist');
		expect(dataset.surroundChrome).toBe('light');
	});
});
