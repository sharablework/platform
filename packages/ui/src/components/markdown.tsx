/**
 * Safe, pure-React Markdown renderer (no raw HTML, no external parser): headings (#..###), bulleted and numbered
 * lists, blockquotes, fenced code blocks, horizontal rules, GFM pipe tables, paragraphs, **bold**, *italic*,
 * `inline code`, and [links](https://…|mailto:…).
 */
import type { ReactNode } from 'react';
import { cn } from '../cn.ts';

function renderInline(s: string, key: string): ReactNode[] {
	return s.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
		const k = `${key}-${i}`;
		if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
			return (
				<code key={k} className="rounded bg-subtle px-1 py-0.5 font-mono text-[0.88em] text-fg">
					{part.slice(1, -1)}
				</code>
			);
		}
		if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
			return (
				<strong key={k} className="font-semibold">
					{part.slice(2, -2)}
				</strong>
			);
		}
		const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
		if (link) {
			const href = link[2];
			return /^(https:\/\/|mailto:)/i.test(href) ? (
				<a
					key={k}
					href={href}
					target="_blank"
					rel="noreferrer"
					onClick={(e) => e.stopPropagation()}
					className="text-accent underline underline-offset-2"
				>
					{link[1]}
				</a>
			) : (
				link[1]
			);
		}
		if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={k}>{part.slice(1, -1)}</em>;
		return part;
	});
}

type Chunk =
	| { kind: 'h'; level: number; text: string }
	| { kind: 'ul' | 'ol'; items: string[] }
	| { kind: 'quote'; lines: string[] }
	| { kind: 'code'; lang?: string; lines: string[] }
	| { kind: 'table'; headers: string[]; rows: string[][] }
	| { kind: 'hr' }
	| { kind: 'p'; lines: string[] };

const isTableRow = (line: string) => /^\|.+\|$/.test(line.trim());
const isTableSep = (line: string) => /^\|(\s*:?-{3,}:?\s*\|)+$/.test(line.trim());
const splitCells = (line: string) =>
	line
		.trim()
		.slice(1, -1)
		.split('|')
		.map((c) => c.trim());

function parseChunks(text: string): Chunk[] {
	const chunks: Chunk[] = [];
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const trimmed = line.trim();

		// Fenced code block
		const fence = /^```([a-z0-9_-]*)\s*$/i.exec(trimmed);
		if (fence) {
			const codeLines: string[] = [];
			i++;
			while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
				codeLines.push(lines[i]);
				i++;
			}
			i++; // skip closing fence
			chunks.push({ kind: 'code', lang: fence[1] || undefined, lines: codeLines });
			continue;
		}

		// Pipe table
		if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
			const headers = splitCells(line);
			const rows: string[][] = [];
			i += 2;
			while (i < lines.length && isTableRow(lines[i])) {
				rows.push(splitCells(lines[i]));
				i++;
			}
			chunks.push({ kind: 'table', headers, rows });
			continue;
		}

		// Horizontal rule
		if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
			chunks.push({ kind: 'hr' });
			i++;
			continue;
		}

		const h = /^(#{1,3})\s+(.*)$/.exec(trimmed);
		const ul = /^\s*[-*]\s+(.*)$/.exec(line);
		const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		const qt = /^\s*>\s?(.*)$/.exec(line);
		const last = chunks[chunks.length - 1];

		if (!trimmed) {
			chunks.push({ kind: 'p', lines: [] });
		} else if (h) {
			chunks.push({ kind: 'h', level: h[1].length, text: h[2] });
		} else if (qt) {
			if (last?.kind === 'quote') last.lines.push(qt[1]);
			else chunks.push({ kind: 'quote', lines: [qt[1]] });
		} else if (ul) {
			if (last?.kind === 'ul') last.items.push(ul[1]);
			else chunks.push({ kind: 'ul', items: [ul[1]] });
		} else if (ol) {
			if (last?.kind === 'ol') last.items.push(ol[1]);
			else chunks.push({ kind: 'ol', items: [ol[1]] });
		} else if (last?.kind === 'p') {
			last.lines.push(line);
		} else {
			chunks.push({ kind: 'p', lines: [line] });
		}
		i++;
	}
	return chunks;
}

/** Strip markdown punctuation into a clean single-line string for compact grid/card previews. */
export function markdownPlainText(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^\s*>\s?/gm, '')
		.replace(/^\s*[-*+]\s+/gm, '')
		.replace(/^\s*\d+[.)]\s+/gm, '')
		.replace(/(\*\*|__|\*|_)/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

export function MarkdownContent({
	text,
	size = 'md',
	className,
}: {
	text: string;
	size?: 'sm' | 'md';
	className?: string;
}) {
	const chunks = parseChunks(text);
	const hSize: Record<number, string> =
		size === 'sm'
			? { 1: 'text-base', 2: 'text-[15px]', 3: 'text-sm' }
			: { 1: 'text-2xl', 2: 'text-xl', 3: 'text-base' };
	return (
		<div
			className={cn(
				'flex flex-col gap-2 leading-relaxed text-fg',
				size === 'sm' ? 'text-sm' : 'text-[15px]',
				className,
			)}
		>
			{chunks.map((c, i) => {
				const key = `md-${i}`;
				if (c.kind === 'h') {
					const H = `h${c.level + 1}` as 'h2' | 'h3' | 'h4';
					return (
						<H key={key} className={cn(hSize[c.level], 'font-semibold tracking-tight')}>
							{renderInline(c.text, key)}
						</H>
					);
				}
				if (c.kind === 'hr') return <hr key={key} className="my-1 h-px border-0 bg-line" />;
				if (c.kind === 'quote') {
					return (
						<blockquote key={key} className="border-l-2 border-line-strong pl-3 text-muted italic">
							{renderInline(c.lines.join(' '), key)}
						</blockquote>
					);
				}
				if (c.kind === 'code') {
					return (
						<pre
							key={key}
							className="overflow-x-auto rounded-control border border-line bg-subtle p-3 font-mono text-xs leading-relaxed text-fg"
						>
							<code>{c.lines.join('\n')}</code>
						</pre>
					);
				}
				if (c.kind === 'table') {
					return (
						<div key={key} className="overflow-x-auto rounded-control border border-line">
							<table className="w-full text-left text-xs">
								<thead className="border-b border-line bg-subtle text-muted">
									<tr>
										{c.headers.map((h, hi) => (
											<th key={`${key}-h-${hi}`} className="px-3 py-1.5 font-medium">
												{renderInline(h, `${key}-h-${hi}`)}
											</th>
										))}
									</tr>
								</thead>
								<tbody className="divide-y divide-line">
									{c.rows.map((r, ri) => (
										<tr key={`${key}-r-${ri}`}>
											{c.headers.map((_, ci) => (
												<td key={`${key}-r-${ri}-c-${ci}`} className="px-3 py-1.5">
													{renderInline(r[ci] ?? '', `${key}-r-${ri}-c-${ci}`)}
												</td>
											))}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					);
				}
				if (c.kind === 'ul' || c.kind === 'ol') {
					const List = c.kind;
					return (
						<List key={key} className={c.kind === 'ul' ? 'list-disc pl-5' : 'list-decimal pl-5'}>
							{c.items.map((item, j) => (
								<li key={`${key}-${j}`} className="pl-1">
									{renderInline(item, `${key}-${j}`)}
								</li>
							))}
						</List>
					);
				}
				if (c.kind !== 'p' || !c.lines.length) return null;
				return (
					<p key={key} className="whitespace-pre-wrap">
						{renderInline(c.lines.join('\n'), key)}
					</p>
				);
			})}
		</div>
	);
}
