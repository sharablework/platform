/** Text in the Studio (admin requests, the assistant's replies): a small, safe Markdown subset like the runtime's text blocks. */
import { Anchor, Code, Stack, Text, Title } from '@mantine/core';

/** A little markdown, safely: headings, bullet lists, bold, and paragraphs. No HTML. */
const SAFE_HREF = /^(https:\/\/|mailto:|http:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$))/i;

/**
 * Text blocks: a small, safe subset of Markdown, line by line. Headings (#, ##, ###), bulleted and numbered lists,
 * paragraphs, **bold**, *italic*, `code`, [links](https://…) and bare https://… URLs. Nothing becomes raw HTML. A
 * numbered list split by blank lines keeps counting.
 */
export function Markdown({ text }: { text: string }) {
	const inline = (s: string, key: string) =>
		s.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+)/g).map((part, i) => {
			const k = `${key}-${i}`;
			if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <b key={k}>{part.slice(2, -2)}</b>;
			if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
				return <Code key={k}>{part.slice(1, -1)}</Code>;
			const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
			if (link) {
				const href = link[2];
				return SAFE_HREF.test(href) ? (
					<Anchor key={k} href={href} target="_blank" rel="noreferrer">
						{link[1]}
					</Anchor>
				) : (
					link[1]
				);
			}
			if (/^https?:\/\//i.test(part)) {
				const href = part.replace(/[.,;:!?]+$/, '');
				const trail = part.slice(href.length);
				if (SAFE_HREF.test(href))
					return (
						<span key={k}>
							<Anchor href={href} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>
								{href}
							</Anchor>
							{trail}
						</span>
					);
			}
			if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <i key={k}>{part.slice(1, -1)}</i>;
			return part;
		});
	type Chunk =
		| { kind: 'h'; level: number; text: string }
		| { kind: 'ul' | 'ol'; items: string[]; start?: number }
		| { kind: 'p'; lines: string[] };
	const chunks: Chunk[] = [];
	for (const line of text.split('\n')) {
		const h = /^(#{1,3})\s+(.*)$/.exec(line.trim());
		const ul = /^\s*[-*]\s+(.*)$/.exec(line);
		const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
		const last = chunks[chunks.length - 1];
		if (!line.trim()) chunks.push({ kind: 'p', lines: [] });
		else if (h) chunks.push({ kind: 'h', level: h[1].length, text: h[2] });
		else if (ul) last?.kind === 'ul' ? last.items.push(ul[1]) : chunks.push({ kind: 'ul', items: [ul[1]] });
		else if (ol)
			last?.kind === 'ol' ? last.items.push(ol[2]) : chunks.push({ kind: 'ol', items: [ol[2]], start: Number(ol[1]) });
		else if (last?.kind === 'p') last.lines.push(line);
		else chunks.push({ kind: 'p', lines: [line] });
	}
	return (
		<Stack gap="xs">
			{chunks.map((c, i) => {
				const key = `md-${i}`;
				if (c.kind === 'h')
					return (
						<Title key={key} order={(c.level + 2) as 3 | 4 | 5}>
							{inline(c.text, key)}
						</Title>
					);
				if (c.kind !== 'p') {
					const List = c.kind;
					return (
						<List key={key} start={c.kind === 'ol' ? c.start : undefined} style={{ margin: 0, paddingLeft: 20 }}>
							{c.items.map((item, j) => (
								<li key={`${key}-${j}`}>
									<Text size="sm" span>
										{inline(item, `${key}-${j}`)}
									</Text>
								</li>
							))}
						</List>
					);
				}
				if (!c.lines.length) return null;
				return (
					<Text key={key} size="sm" style={{ whiteSpace: 'pre-wrap' }}>
						{inline(c.lines.join('\n'), key)}
					</Text>
				);
			})}
		</Stack>
	);
}
