import { describe, expect, it } from 'vitest';
import { normalizeSurround, WORKSPACE_SURROUNDS } from './workspaces.ts';

describe('workspace surround normalization', () => {
	it('accepts every canonical surround ID', () => {
		for (const id of WORKSPACE_SURROUNDS) {
			expect(normalizeSurround(id)).toBe(id);
		}
	});

	it('maps legacy surround IDs onto their upgraded equivalents', () => {
		expect(normalizeSurround('plum-mist')).toBe('berry-blossom');
		expect(normalizeSurround('sky-wash')).toBe('coastal-breeze');
		expect(normalizeSurround('warm-linen')).toBe('golden-hour');
	});

	it('rejects unknown or non-string surround values', () => {
		expect(normalizeSurround('neon-green')).toBeUndefined();
		expect(normalizeSurround(null)).toBeUndefined();
		expect(normalizeSurround(123)).toBeUndefined();
	});
});
