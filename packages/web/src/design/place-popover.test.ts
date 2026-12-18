import { describe, expect, it } from 'vitest';
import { placePopover } from './place-popover.ts';

const view = { width: 1440, height: 900 };
const box = (left: number, top: number, width: number, height: number) => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
});

describe('where the settings popover goes', () => {
	it('beside the part, on its right, when there is room', () => {
		expect(placePopover(box(280, 290, 750, 300), 400, view)).toEqual({ top: 290, left: 1042 });
	});

	it('on its left when the right is too narrow', () => {
		expect(placePopover(box(1050, 170, 370, 100), 400, view)).toEqual({ top: 170, left: 678 });
	});

	it('over the right edge of a part as wide as the page', () => {
		expect(placePopover(box(280, 600, 1136, 300), 400, view)).toEqual({ top: 492, left: 1044 });
	});

	it('stays inside the window', () => {
		expect(placePopover(box(280, 860, 300, 300), 400, view).top).toBe(492);
		expect(placePopover(box(280, -200, 300, 100), 400, view).top).toBe(8);
		expect(placePopover(box(0, 100, 380, 100), 300, { width: 390, height: 844 }).left).toBe(8);
	});
});
