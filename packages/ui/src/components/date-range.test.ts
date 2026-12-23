import { describe, expect, it } from 'vitest';
import { describeDateRange, formatDateRangeToken, parseDateRangeToken } from './date-range.tsx';

describe('DateRangeInput token helpers', () => {
	it('round-trips presets and custom date ranges', () => {
		expect(parseDateRangeToken('thisQuarter')).toEqual({ preset: 'thisQuarter' });
		expect(formatDateRangeToken({ preset: 'thisQuarter' })).toBe('thisQuarter');
		expect(describeDateRange({ preset: 'thisQuarter' })).toBe('This quarter');

		expect(parseDateRangeToken('2026-01-01..2026-03-31')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
		expect(formatDateRangeToken({ from: '2026-01-01', to: '2026-03-31' })).toBe('2026-01-01..2026-03-31');
		expect(parseDateRangeToken('2026-01-01..')).toEqual({ from: '2026-01-01', to: undefined });
		expect(parseDateRangeToken('..2026-03-31')).toEqual({ from: undefined, to: '2026-03-31' });
		expect(parseDateRangeToken('bad..also-bad')).toBeNull();
	});
});
