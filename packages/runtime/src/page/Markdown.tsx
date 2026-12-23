/**
 * Text blocks: safe React Markdown renderer (headings, lists, blockquotes, fenced code, tables, horizontal rules,
 * **bold**, *italic*, `code` and [links](https://…|mailto:…)). Delegates to `@sharablework/ui`'s `MarkdownContent`.
 */
import { MarkdownContent } from '@sharablework/ui';

export function Markdown({ text }: { text: string }) {
	return <MarkdownContent text={text} size="md" />;
}
