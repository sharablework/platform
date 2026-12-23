/**
 * Lazy-loaded KaTeX math renderer (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`).
 * Loaded strictly on demand by `MarkdownContent` only when math delimiters are present, so apps without math
 * never download KaTeX JS/CSS/fonts.
 */
import katex from 'katex';
import 'katex/dist/katex.min.css';

export interface MathExpressionProps {
	expr: string;
	display?: boolean;
}

export default function MathExpression({ expr, display = false }: MathExpressionProps) {
	const html = katex.renderToString(expr, {
		displayMode: display,
		throwOnError: false,
		strict: 'ignore',
		trust: false,
		maxExpand: 200,
		maxSize: 100,
	});
	if (display) {
		return <div className="my-1 overflow-x-auto py-1 text-center" dangerouslySetInnerHTML={{ __html: html }} />;
	}
	return <span className="inline-block align-baseline" dangerouslySetInnerHTML={{ __html: html }} />;
}
