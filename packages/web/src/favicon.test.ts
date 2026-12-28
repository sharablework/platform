import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const webRoot = new URL('../', import.meta.url);

describe('web favicon assets', () => {
	it('ships a valid multi-size ICO at public/favicon.ico so S3/CloudFront never returns 403', () => {
		const ico = readFileSync(new URL('public/favicon.ico', webRoot));
		expect(ico.length).toBeGreaterThan(22);
		// ICONDIR header: reserved = 0, type = 1 (ICO), count >= 1
		expect(ico.readUInt16LE(0)).toBe(0);
		expect(ico.readUInt16LE(2)).toBe(1);
		expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);
	});

	it('declares both ICO and SVG favicons in index.html before JS executes', () => {
		const html = readFileSync(new URL('index.html', webRoot), 'utf8');
		expect(html).toContain('<link rel="icon" href="/favicon.ico"');
		expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/src/brand/sharable-icon.svg"');
	});
});
