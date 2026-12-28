/**
 * Resilient Google Docs Gemini Notes parser (Calendar-first, multi-tab aware).
 * Focuses on concise meeting summary notes + structured action items by default,
 * with opt-in raw transcript tab parsing when `includeRawTranscript` is enabled.
 */
import { createHash } from 'node:crypto';

export interface GoogleDocTextRun {
	content?: string;
	textStyle?: { bold?: boolean; italic?: boolean; strikethrough?: boolean; link?: { url?: string } };
}

export interface GoogleDocParagraphElement {
	textRun?: GoogleDocTextRun;
	person?: { personProperties?: { name?: string; email?: string } };
}

export interface GoogleDocParagraph {
	elements?: GoogleDocParagraphElement[];
	paragraphStyle?: { namedStyleType?: string };
	bullet?: { listId?: string; nestingLevel?: number };
}

export interface GoogleDocStructuralElement {
	paragraph?: GoogleDocParagraph;
}

export interface GoogleDocListProperties {
	nestingLevels?: { glyphType?: string; glyphSymbol?: string }[];
}

export interface GoogleDocBody {
	body?: { content?: GoogleDocStructuralElement[] };
	lists?: Record<string, { listProperties?: GoogleDocListProperties }>;
}

export interface GoogleDocTab {
	tabProperties?: { title?: string; index?: number };
	documentTab?: GoogleDocBody;
}

export interface GoogleDoc {
	documentId?: string;
	title?: string;
	body?: { content?: GoogleDocStructuralElement[] };
	lists?: Record<string, { listProperties?: GoogleDocListProperties }>;
	tabs?: GoogleDocTab[];
}

export interface ParsedActionItem {
	id: string;
	text: string;
	assignees: string[];
}

export interface ParsedMeetingDoc {
	summaryMarkdown: string;
	snippet: string;
	actionItems: ParsedActionItem[];
	transcriptMarkdown: string | null;
	hasNotes: boolean;
	hasTranscript: boolean;
}

const INVISIBLE_RE = /[\ufffc\ufffd]|\p{Cf}|\p{Co}/gu;
const FOOTER_PATTERNS = [
	/^you should review gemini'?s notes/i,
	/^gemini can make mistakes/i,
	/^notes by gemini\s*$/i,
	/^please review these notes/i,
];
const TRANSCRIPT_TIMESTAMP_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

function cleanText(raw: string): string {
	return raw.replace(INVISIBLE_RE, '').replaceAll('\u000b', '\n');
}

function paragraphPlainText(p: GoogleDocParagraph): string {
	let out = '';
	for (const el of p.elements ?? []) {
		if (el.textRun?.content) out += cleanText(el.textRun.content);
		else if (el.person?.personProperties?.name) out += el.person.personProperties.name;
	}
	return out.replace(/\n+$/, '').trim();
}

function paragraphMarkdown(p: GoogleDocParagraph): string {
	let out = '';
	for (const el of p.elements ?? []) {
		if (el.person?.personProperties?.name) {
			out += el.person.personProperties.name;
			continue;
		}
		if (!el.textRun?.content) continue;
		const text = cleanText(el.textRun.content).replace(/\n+$/, '');
		if (!text) continue;
		let piece = text;
		const style = el.textRun.textStyle;
		if (style?.link?.url) piece = `[${piece}](${style.link.url})`;
		if (style?.bold) piece = `**${piece}**`;
		if (style?.italic) piece = `*${piece}*`;
		if (style?.strikethrough) piece = `~~${piece}~~`;
		out += piece;
	}
	return out.trim();
}

function isChecklist(p: GoogleDocParagraph, lists: GoogleDocBody['lists']): boolean {
	if (!p.bullet?.listId) return false;
	const level = p.bullet.nestingLevel ?? 0;
	const glyph = lists?.[p.bullet.listId]?.listProperties?.nestingLevels?.[level];
	if (!glyph) return false;
	return glyph.glyphType === 'GLYPH_TYPE_UNSPECIFIED' || glyph.glyphSymbol === '☐' || glyph.glyphSymbol === '☑';
}

function isHeading(style: string | undefined): boolean {
	return Boolean(
		style &&
			(style === 'SUBTITLE' ||
				style === 'HEADING_1' ||
				style === 'HEADING_2' ||
				style === 'HEADING_3' ||
				style === 'HEADING_4'),
	);
}

function parseTaskAssignees(text: string): { assignees: string[]; clean: string } {
	const m = /^\[([^\]]+)\]\s*(.+)$/.exec(text.trim());
	if (!m) return { assignees: [], clean: text.trim() };
	const assignees = m[1]
		.split(/[,&]/)
		.map((s) => s.trim())
		.filter(Boolean);
	return { assignees, clean: m[2].trim() };
}

interface ParsedNotesTab {
	title: string;
	sections: { heading: string; lines: string[]; isList: boolean }[];
	actionItems: ParsedActionItem[];
	plainFallback: string;
}

