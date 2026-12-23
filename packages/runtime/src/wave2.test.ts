import type { RecordRow } from '@sharablework/renderer';
import { describe, expect, it } from 'vitest';
import { computeBoardAggregate } from './list/dnd.tsx';
import { dateFilterCondition, numericRangeCondition } from './page/filters.tsx';

const meta = {
	version: 1,
	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-01T00:00:00Z',
	created_by: 'mem_1',
	updated_by: 'mem_1',
	archived_at: null,
};

describe('Wave 2 runtime helpers', () => {
	it('parses custom date ranges and presets into Filter conditions', () => {
		expect(dateFilterCondition('close_date', '2026-01-01..2026-03-31')).toEqual({
			field: 'close_date',
			op: 'between',
			value: ['2026-01-01', '2026-03-31'],
		});
		expect(dateFilterCondition('close_date', '2026-01-01..')).toEqual({
			field: 'close_date',
			op: 'gte',
			value: '2026-01-01',
		});
		expect(dateFilterCondition('close_date', '..2026-03-31')).toEqual({
			field: 'close_date',
			op: 'lte',
			value: '2026-03-31',
		});
		expect(dateFilterCondition('close_date', 'last30')).toEqual({
			field: 'close_date',
			op: 'lastDays',
			value: 30,
		});
	});

	it('parses numeric range tokens into Filter conditions', () => {
		expect(numericRangeCondition('amount', '100..500')).toEqual({
			field: 'amount',
			op: 'between',
			value: [100, 500],
		});
		expect(numericRangeCondition('amount', '250..')).toEqual({ field: 'amount', op: 'gte', value: 250 });
		expect(numericRangeCondition('amount', '..1000')).toEqual({ field: 'amount', op: 'lte', value: 1000 });
		expect(numericRangeCondition('amount', '42')).toEqual({ field: 'amount', op: 'eq', value: 42 });
		expect(numericRangeCondition('amount', '..')).toBeUndefined();
	});

	it('computes board column aggregates (sum, avg, min, max)', () => {
		const rows: RecordRow[] = [
			{ ...meta, id: '1', amount: 100 },
			{ ...meta, id: '2', amount: 300 },
			{ ...meta, id: '3', amount: null },
			{ ...meta, id: '4', amount: 500 },
		];
		expect(computeBoardAggregate(rows, 'amount', 'sum')).toBe(900);
		expect(computeBoardAggregate(rows, 'amount', 'avg')).toBe(300);
		expect(computeBoardAggregate(rows, 'amount', 'min')).toBe(100);
		expect(computeBoardAggregate(rows, 'amount', 'max')).toBe(500);
		expect(computeBoardAggregate([], 'amount', 'sum')).toBeUndefined();
	});
});
