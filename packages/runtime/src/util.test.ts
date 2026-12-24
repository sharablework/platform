import { describe, expect, it } from 'vitest';
import { relativeTime } from './util.ts';

describe('relativeTime', () => {
	it('formats valid ISO timestamps relatively', () => {
		const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
		expect(relativeTime(twoHoursAgo)).toBe('2 hours ago');
	});

	it('falls back safely for invalid timestamps instead of throwing', () => {
		expect(relativeTime('')).toBe('');
		expect(relativeTime('not-a-date')).toBe('not-a-date');
		expect(relativeTime('••••••')).toBe('••••••');
	});
});