function parseNotesTab(title: string, doc: GoogleDocBody, eventId: string): ParsedNotesTab {
	const sections: { heading: string; lines: string[]; isList: boolean }[] = [];
	const actionItems: ParsedActionItem[] = [];
	const seenTasks = new Set<string>();
	const allPlain: string[] = [];
	let current: { heading: string; lines: string[]; isList: boolean } | undefined;

	for (const el of doc.body?.content ?? []) {
		const p = el.paragraph;
		if (!p) continue;
		const plain = paragraphPlainText(p);
		if (!plain) continue;
		if (FOOTER_PATTERNS.some((re) => re.test(plain))) break;
		allPlain.push(plain);

		const style = p.paragraphStyle?.namedStyleType;
		if (style === 'TITLE') continue;
		if (isHeading(style)) {
			current = { heading: plain, lines: [], isList: false };
			sections.push(current);
			continue;
		}
		if (!current) {
			current = { heading: 'Summary', lines: [], isList: false };
			sections.push(current);
		}

		const md = paragraphMarkdown(p) || plain;
		if (p.bullet) {
			current.isList = true;
			const indent = '  '.repeat(p.bullet.nestingLevel ?? 0);
			const checklist = isChecklist(p, doc.lists);
			current.lines.push(`${indent}${checklist ? '- [ ]' : '-'} ${md}`);
			if (checklist && (p.bullet.nestingLevel ?? 0) === 0) {
				const { assignees, clean } = parseTaskAssignees(plain);
				const hash = createHash('sha256').update(clean.toLowerCase()).digest('hex').slice(0, 16);
				const id = `${eventId}/task/${hash}`;
				if (!seenTasks.has(id)) {
					seenTasks.add(id);
					actionItems.push({ id, text: clean, assignees });
				}
			}
		} else {
			current.lines.push(md);
		}
	}

	return {
		title,
		sections: sections.filter((s) => s.lines.length > 0),
		actionItems,
		plainFallback: allPlain.join('\n\n'),
	};
}

function parseTranscriptTab(doc: GoogleDocBody): { entries: { speaker: string; time: string; text: string }[] } {
	const lines = (doc.body?.content ?? [])
		.map((el) => (el.paragraph ? paragraphPlainText(el.paragraph) : ''))
		.filter(Boolean);
	const entries: { speaker: string; time: string; text: string }[] = [];
	for (let i = 0; i < lines.length - 1; i++) {
		if (TRANSCRIPT_TIMESTAMP_RE.test(lines[i + 1] ?? '') && lines[i + 2]) {
			entries.push({ speaker: lines[i]!, time: lines[i + 1]!, text: lines[i + 2]! });
			i += 2;
		}
	}
	return { entries };
}

function tabScore(title: string): number {
	const t = title.trim().toLowerCase();
	if (t === 'notes') return 3;
	if (t === 'full notes') return 2;
	if (t.includes('notes')) return 1;
	return 0;
}

/** Parse a multi-tab or single-body Gemini Notes Google Doc into summary Markdown, action items, and opt-in transcript. */
export function parseGeminiNotesDoc(
	doc: GoogleDoc,
	eventId: string,
	opts: { includeRawTranscript?: boolean } = {},
): ParsedMeetingDoc {
	const rawTabs: { title: string; index: number; body: GoogleDocBody }[] = doc.tabs?.length
		? doc.tabs
				.filter((t) => Boolean(t.documentTab))
				.map((t, idx) => ({
					title: t.tabProperties?.title ?? `Tab ${idx + 1}`,
					index: t.tabProperties?.index ?? idx,
					body: t.documentTab!,
				}))
		: [{ title: 'Notes', index: 0, body: { body: doc.body, lists: doc.lists } }];

	const notesTabs: (ParsedNotesTab & { index: number })[] = [];
	let transcriptMarkdown: string | null = null;
	let hasTranscript = false;

	for (const tab of rawTabs) {
		const lower = tab.title.trim().toLowerCase();
		const parsedNotes = parseNotesTab(tab.title, tab.body, eventId);
		const transcriptProbe = parseTranscriptTab(tab.body);
		const isTranscript =
			lower === 'transcript' || (parsedNotes.sections.length === 0 && transcriptProbe.entries.length >= 3);
		if (isTranscript) {
			hasTranscript = transcriptProbe.entries.length > 0 || parsedNotes.plainFallback.length > 0;
			if (opts.includeRawTranscript) {
				transcriptMarkdown = transcriptProbe.entries.length
					? transcriptProbe.entries.map((e) => `**${e.speaker}** (${e.time})\n${e.text}`).join('\n\n')
					: parsedNotes.plainFallback || null;
			}
			continue;
		}
		notesTabs.push({ ...parsedNotes, index: tab.index });
	}

	notesTabs.sort(
		(a, b) => tabScore(b.title) - tabScore(a.title) || b.sections.length - a.sections.length || a.index - b.index,
	);

	const mergedSections: { heading: string; lines: string[] }[] = [];
	const seenHeadings = new Set<string>();
	const actionItems: ParsedActionItem[] = [];
	const seenTasks = new Set<string>();

	for (const tab of notesTabs) {
		for (const sec of tab.sections) {
			const normHeading = sec.heading.trim().toLowerCase();
			if (seenHeadings.has(normHeading)) continue;
			seenHeadings.add(normHeading);
			mergedSections.push({ heading: sec.heading, lines: sec.lines });
		}
		for (const task of tab.actionItems) {
			if (seenTasks.has(task.id)) continue;
			seenTasks.add(task.id);
			actionItems.push(task);
		}
	}

	let summaryMarkdown = '';
	if (mergedSections.length > 0) {
		summaryMarkdown = mergedSections.map((s) => `### ${s.heading}\n${s.lines.join('\n')}`).join('\n\n');
	} else if (notesTabs[0]?.plainFallback) {
		summaryMarkdown = `### Notes\n${notesTabs[0].plainFallback}`;
	}

	const snippet = summaryMarkdown
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_`[\]]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 240);

	return {
		summaryMarkdown,
		snippet,
		actionItems,
		transcriptMarkdown: opts.includeRawTranscript ? transcriptMarkdown : null,
		hasNotes: summaryMarkdown.length > 0,
		hasTranscript,
	};
}
