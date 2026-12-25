import type { FlowScreen } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { applyStepDefaults, resolveActionDefault } from './ActionFlowDialog.tsx';

describe('resolveActionDefault', () => {
	const fixedNow = new Date('2026-12-25T15:30:00.000Z');

	it('resolves today, now, and currentUser context defaults', () => {
		expect(resolveActionDefault({ context: 'today' }, { timeZone: 'UTC', now: fixedNow })).toBe('2026-12-25');
		expect(resolveActionDefault({ context: 'now' }, { now: fixedNow })).toBe('2026-12-25T15:30:00.000Z');
		expect(resolveActionDefault({ context: 'currentUser' }, { currentMember: 'mem_abc123' })).toBe('mem_abc123');
	});

	it('resolves record.* and steps.* refs and drops unresolved refs instead of leaking AST objects', () => {
		expect(resolveActionDefault({ ref: 'record.amount' }, { record: { amount: 42.5 } })).toBe(42.5);
		expect(
			resolveActionDefault(
				{ ref: 'steps.ai_scan.amount' },
				{ steps: { ai_scan: { amount: 18.75, merchant: 'Campus Cafe' } } },
			),
		).toBe(18.75);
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

describe('applyStepDefaults', () => {
	const reviewScreen: FlowScreen = {
		id: 'review_details',
		title: 'Review Details',
		inputs: [
			{ name: 'amount', label: 'Amount', type: 'currency', default: { ref: 'steps.ai_scan.amount' }, required: true },
			{ name: 'merchant', label: 'Merchant', type: 'text', default: { ref: 'steps.ai_scan.merchant' } },
			{ name: 'notes', label: 'Notes', type: 'text', default: 'Manual note' },
		],
	};

	it('pre-fills destination screen inputs from mid-flow step outputs and refreshes on re-scan', () => {
		const first = applyStepDefaults(
			reviewScreen,
			{ receipt_photo: { id: 'fil_1' }, notes: 'Keep me' },
			{ steps: { ai_scan: { amount: 12.5, merchant: 'Campus Cafe' } } },
		);
		expect(first).toEqual({
			receipt_photo: { id: 'fil_1' },
			notes: 'Keep me',
			amount: 12.5,
			merchant: 'Campus Cafe',
		});

		const rescanned = applyStepDefaults(reviewScreen, first, {
			steps: { ai_scan: { amount: 49.99, merchant: 'Bookstore' } },
		});
		expect(rescanned).toEqual({
			receipt_photo: { id: 'fil_1' },
			notes: 'Keep me',
			amount: 49.99,
			merchant: 'Bookstore',
		});
	});
});
