import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ATTRIBUTION_STORAGE_KEY,
	attributionEventProps,
	captureAttribution,
	clearStoredAttribution,
	mergeAttribution,
	parseAttributionCookie,
	readQueryAttribution,
	readStoredAttribution,
	syncAttributionToBackend,
} from './attribution.ts';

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

const COOKIE_PAYLOAD = {
	aid: 'shv_01JABC',
	first_channel: 'ai_search',
	first_detail: 'chatgpt.com',
	first_landing: '/compare/lovable',
	first_ref: 'chatgpt.com',
	first_utm: { utm_source: 'chatgpt', utm_medium: 'ai', utm_campaign: 'compare' },
	first_seen: '2026-12-21T18:00:00Z',
	last_channel: 'ai_search',
	last_detail: 'chatgpt.com',
	last_landing: '/compare/lovable',
	last_ref: 'chatgpt.com',
	last_utm: {},
	last_seen: '2026-12-21T18:02:15Z',
	last_page: '/pricing',
	trail: ['/compare/lovable', '/pricing'],
};

describe('web cross-subdomain attribution capture', () => {
	beforeEach(() => {
		vi.stubGlobal('localStorage', createMemoryStorage());
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-21T18:05:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('parses the URL-encoded sharable_attr cookie contract', () => {
		const raw = `foo=1; sharable_attr=${encodeURIComponent(JSON.stringify(COOKIE_PAYLOAD))}; sharable_authed=1`;
		expect(parseAttributionCookie(raw)).toEqual({
			aid: 'shv_01JABC',
			first_channel: 'ai_search',
			first_detail: 'chatgpt.com',
			first_landing: '/compare/lovable',
			first_ref: 'chatgpt.com',
			first_utm: { utm_source: 'chatgpt', utm_medium: 'ai', utm_campaign: 'compare' },
			first_seen: '2026-12-21T18:00:00Z',
			last_channel: 'ai_search',
			last_detail: 'chatgpt.com',
			last_landing: '/compare/lovable',
			last_ref: 'chatgpt.com',
			last_seen: '2026-12-21T18:02:15Z',
			last_page: '/pricing',
			trail: ['/compare/lovable', '/pricing'],
			source: 'cookie',
		});
		expect(parseAttributionCookie('sharable_attr=%E0%A4%A')).toBeUndefined();
		expect(parseAttributionCookie('sharable_attr=bad-json')).toBeUndefined();
		expect(parseAttributionCookie('')).toBeUndefined();
	});

	it('extracts fallback UTM / ref / sh_ch query params and infers channels when sh_ch is absent', () => {
		const withShCh = readQueryAttribution(
			'?plan=pro&billing=annual&utm_source=chatgpt&utm_campaign=launch&sh_ch=ai_search',
			{ pathname: '/sign-up', nowIso: '2026-12-21T18:05:00Z' },
		);
		expect(withShCh).toEqual({
			first_channel: 'ai_search',
			first_detail: 'chatgpt',
			first_landing: '/sign-up',
			first_utm: { utm_source: 'chatgpt', utm_campaign: 'launch' },
			first_seen: '2026-12-21T18:05:00Z',
			last_channel: 'ai_search',
			last_detail: 'chatgpt',
			last_landing: '/sign-up',
			last_page: '/sign-up',
			last_utm: { utm_source: 'chatgpt', utm_campaign: 'launch' },
			last_seen: '2026-12-21T18:05:00Z',
			source: 'query',
		});

		expect(readQueryAttribution('?utm_source=google&utm_medium=cpc')?.first_channel).toBe('paid');
		expect(readQueryAttribution('?utm_medium=newsletter&utm_source=digest')?.first_channel).toBe('email');
		expect(readQueryAttribution('?utm_medium=social&utm_source=linkedin')?.first_channel).toBe('social');
		expect(readQueryAttribution('?utm_source=hn')?.first_channel).toBe('campaign');
		expect(readQueryAttribution('?ref=producthunt')?.first_channel).toBe('referral');
		expect(readQueryAttribution('?plan=pro&billing=annual&prompt=Build+CRM')).toBeUndefined();
	});

	it('preserves first-touch attribution across merges and upgrades query-only records when cookie arrives', () => {
		const fromQuery = readQueryAttribution('?utm_source=twitter&sh_ch=social', { pathname: '/sign-up' });
		const fromCookie = parseAttributionCookie(`sharable_attr=${encodeURIComponent(JSON.stringify(COOKIE_PAYLOAD))}`);

		// Cookie upgrades prior query-only storage for first-touch fields.
		const upgraded = mergeAttribution(fromQuery, fromCookie, undefined);
		expect(upgraded?.aid).toBe('shv_01JABC');
		expect(upgraded?.first_channel).toBe('ai_search');
		expect(upgraded?.first_landing).toBe('/compare/lovable');
		expect(upgraded?.trail).toEqual(['/compare/lovable', '/pricing']);
		expect(upgraded?.source).toBe('cookie');

		// Later query params never overwrite an earlier cookie's first-touch fields.
		const laterQuery = readQueryAttribution('?utm_source=newsletter&sh_ch=email', { pathname: '/billing' });
		const preserved = mergeAttribution(upgraded, undefined, laterQuery);
		expect(preserved?.aid).toBe('shv_01JABC');
		expect(preserved?.first_channel).toBe('ai_search');
		expect(preserved?.first_detail).toBe('chatgpt.com');
		expect(preserved?.last_channel).toBe('email');
		expect(preserved?.last_detail).toBe('newsletter');
		expect(preserved?.trail).toEqual(['/compare/lovable', '/pricing']);
	});

	it('persists captured attribution in localStorage and expires after 30 days', () => {
		const captured = captureAttribution({
			cookie: `sharable_attr=${encodeURIComponent(JSON.stringify(COOKIE_PAYLOAD))}`,
			search: '?plan=pro&billing=annual',
			pathname: '/sign-up',
		});
		expect(captured?.aid).toBe('shv_01JABC');
		expect(readStoredAttribution()?.aid).toBe('shv_01JABC');

		// Still valid after 29 days
		vi.advanceTimersByTime(29 * 24 * 60 * 60 * 1000);
		expect(readStoredAttribution()?.aid).toBe('shv_01JABC');

		// Expired after 30 days
		vi.advanceTimersByTime(2 * 24 * 60 * 60 * 1000);
		expect(readStoredAttribution()).toBeUndefined();
		expect(localStorage.getItem(ATTRIBUTION_STORAGE_KEY)).toBeNull();

		// Clear works cleanly
		captureAttribution({ search: '?ref=hn&sh_ch=developer_community', pathname: '/' });
		expect(readStoredAttribution()?.first_channel).toBe('developer_community');
		clearStoredAttribution();
		expect(readStoredAttribution()).toBeUndefined();
	});

	it('builds flat event properties for funnel tracking', () => {
		const attr = parseAttributionCookie(`sharable_attr=${encodeURIComponent(JSON.stringify(COOKIE_PAYLOAD))}`);
		expect(attributionEventProps(attr)).toEqual({
			aid: 'shv_01JABC',
			first_channel: 'ai_search',
			first_detail: 'chatgpt.com',
			first_landing: '/compare/lovable',
			first_ref: 'chatgpt.com',
			first_utm_source: 'chatgpt',
			first_utm_medium: 'ai',
			first_utm_campaign: 'compare',
			last_channel: 'ai_search',
			last_detail: 'chatgpt.com',
			last_page: '/pricing',
			journey_trail: ['/compare/lovable', '/pricing'],
			attribution_source: 'cookie',
		});
		expect(attributionEventProps(undefined)).toEqual({});
	});

	it('syncs attribution to POST /api/me/attribution at most once per user id', async () => {
		const postFn = vi.fn().mockResolvedValue({ recorded: true });
		const attr = readQueryAttribution('?utm_source=chatgpt&sh_ch=ai_search', { pathname: '/sign-up' });

		expect(await syncAttributionToBackend('user_1', attr, postFn)).toBe(true);
		expect(postFn).toHaveBeenCalledTimes(1);
		expect(postFn).toHaveBeenCalledWith('/api/me/attribution', { attribution: attr });

		// Second call for the same user is skipped
		expect(await syncAttributionToBackend('user_1', attr, postFn)).toBe(false);
		expect(postFn).toHaveBeenCalledTimes(1);

		// Different user syncs
		expect(await syncAttributionToBackend('user_2', attr, postFn)).toBe(true);
		expect(postFn).toHaveBeenCalledTimes(2);
	});
});
