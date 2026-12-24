import { describe, expect, it } from 'vitest';
import { parseDate, relativeDay } from './dates.ts';

// Wednesday 2026-12-16
const now = new Date(2026, 11, 16, 10, 0);
const p = (s: string) => parseDate(s, now, 'en-US');

describe('typed dates', () => {
	it('reads words', () => {
		expect(p('today')).toEqual({ date: '2026-12-16' });
		expect(p('Tomorrow')).toEqual({ date: '2026-12-17' });
		expect(p('yesterday')).toEqual({ date: '2026-12-15' });
		expect(p('in 3 days')).toEqual({ date: '2026-12-19' });
		expect(p('in 2 weeks')).toEqual({ date: '2026-12-30' });
		expect(p('2 days ago')).toEqual({ date: '2026-12-14' });
	});

	it('reads weekdays', () => {
		expect(p('fri')).toEqual({ date: '2026-12-18' });
		expect(p('friday')).toEqual({ date: '2026-12-18' });
		expect(p('mon')).toEqual({ date: '2026-12-21' });
		expect(p('wed')).toEqual({ date: '2026-12-23' });
		expect(p('next fri')).toEqual({ date: '2026-12-25' });
		expect(p('next mon')).toEqual({ date: '2026-12-21' });
	});

	it('reads times', () => {
		expect(p('fri 3pm')).toEqual({ date: '2026-12-18', time: '15:00' });
		expect(p('tomorrow at 9:30')).toEqual({ date: '2026-12-17', time: '09:30' });
		expect(p('noon')).toEqual({ date: '2026-12-16', time: '12:00' });
		expect(p('12am')).toEqual({ date: '2026-12-16', time: '00:00' });
	});

	it('reads calendar dates', () => {
		expect(p('dec 25')).toEqual({ date: '2026-12-25' });
		expect(p('5 jan')).toEqual({ date: '2027-01-05' });
		expect(p('jan 5 2027')).toEqual({ date: '2027-01-05' });
		expect(p('2027-03-04')).toEqual({ date: '2027-03-04' });
		expect(p('3/4')).toEqual({ date: '2026-03-04' });
		expect(parseDate('3/4', now, 'en-GB')).toEqual({ date: '2026-04-03' });
		expect(p('feb 30')).toBeUndefined();
		expect(p('banana')).toBeUndefined();
	});

	it('says near dates relatively', () => {
		expect(relativeDay('2026-12-17', now)).toBe('tomorrow');
		expect(relativeDay('2026-12-17T15:30:00Z', now)).toBe('tomorrow');
		expect(relativeDay('2026-12-30', now)).toBeUndefined();
	});

	it('returns undefined for malformed or non-ISO dates instead of throwing', () => {
		expect(relativeDay('', now)).toBeUndefined();
		expect(relativeDay('TBD', now)).toBeUndefined();
		expect(relativeDay('12/17/2026', now)).toBeUndefined();
		expect(relativeDay('NaN-NaN-NaN', now)).toBeUndefined();
		expect(relativeDay('••••••', now)).toBeUndefined();
		expect(relativeDay('2026-02-31', now)).toBeUndefined();
		expect(relativeDay('2026-13-01', now)).toBeUndefined();
		expect(relativeDay('2026-12-17', new Date('invalid'))).toBeUndefined();
	});
});
