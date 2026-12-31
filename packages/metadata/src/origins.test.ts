import { describe, expect, it } from 'vitest';
import {
	defaultRedirectUrisForOrigins,
	isOriginAllowed,
	isValidAllowedOrigin,
	isValidRedirectUri,
	matchesAllowedOrigin,
} from './origins.ts';

describe('allowed origin validation and matching', () => {
	it('accepts exact HTTPS origins, loopback HTTP origins, and safe HTTPS wildcards', () => {
		for (const ok of [
			'https://my-app.lovable.app',
			'https://acme.vercel.app',
			'https://app.example.com:8443',
			'http://localhost:5173',
			'http://127.0.0.1:3000',
			'https://*.lovable.app',
			'https://*.vercel.app',
			'https://*.preview.example.co.uk',
		]) {
			expect(isValidAllowedOrigin(ok), ok).toBe(true);
		}
	});

	it('rejects unsafe wildcards, non-loopback HTTP, paths, and bare *', () => {
		for (const bad of [
			'*',
			'https://*',
			'https://*.com',
			'http://*.lovable.app',
			'http://my-app.lovable.app',
			'https://my-app.lovable.app/',
			'https://my-app.lovable.app/path',
			'https://user:pass@my-app.lovable.app',
			'javascript:alert(1)',
			'',
		]) {
			expect(isValidAllowedOrigin(bad), bad).toBe(false);
		}
	});

	it('matches exact and wildcard subdomain origins without suffix confusion', () => {
		expect(matchesAllowedOrigin('https://crm.lovable.app', 'https://crm.lovable.app')).toBe(true);
		expect(matchesAllowedOrigin('https://other.lovable.app', 'https://crm.lovable.app')).toBe(false);

		expect(matchesAllowedOrigin('https://crm.lovable.app', 'https://*.lovable.app')).toBe(true);
		expect(matchesAllowedOrigin('https://preview-1.crm.lovable.app', 'https://*.lovable.app')).toBe(true);
		expect(matchesAllowedOrigin('https://lovable.app', 'https://*.lovable.app')).toBe(false);
		expect(matchesAllowedOrigin('https://evil-lovable.app', 'https://*.lovable.app')).toBe(false);
		expect(matchesAllowedOrigin('http://crm.lovable.app', 'https://*.lovable.app')).toBe(false);

		expect(isOriginAllowed('https://crm.vercel.app', ['https://my-app.lovable.app', 'https://*.vercel.app'])).toBe(
			true,
		);
		expect(isOriginAllowed('https://evil.example.com', ['https://my-app.lovable.app', 'https://*.vercel.app'])).toBe(
			false,
		);
	});

	it('validates redirect URIs and derives defaults for exact origins only', () => {
		expect(isValidRedirectUri('https://crm.lovable.app/auth/callback')).toBe(true);
		expect(isValidRedirectUri('http://localhost:5173/auth/callback')).toBe(true);
		expect(isValidRedirectUri('http://evil.example.com/callback')).toBe(false);
		expect(isValidRedirectUri('https://crm.lovable.app/callback#frag')).toBe(false);

		expect(
			defaultRedirectUrisForOrigins(['https://crm.lovable.app', 'https://*.vercel.app', 'http://localhost:5173']),
		).toEqual([
			'https://crm.lovable.app/auth/callback',
			'https://crm.lovable.app',
			'http://localhost:5173/auth/callback',
			'http://localhost:5173',
		]);
	});
});
