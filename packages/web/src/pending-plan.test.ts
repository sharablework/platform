import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	buildBillingTargetUrl,
	clearPendingPlan,
	describePendingPlan,
	readPendingPlan,
	readQueryPlan,
	savePendingPlan,
	stripQueryPlan,
} from './pending-plan.ts';

function createMemoryStorage(): Storage {
	const store = new Map<string, string>();
	return {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		getItem: (k: string) => store.get(k) ?? null,
		key: (i: number) => [...store.keys()][i] ?? null,
		removeItem: (k: string) => {
			store.delete(k);
		},
		setItem: (k: string, v: string) => {
			store.set(k, v);
		},
	};
}

describe('pending-plan marketing handoff', () => {
	beforeEach(() => {
		vi.stubGlobal('localStorage', createMemoryStorage());
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('parses ?plan= and ?billing= query parameters with annual default', () => {
		expect(readQueryPlan('?plan=pro&billing=annual')).toEqual({ plan: 'pro', billing: 'annual' });
		expect(readQueryPlan('?plan=business&billing=monthly')).toEqual({ plan: 'business', billing: 'monthly' });
		expect(readQueryPlan('?plan=PRO')).toEqual({ plan: 'pro', billing: 'annual' });
		expect(readQueryPlan('?plan=enterprise')).toBeUndefined();
		expect(readQueryPlan('?plan=free&billing=monthly')).toBeUndefined();
		expect(readQueryPlan('?utm_source=pricing')).toBeUndefined();
	});

	it('parses ?intent=enterprise', () => {
		expect(readQueryPlan('?intent=enterprise')).toEqual({ intent: 'enterprise' });
		expect(readQueryPlan('?intent=ENTERPRISE&utm_campaign=pricing')).toEqual({ intent: 'enterprise' });
	});

	it('strips plan/billing/intent params while preserving other params and hash', () => {
		expect(stripQueryPlan({ pathname: '/sign-up', search: '?plan=pro&billing=annual', hash: '' })).toBe('/sign-up');
		expect(
			stripQueryPlan({
				pathname: '/sign-up',
				search: '?utm_source=site&plan=business&billing=monthly&ref=pricing',
				hash: '#top',
			}),
		).toBe('/sign-up?utm_source=site&ref=pricing#top');
		expect(stripQueryPlan({ pathname: '/sign-up', search: '?intent=enterprise', hash: '' })).toBe('/sign-up');
		expect(stripQueryPlan({ pathname: '/sign-up', search: '?utm_source=site', hash: '' })).toBeUndefined();
	});

	it('persists, reads, expires after 24h, and clears pending plan intent', () => {
		savePendingPlan({ plan: 'business', billing: 'monthly' });
		expect(readPendingPlan()).toEqual({ plan: 'business', billing: 'monthly' });

		// Still valid after 23 hours
		vi.advanceTimersByTime(23 * 60 * 60 * 1000);
		expect(readPendingPlan()).toEqual({ plan: 'business', billing: 'monthly' });

		// Expires after 24 hours
		vi.advanceTimersByTime(2 * 60 * 60 * 1000);
		expect(readPendingPlan()).toBeUndefined();

		savePendingPlan({ intent: 'enterprise' });
		expect(readPendingPlan()).toEqual({ intent: 'enterprise' });
		clearPendingPlan();
		expect(readPendingPlan()).toBeUndefined();
	});

	it('builds workspace billing destination URLs and human descriptions', () => {
		expect(buildBillingTargetUrl('acme', { plan: 'pro', billing: 'annual' })).toBe(
			'/w/acme/workspace/billing?plan=pro&billing=annual',
		);
		expect(buildBillingTargetUrl('acme', { intent: 'enterprise' })).toBe('/w/acme/workspace/billing?intent=enterprise');

		expect(describePendingPlan({ plan: 'pro', billing: 'annual' }).title).toContain('14-day free trial');
		expect(describePendingPlan({ intent: 'enterprise' }).title).toContain('Enterprise');
	});
});
