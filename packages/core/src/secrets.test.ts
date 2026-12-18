import { describe, expect, it } from 'vitest';
import { hostAllowed, privateAddress } from './secrets.ts';

describe('the egress proxy', () => {
	it('allows only declared hosts', () => {
		expect(hostAllowed('events.pagerduty.com', ['events.pagerduty.com'])).toBe(true);
		expect(hostAllowed('api.eu.example.com', ['*.example.com'])).toBe(true);
		expect(hostAllowed('example.com', ['*.example.com'])).toBe(false);
		expect(hostAllowed('evil-example.com', ['*.example.com'])).toBe(false);
		expect(hostAllowed('pagerduty.com.evil.io', ['pagerduty.com'])).toBe(false);
	});

	it('never reaches private, loopback, link-local or metadata addresses', () => {
		for (const ip of [
			'10.0.0.1',
			'127.0.0.1',
			'169.254.169.254',
			'172.16.5.4',
			'192.168.1.1',
			'100.64.0.1',
			'::1',
			'fd00::1',
			'fe80::1',
			'::ffff:10.0.0.1',
		])
			expect(privateAddress(ip), ip).toBe(true);
		for (const ip of ['8.8.8.8', '52.1.2.3', '172.32.0.1', '2606:4700::1111'])
			expect(privateAddress(ip), ip).toBe(false);
	});
});
