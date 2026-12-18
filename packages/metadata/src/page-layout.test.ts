import { describe, expect, it } from 'vitest';
import type { GridLayout } from './definitions.ts';
import {
	cellPosition,
	flatCells,
	flatIndexOf,
	moveCell,
	packRows,
	resizeCell,
	snapSpan,
	spanWords,
	stepSpan,
} from './page-layout.ts';

const md = (content: string) => ({ kind: 'markdown' as const, content });
const names = (l: GridLayout) => l.rows.map((r) => r.cells.map((c) => (c.block as { content: string }).content));

// a b c (thirds) / d (full) / e f (two thirds + third)
const layout = packRows([
	{ block: md('a'), span: 4 },
	{ block: md('b'), span: 4 },
	{ block: md('c'), span: 4 },
	{ block: md('d'), span: 12 },
	{ block: md('e'), span: 8 },
	{ block: md('f'), span: 4 },
]);

describe('page layout', () => {
	it('packs cells into rows of 12', () => {
		expect(names(layout)).toEqual([['a', 'b', 'c'], ['d'], ['e', 'f']]);
		expect(layout.columns).toBe(12);
	});

	it('finds cells by reading order and back', () => {
		expect(flatIndexOf(layout, 2, 1)).toBe(5);
		expect(cellPosition(layout, 5)).toEqual({ row: 2, cell: 1 });
		expect(cellPosition(layout, 3)).toEqual({ row: 1, cell: 0 });
	});

	it('moves a cell before another, either way', () => {
		expect(names(moveCell(layout, 0, 3))).toEqual([['b', 'c', 'a'], ['d'], ['e', 'f']]);
		expect(names(moveCell(layout, 5, 0))).toEqual([['f', 'a', 'b'], ['c'], ['d'], ['e']]);
		expect(names(moveCell(layout, 3, 6))).toEqual([['a', 'b', 'c'], ['e', 'f'], ['d']]);
	});

	it('leaves the layout alone when the cell would not move', () => {
		expect(moveCell(layout, 2, 2)).toBe(layout);
		expect(moveCell(layout, 2, 3)).toBe(layout);
		expect(moveCell(layout, 9, 0)).toBe(layout);
	});

	it('resizes and repacks', () => {
		const wider = resizeCell(layout, 0, 8);
		expect(names(wider)).toEqual([['a', 'b'], ['c'], ['d'], ['e', 'f']]);
		expect(flatCells(wider)[0].span).toBe(8);
		expect(resizeCell(layout, 0, 4)).toBe(layout);
		expect(flatCells(resizeCell(layout, 0, 40))[0].span).toBe(12);
	});

	it('snaps to thirds and steps between them', () => {
		expect(snapSpan(2.9)).toBe(4);
		expect(snapSpan(6.1)).toBe(8);
		expect(snapSpan(10.5)).toBe(12);
		expect(snapSpan(0)).toBe(4);
		expect(stepSpan(4, 1)).toBe(8);
		expect(stepSpan(12, 1)).toBe(12);
		expect(stepSpan(3, 1)).toBe(4);
		expect(stepSpan(6, -1)).toBe(4);
		expect(stepSpan(4, -1)).toBe(4);
	});

	it('says widths in plain words', () => {
		expect(spanWords(4)).toBe('a third');
		expect(spanWords(12)).toBe('full width');
		expect(spanWords(5)).toBe('5 of 12 columns');
	});
});
