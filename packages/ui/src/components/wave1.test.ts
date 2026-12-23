import { describe, expect, it } from 'vitest';
import { formatBytes, isPdfFile, isPreviewableImage } from './file-upload.tsx';
import { jsonSummary } from './json-editor.tsx';
import { markdownPlainText, parseMarkdownChunks, tokenizeInline } from './markdown.tsx';
import MathExpression from './math.tsx';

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

describe('Markdown math parsing & KaTeX rendering', () => {
	it('parses inline $...$ and \\(...\\) math without mangling currency amounts', () => {
		expect(tokenizeInline('Solve $2x + 5 = 15$ for $x$.')).toEqual([
			{ kind: 'text', value: 'Solve ' },
			{ kind: 'math', value: '2x + 5 = 15' },
			{ kind: 'text', value: ' for ' },
			{ kind: 'math', value: 'x' },
			{ kind: 'text', value: '.' },
		]);

		expect(tokenizeInline('Pythagorean: \\(a^2 + b^2 = c^2\\)')).toEqual([
			{ kind: 'text', value: 'Pythagorean: ' },
			{ kind: 'math', value: 'a^2 + b^2 = c^2' },
		]);

		// Currency strings must stay plain text!
		expect(tokenizeInline('Total is $5.00 and tax is $0.50.')).toEqual([
			{ kind: 'text', value: 'Total is $5.00 and tax is $0.50.' },
		]);
		expect(tokenizeInline('Budget: $50-$100 per person')).toEqual([
			{ kind: 'text', value: 'Budget: $50-$100 per person' },
		]);

		// Inline code takes priority over math delimiters.
		expect(tokenizeInline('Use `$x$` literally.')).toEqual([
			{ kind: 'text', value: 'Use ' },
			{ kind: 'code', value: '$x$' },
			{ kind: 'text', value: ' literally.' },
		]);
	});

	it('parses single-line and multi-line display math blocks ($$ and \\[ \\])', () => {
		const md = [
			'# Solution',
			'$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$',
			'Next step:',
			'\\[',
			'2x = 10',
			'\\]',
			'```',
			'$$not math inside code$$',
			'```',
		].join('\n');
		const chunks = parseMarkdownChunks(md);
		expect(chunks).toEqual([
			{ kind: 'h', level: 1, text: 'Solution' },
			{ kind: 'math', expr: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
			{ kind: 'p', lines: ['Next step:'] },
			{ kind: 'math', expr: '2x = 10' },
			{ kind: 'code', lang: undefined, lines: ['$$not math inside code$$'] },
		]);

		expect(markdownPlainText('Answer: $$x = 5$$ and \\(y = 2\\)')).toBe('Answer: x = 5 and y = 2');
	});

	it('renders KaTeX markup safely with trust disabled', () => {
		const el = MathExpression({ expr: '\\frac{1}{2} + x^2', display: true });
		const html = (el.props as { dangerouslySetInnerHTML: { __html: string } }).dangerouslySetInnerHTML.__html;
		expect(html).toContain('katex-display');
		expect(html).toContain('mfrac');

		// Untrusted \href must NOT produce a clickable anchor or href attribute.
		const hostile = MathExpression({ expr: '\\href{javascript:alert(1)}{click}', display: false });
		const hostileHtml = (hostile.props as { dangerouslySetInnerHTML: { __html: string } }).dangerouslySetInnerHTML
			.__html;
		expect(hostileHtml).not.toMatch(/<a[\s>]/i);
		expect(hostileHtml).not.toContain('href=');
	});
});
