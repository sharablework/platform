import { describe, expect, it } from 'vitest';
import { resolveRecordFileMime } from './record-files.ts';

describe('resolveRecordFileMime', () => {
	it('sniffs PNG and marks it inline-safe regardless of declared MIME', () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		expect(resolveRecordFileMime(png, 'application/octet-stream')).toEqual({
			mime: 'image/png',
			inlineSafe: true,
		});
	});

	it('sniffs PDF header and marks it inline-safe', () => {
		const pdf = new TextEncoder().encode('%PDF-1.7\n...');
		expect(resolveRecordFileMime(pdf, 'application/pdf')).toEqual({
			mime: 'application/pdf',
			inlineSafe: true,
		});
	});

	it('refuses to trust spoofed image/png or application/pdf headers for HTML/SVG bytes', () => {
		const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
		expect(resolveRecordFileMime(html, 'image/png')).toEqual({
			mime: 'application/octet-stream',
			inlineSafe: false,
		});
		expect(resolveRecordFileMime(html, 'application/pdf')).toEqual({
			mime: 'application/octet-stream',
			inlineSafe: false,
		});
		const svg = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
		expect(resolveRecordFileMime(svg, 'image/svg+xml')).toEqual({
			mime: 'image/svg+xml',
			inlineSafe: false,
		});
	});

	it('keeps valid non-inline MIME types like CSV as download-only', () => {
		const csv = new TextEncoder().encode('name,amount\nAcme,100\n');
		expect(resolveRecordFileMime(csv, 'text/csv; charset=utf-8')).toEqual({
			mime: 'text/csv',
			inlineSafe: false,
		});
	});
});
