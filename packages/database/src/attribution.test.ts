import { describe, expect, it } from 'vitest';
import { parseAttributionCookieHeader, sanitizeAttribution } from './attribution.ts';

const SAMPLE_ATTR = {
	aid: 'shv_abc123',
	first_channel: 'ai_search',
	first_detail: 'chatgpt.com',
	first_landing: '/compare/lovable',
	first_ref: 'chatgpt.com',
	first_utm: {
		utm_source: 'chatgpt',
		utm_medium: 'ai',
		utm_campaign: 'compare_q4',
		utm_term: 'lovable alternative',
		utm_content: 'cta_hero',
		ref: 'chatgpt.com',
	},
	first_seen: '2026-12-21T18:00:00Z',
	last_channel: 'ai_search',
	last_detail: 'chatgpt.com',
	last_landing: '/compare/lovable',
	last_ref: 'chatgpt.com',
	last_utm: { utm_source: 'chatgpt' },
	last_seen: '2026-12-21T18:02:15Z',
	last_page: '/pricing',
	trail: ['/compare/lovable', '/pricing'],
};

describe('database attribution parsing & sanitization', () => {
	it('parses a URL-encoded sharable_attr cookie from a Cookie header', () => {
		const encoded = encodeURIComponent(JSON.stringify(SAMPLE_ATTR));
		const header = `other=1; sharable_attr=${encoded}; sharable_authed=1`;
		expect(parseAttributionCookieHeader(header)).toEqual({
			...SAMPLE_ATTR,
			source: 'cookie',
		});
	});

	it('returns undefined for missing, malformed, empty, or oversized cookies', () => {
		expect(parseAttributionCookieHeader(undefined)).toBeUndefined();
		expect(parseAttributionCookieHeader('')).toBeUndefined();
		expect(parseAttributionCookieHeader('foo=bar; baz=1')).toBeUndefined();
		expect(parseAttributionCookieHeader('sharable_attr=not-json')).toBeUndefined();
		expect(parseAttributionCookieHeader(`sharable_attr=${encodeURIComponent('{}')}`)).toBeUndefined();
		expect(parseAttributionCookieHeader(`sharable_attr=${encodeURIComponent('[]')}`)).toBeUndefined();
		const huge = encodeURIComponent(JSON.stringify({ aid: 'x'.repeat(10_000) }));
		expect(parseAttributionCookieHeader(`sharable_attr=${huge}`)).toBeUndefined();
	});

	it('strips unknown keys, trims values, and caps trail length and string bounds', () => {
		const sanitized = sanitizeAttribution({
			aid: '  shv_123  ',
			first_channel: 'developer_community',
			unknown_field: 'drop-me',
			first_utm: { utm_source: 'hn', evil: 'drop', utm_campaign: '  launch  ' },
			trail: Array.from({ length: 80 }, (_, i) => `/page-${i}`),
			source: 'query',
		});
		expect(sanitized).toEqual({
			aid: 'shv_123',
			first_channel: 'developer_community',
			first_utm: { utm_source: 'hn', utm_campaign: 'launch' },
			trail: Array.from({ length: 50 }, (_, i) => `/page-${i}`),
			source: 'query',
		});
	});

	it('ignores payloads with only a source marker and no substantive attribution signal', () => {
		expect(sanitizeAttribution({ source: 'cookie' })).toBeUndefined();
		expect(sanitizeAttribution({ first_utm: {}, trail: [] })).toBeUndefined();
	});
});
