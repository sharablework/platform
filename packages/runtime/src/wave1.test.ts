import { DEFAULT_CLASSIFICATION, type ResolvedField } from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';
import { describe, expect, it } from 'vitest';
import { expandCalendarSpan } from './list/dnd.tsx';
import { buildGridItems } from './list/Grid.tsx';

const stageField: ResolvedField = {
	id: 'fld_stage',
	name: 'stage',
	label: 'Stage',
	type: 'select',
	constraints: {},
	options: [
		{ value: 'Lead', label: 'Lead' },
		{ value: 'Won', label: 'Won' },
	],
	allowCustom: false,
	required: false,
	createable: true,
	updateable: true,
	readOnly: false,
	computed: false,
	volatile: false,
	classification: DEFAULT_CLASSIFICATION,
	capabilities: { filter: [], sort: true, search: false, aggregate: false },
};

const baseMeta = {
	version: 1,
	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-01T00:00:00Z',
	created_by: 'mem_1',
	updated_by: 'mem_1',
	archived_at: null,
};

const sampleRows: RecordRow[] = [
	{ ...baseMeta, id: '1', stage: 'Won', amount: 500 },
	{ ...baseMeta, id: '2', stage: 'Lead', amount: 100 },
	{ ...baseMeta, id: '3', stage: 'Won', amount: 700 },
	{ ...baseMeta, id: '4', stage: null, amount: 50 },
];

describe('buildGridItems (ListView.groupBy)', () => {
	it('groups rows in choice option order with empty group last and computes per-group subtotals', () => {
		const res = buildGridItems(sampleRows, stageField, new Set(), [{ field: 'amount', fn: 'sum' }], true);
		expect(
			res.items.map((x) =>
				x.kind === 'group'
					? `G:${x.key}:${x.count}:${x.sums['sum:amount']}`
					: x.kind === 'row'
						? `R:${x.row.id}`
						: 'NEW',
			),
		).toEqual(['G:Lead:1:100', 'R:2', 'G:Won:2:1200', 'R:1', 'R:3', 'G:__empty__:1:50', 'R:4', 'NEW']);
		expect(res.rows.map((r) => r.id)).toEqual(['2', '1', '3', '4']);
		expect(res.rowToVirtual.get(1)).toBe(3); // row '1' sits at virtual index 3
	});

	it('hides rows inside collapsed groups while keeping the header and counts', () => {
		const res = buildGridItems(sampleRows, stageField, new Set(['Won']), [{ field: 'amount', fn: 'avg' }], false);
		expect(
			res.items.map((x) =>
				x.kind === 'group'
					? `G:${x.key}:${x.count}:${x.sums['avg:amount']}`
					: x.kind === 'row'
						? `R:${x.row.id}`
						: 'NEW',
			),
		).toEqual(['G:Lead:1:100', 'R:2', 'G:Won:2:600', 'G:__empty__:1:50', 'R:4']);
		expect(res.rows.map((r) => r.id)).toEqual(['2', '4']);
	});
});

describe('expandCalendarSpan (calendar.endField)', () => {
	it('returns a single placement when endDay is absent or equal to startDay', () => {
		expect(expandCalendarSpan('2026-12-15', undefined, '2026-12-01', '2026-12-31')).toEqual([
			{ day: '2026-12-15', span: 'single' },
		]);
		expect(expandCalendarSpan('2026-12-15', '2026-12-15', '2026-12-01', '2026-12-31')).toEqual([
			{ day: '2026-12-15', span: 'single' },
		]);
	});

	it('expands multi-day spans into start, middle, and end segments clipped to the visible window', () => {
		// 2026-12-14 is Monday
		const res = expandCalendarSpan('2026-12-12', '2026-12-16', '2026-12-13', '2026-12-15');
		expect(res).toEqual([
			{ day: '2026-12-13', span: 'middle', isWeekStart: false },
			{ day: '2026-12-14', span: 'middle', isWeekStart: true },
			{ day: '2026-12-15', span: 'middle', isWeekStart: false },
		]);
		const full = expandCalendarSpan('2026-12-14', '2026-12-16', '2026-12-01', '2026-12-31');
		expect(full).toEqual([
			{ day: '2026-12-14', span: 'start', isWeekStart: true },
			{ day: '2026-12-15', span: 'middle', isWeekStart: false },
			{ day: '2026-12-16', span: 'end', isWeekStart: false },
		]);
	});
});
