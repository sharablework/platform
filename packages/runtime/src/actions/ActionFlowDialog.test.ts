import { describe, expect, it } from 'vitest';
import { resolveActionDefault } from './ActionFlowDialog.tsx';

describe('resolveActionDefault', () => {
	const fixedNow = new Date('2026-12-25T15:30:00.000Z');

	it('resolves today, now, and currentUser context defaults', () => {
		expect(resolveActionDefault({ context: 'today' }, { timeZone: 'UTC', now: fixedNow })).toBe('2026-12-25');
		expect(resolveActionDefault({ context: 'now' }, { now: fixedNow })).toBe('2026-12-25T15:30:00.000Z');
		expect(resolveActionDefault({ context: 'currentUser' }, { currentMember: 'mem_abc123' })).toBe('mem_abc123');
	});

	it('resolves record.* refs and drops unresolved refs instead of leaking AST objects', () => {
		expect(resolveActionDefault({ ref: 'record.amount' }, { record: { amount: 42.5 } })).toBe(42.5);
		expect(resolveActionDefault({ ref: 'steps.ai_scan.amount' }, { record: { amount: 42.5 } })).toBeUndefined();
		expect(resolveActionDefault({ context: 'unknown' }, {})).toBeUndefined();
	});

	it('preserves literal defaults as-is', () => {
		expect(resolveActionDefault('Food & Dining')).toBe('Food & Dining');
		expect(resolveActionDefault(0)).toBe(0);
		expect(resolveActionDefault(false)).toBe(false);
		expect(resolveActionDefault(undefined)).toBeUndefined();
	});
});
