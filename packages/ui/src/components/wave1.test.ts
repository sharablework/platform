import { describe, expect, it } from 'vitest';
import { formatBytes, isPdfFile, isPreviewableImage } from './file-upload.tsx';
import { jsonSummary } from './json-editor.tsx';
import { markdownPlainText } from './markdown.tsx';

describe('Wave 1 UI helpers', () => {
	it('formats file sizes cleanly', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(512)).toBe('512 B');
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(formatBytes(48 * 1024)).toBe('48 KB');
		expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
	});

	it('detects previewable images and PDFs safely', () => {
		expect(isPreviewableImage('image/png', 'shot.png')).toBe(true);
		expect(isPreviewableImage('image/svg+xml', 'icon.svg')).toBe(false);
		expect(isPdfFile('application/pdf', 'invoice.pdf')).toBe(true);
		expect(isPdfFile('text/plain', 'notes.txt')).toBe(false);
	});

	it('strips markdown formatting for compact previews', () => {
		expect(markdownPlainText('## Quarterly **Plan**\n- [Read doc](https://example.com)\n> Note `v2`')).toBe(
			'Quarterly Plan Read doc Note v2',
		);
	});

	it('summarizes JSON objects and arrays concisely', () => {
		expect(jsonSummary({ a: 1, b: 2, c: 3 })).toBe('{3 keys}');
		expect(jsonSummary({ only: true })).toBe('{1 key}');
		expect(jsonSummary([1, 2])).toBe('[2 items]');
		expect(jsonSummary(['x'])).toBe('[1 item]');
	});
});
