/**
 * Text blocks: a small, safe subset of Markdown, line by line. Headings (#, ##, ###), bulleted and numbered lists,
 * paragraphs, **bold**, *italic* and [links](https://…) (https and mailto only). Nothing becomes raw HTML.
 */
export function Markdown({ text }: { text: string }) {
	const inline = (s: string, key: string) =>
		s.split(/(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
			const k = `${key}-${i}`;
			if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
				return (
					<strong key={k} className="font-semibold">
						{part.slice(2, -2)}
					</strong>
				);
			const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
			if (link) {
				const href = link[2];
				return /^(https:\/\/|mailto:)/i.test(href) ? (
					<a key={k} href={href} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">
						{link[1]}
					</a>
				) : (
					link[1]
				);
			}
			if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={k}>{part.slice(1, -1)}</em>;
			return part;
		});
	type Chunk =
		| { kind: 'h'; level: number; text: string }
		| { kind: 'ul' | 'ol'; items: string[] }
		| { kind: 'p'; lines: string[] };
	const chunks: Chunk[] = [];
	for (const line of text.split('\n')) {
		const h = /^(#{1,3})\s+(.*)$/.exec(line.trim());
		const ul = /^\s*[-*]\s+(.*)$/.exec(line);
		const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		const last = chunks[chunks.length - 1];
		if (!line.trim()) chunks.push({ kind: 'p', lines: [] });
		else if (h) chunks.push({ kind: 'h', level: h[1].length, text: h[2] });
		else if (ul) last?.kind === 'ul' ? last.items.push(ul[1]) : chunks.push({ kind: 'ul', items: [ul[1]] });
		else if (ol) last?.kind === 'ol' ? last.items.push(ol[1]) : chunks.push({ kind: 'ol', items: [ol[1]] });
		else if (last?.kind === 'p') last.lines.push(line);
		else chunks.push({ kind: 'p', lines: [line] });
	}
	const size = { 1: 'text-2xl', 2: 'text-xl', 3: 'text-base' } as Record<number, string>;
	return (
		<div className="flex flex-col gap-2.5 text-[15px] leading-relaxed">
			{chunks.map((c, i) => {
				const key = `md-${i}`;
				if (c.kind === 'h') {
					const H = `h${c.level + 1}` as 'h2' | 'h3' | 'h4';
					return (
						<H key={key} className={`${size[c.level]} font-semibold tracking-tight`}>
							{inline(c.text, key)}
						</H>
					);
				}
				if (c.kind !== 'p') {
					const List = c.kind;
					return (
						<List key={key} className={c.kind === 'ul' ? 'list-disc pl-5' : 'list-decimal pl-5'}>
							{c.items.map((item, j) => (
								<li key={`${key}-${j}`} className="pl-1">
									{inline(item, `${key}-${j}`)}
								</li>
							))}
						</List>
					);
				}
				if (!c.lines.length) return null;
				return (
					<p key={key} className="whitespace-pre-wrap">
						{inline(c.lines.join('\n'), key)}
					</p>
				);
			})}
		</div>
	);
}
