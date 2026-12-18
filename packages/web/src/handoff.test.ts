import { describe, expect, it } from 'vitest';
import { buildAuthHintCookie, hintCookieDomain } from './auth-hint.ts';
import { readQueryPrompt, stripQueryPrompt } from './pending-prompt.ts';

describe('marketing-to-app prompt handoff', () => {
	it('reads and trims ?prompt= from query strings', () => {
		expect(readQueryPrompt('?prompt=Build+an+expense+tracker')).toBe('Build an expense tracker');
		expect(readQueryPrompt('?utm_source=web&prompt=%20Track%20leads%20')).toBe('Track leads');
		expect(readQueryPrompt('?prompt=%20%20%20')).toBeUndefined();
		expect(readQueryPrompt('?utm_source=web')).toBeUndefined();
	});

	it('caps oversized query prompts', () => {
		const huge = 'a'.repeat(5_000);
		expect(readQueryPrompt(`?prompt=${huge}`)?.length).toBe(4_000);
	});

	it('strips prompt while preserving other params and hash', () => {
		expect(stripQueryPrompt({ pathname: '/sign-up', search: '?prompt=hi', hash: '' })).toBe('/sign-up');
		expect(
			stripQueryPrompt({ pathname: '/sign-up', search: '?utm_source=site&prompt=hi&ref=hero', hash: '#top' }),
		).toBe('/sign-up?utm_source=site&ref=hero#top');
		expect(stripQueryPrompt({ pathname: '/sign-up', search: '?utm_source=site', hash: '' })).toBeUndefined();
	});
});

describe('parent-domain auth hint cookie', () => {
	it('derives the parent domain only for app.<domain> hosts', () => {
		expect(hintCookieDomain('app.sharable.work')).toBe('.sharable.work');
		expect(hintCookieDomain('app.dev.sharable.work')).toBe('.dev.sharable.work');
		expect(hintCookieDomain('APP.Sharable.Work')).toBe('.sharable.work');
		expect(hintCookieDomain('localhost')).toBeUndefined();
		expect(hintCookieDomain('sharable.work')).toBeUndefined();
		expect(hintCookieDomain('app.d1234abcd.cloudfront.net')).toBeUndefined();
	});

	it('builds set and clear cookie strings with expected attributes', () => {
		expect(buildAuthHintCookie(true, { hostname: 'app.sharable.work', secure: true })).toBe(
			'sharable_authed=1; Path=/; Max-Age=2592000; SameSite=Lax; Domain=.sharable.work; Secure',
		);
		expect(buildAuthHintCookie(false, { hostname: 'app.sharable.work', secure: true })).toBe(
			'sharable_authed=; Path=/; Max-Age=0; SameSite=Lax; Domain=.sharable.work; Secure',
		);
		expect(buildAuthHintCookie(true, { hostname: 'localhost', secure: false })).toBe(
			'sharable_authed=1; Path=/; Max-Age=2592000; SameSite=Lax',
		);
	});
});
