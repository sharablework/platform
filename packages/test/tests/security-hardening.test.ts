/**
 * Regression tests for open-source security hardening:
 * - IPv6 & IPv4 SSRF private-range blocking
 * - URL field & NavItem XSS protocol restrictions (`http:` / `https:` only)
 * - Migrator handoff secret production fail-closed guard
 */
import { privateAddress } from '@sharablework/core';
import {
	defaultRecordType,
	formatValue,
	makeNativeTable,
	NavItem,
	resolveRecordType,
	schemaFor,
} from '@sharablework/metadata';
import { signScannerHandoffToken, verifyScannerHandoffToken } from '@sharablework/migrator';
import { describe, expect, it } from 'vitest';

describe('SSRF IPv6 & IPv4 privateAddress()', () => {
	it('blocks loopback, metadata, hex IPv4-mapped, NAT64, 6to4, ULA, link-local, and multicast', () => {
		for (const ip of [
			'127.0.0.1',
			'169.254.169.254',
			'10.0.0.1',
			'172.16.0.1',
			'192.168.1.1',
			'100.64.0.1',
			'::1',
			'::',
			'0:0:0:0:0:0:0:1',
			'::ffff:127.0.0.1',
			'::ffff:7f00:1',
			'::ffff:a9fe:a9fe',
			'64:ff9b::127.0.0.1',
			'2002:7f00:0001::1',
			'fc00::1',
			'fd12:3456::1',
			'fe80::1',
			'ff02::1',
		]) {
			expect(privateAddress(ip), ip).toBe(true);
		}
	});

	it('allows public IPv4 and IPv6 addresses', () => {
		for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
			expect(privateAddress(ip), ip).toBe(false);
		}
	});
});

describe('URL & NavItem XSS protocol enforcement', () => {
	const table = makeNativeTable({
		name: 'site',
		label: 'Site',
		pluralLabel: 'Sites',
		fields: [{ name: 'website', label: 'Website', type: 'url' }],
	});
	const rt = defaultRecordType(table);

	it('rejects javascript: and data: URIs in url fields and NavItem links', () => {
		const schema = schemaFor(table, rt, 'create');
		expect(schema.safeParse({ website: 'javascript:alert(1)' }).success).toBe(false);
		expect(schema.safeParse({ website: 'data:text/html,<script>alert(1)</script>' }).success).toBe(false);
		expect(schema.safeParse({ website: 'https://example.com/path' }).success).toBe(true);

		expect(NavItem.safeParse({ kind: 'link', url: 'javascript:alert(1)', label: 'Bad' }).success).toBe(false);
		expect(NavItem.safeParse({ kind: 'link', url: 'https://example.com', label: 'Good' }).success).toBe(true);

		const resolved = resolveRecordType(table, rt);
		const urlField = resolved.fields[0];
		const disp = formatValue(urlField, 'javascript:alert(1)');
		expect(disp.segments[0]?.href).toBeUndefined();
		expect(disp.segments[0]?.presentation).toBe('text');
	});
});

describe('Migrator handoff fail-closed in production', () => {
	const samplePayload = () => ({
		version: 1 as const,
		issuedAt: Math.floor(Date.now() / 1000),
		expiresAt: Math.floor(Date.now() / 1000) + 300,
		scanId: 'scan_1',
		target: 'https://example.com',
		platform: 'supabase',
		sourceKind: 'url',
		tables: [],
		routes: [],
		edgeFunctions: [],
		grade: 'C' as const,
		score: 70,
		findingSummary: { critical: 0, high: 1, medium: 2, topRuleIds: [] },
	});

	it('refuses default dev secret when NODE_ENV=production and SCANNER_HANDOFF_SECRET is unset', () => {
		const prevNodeEnv = process.env.NODE_ENV;
		const prevSecret = process.env.SCANNER_HANDOFF_SECRET;
		try {
			delete process.env.SCANNER_HANDOFF_SECRET;
			process.env.NODE_ENV = 'development';
			const tok = signScannerHandoffToken(samplePayload());
			expect(verifyScannerHandoffToken(tok)).not.toBeNull();

			process.env.NODE_ENV = 'production';
			expect(verifyScannerHandoffToken(tok)).toBeNull();
			expect(() => signScannerHandoffToken(samplePayload())).toThrow(/SCANNER_HANDOFF_SECRET/);
		} finally {
			if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = prevNodeEnv;
			if (prevSecret === undefined) delete process.env.SCANNER_HANDOFF_SECRET;
			else process.env.SCANNER_HANDOFF_SECRET = prevSecret;
		}
	});
});
