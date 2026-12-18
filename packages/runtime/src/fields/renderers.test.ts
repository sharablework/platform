import { describe, expect, it } from 'vitest';
import { checkDisplay } from './renderers.ts';

describe('what a render function answers', () => {
	it('is drawn only when it is a display value, with safe links and known tones', () => {
		expect(
			checkDisplay({
				segments: [
					{ text: '2h left', presentation: 'badge', tone: 'warning', color: 'red; background:url(x)' },
					{ text: 'Open', presentation: 'link', href: 'javascript:alert(1)' },
					{ text: 'Case', presentation: 'link', href: 'https://example.com/case' },
					{ text: 'Done', presentation: 'progress', value: 140 },
				],
			}),
		).toEqual({
			isEmpty: false,
			segments: [
				{ text: '2h left', presentation: 'badge', tone: 'warning' },
				{ text: 'Open', presentation: 'link' },
				{ text: 'Case', presentation: 'link', href: 'https://example.com/case' },
				{ text: 'Done', presentation: 'progress', value: 100 },
			],
		});
		expect(checkDisplay({ segments: [{ text: 1, presentation: 'badge' }] })).toBeUndefined();
		expect(checkDisplay({ segments: [{ text: 'x', presentation: 'script' }] })).toBeUndefined();
		expect(checkDisplay('<b>hi</b>')).toBeUndefined();
	});
});
