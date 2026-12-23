import type { QueryResult, RecordRow } from '@sharablework/renderer';
import { describe, expect, it } from 'vitest';
import { computeTimelineBar } from './list/TimelineView.tsx';
import { buildTreeNodes } from './list/TreeView.tsx';
import { buildPivotMatrix } from './page/PivotAndEmbed.tsx';

const meta = {
	version: 1,
	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-01T00:00:00Z',
	created_by: 'mem_1',
	updated_by: 'mem_1',
	archived_at: null,
};

describe('Wave 3 runtime helpers', () => {
	it('computes proportional Gantt timeline bars and clips cleanly at window boundaries', () => {
		const winStart = Date.UTC(2026, 11, 1);
		// 5-day bar starting Dec 3 (index 2) to Dec 7 (inclusive => 5 days) in a 10-day window
		const bar = computeTimelineBar(Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 7), winStart, 10);
		expect(bar).toEqual({
			leftPct: 20,
			widthPct: 50,
			clippedLeft: false,
			clippedRight: false,
		});

		// Clipped on both ends
		const clipped = computeTimelineBar(Date.UTC(2026, 10, 20), Date.UTC(2026, 11, 20), winStart, 10);
		expect(clipped).toEqual({
			leftPct: 0,
			widthPct: 100,
			clippedLeft: true,
			clippedRight: true,
		});

		// Completely outside window
		expect(computeTimelineBar(Date.UTC(2026, 10, 1), Date.UTC(2026, 10, 5), winStart, 10)).toBeNull();
	});

	it('builds cycle-safe tree hierarchies and respects collapsed parent nodes', () => {
		const rows: RecordRow[] = [
			{ ...meta, id: 'r1', parent_task: null },
			{ ...meta, id: 'r2', parent_task: { id: 'r1', display: 'Root' } },
			{ ...meta, id: 'r3', parent_task: { id: 'r2', display: 'Child' } },
			// Mutual cycle A <-> B should still surface without infinite recursion
			{ ...meta, id: 'cyc1', parent_task: { id: 'cyc2' } },
			{ ...meta, id: 'cyc2', parent_task: { id: 'cyc1' } },
		];
		const expanded = buildTreeNodes(rows, 'parent_task', new Set());
		expect(expanded.nodes.map((n) => `${n.row.id}@${n.depth}(${n.childCount})`)).toEqual([
			'r1@0(1)',
			'r2@1(1)',
			'r3@2(0)',
			'cyc1@0(1)',
			'cyc2@1(1)',
		]);

		const collapsed = buildTreeNodes(rows, 'parent_task', new Set(['r1']));
		expect(collapsed.nodes.map((n) => n.row.id)).toEqual(['r1', 'cyc1', 'cyc2']);
	});

	it('builds a cross-tab pivot matrix with row, column, and grand totals', () => {
		const result: QueryResult = {
			recordType: 'deal',
			labels: {},
			columns: [
				{ name: 'region', label: 'Region', type: 'text', kind: 'group' },
				{ name: 'stage', label: 'Stage', type: 'text', kind: 'group' },
				{ name: 'amount', label: 'Amount', type: 'number', kind: 'measure', fn: 'sum' },
			],
			rows: [
				{ region: 'West', stage: 'Lead', amount: 100 },
				{ region: 'West', stage: 'Won', amount: 400 },
				{ region: 'East', stage: 'Won', amount: 250 },
			],
		};
		const m = buildPivotMatrix(result, undefined, 'region', 'stage', 'amount');
		expect(m.rowKeys).toEqual(['West', 'East']);
		expect(m.colKeys).toEqual(['Lead', 'Won']);
		expect(m.cells.get('West\0Won')).toBe(400);
		expect(m.cells.get('East\0Lead')).toBeUndefined();
		expect(m.rowTotals.get('West')).toBe(500);
		expect(m.rowTotals.get('East')).toBe(250);
		expect(m.colTotals.get('Lead')).toBe(100);
		expect(m.colTotals.get('Won')).toBe(650);
		expect(m.grandTotal).toBe(750);
	});
});
