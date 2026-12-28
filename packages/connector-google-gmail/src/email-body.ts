/**
 * Gmail MIME part decoding & quoted-reply stripping (ported from proven multi-client email-body rules).
 * Produces clean Markdown/text bodies without repeated email thread quotes or hidden BCC recipients.
 */

export interface GmailPayloadPart {
	mimeType?: string;
	filename?: string;
	headers?: { name?: string; value?: string }[];
	body?: { data?: string; size?: number; attachmentId?: string };
	parts?: GmailPayloadPart[];
}

export interface ExtractedEmailBody {
	markdown: string;
	snippet: string;
	attachmentNames: string[];
}

/** Decode Gmail's base64url body payload to UTF-8. */
export function decodeBase64Url(data: string | undefined): string {
	if (!data) return '';
	const norm = data.replace(/-/g, '+').replace(/_/g, '/');
	const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
	return Buffer.from(norm + pad, 'base64').toString('utf8');
}

const PLAIN_QUOTE_MARKERS: RegExp[] = [
	/^-{2,}\s*Original Message\s*-{2,}\s*$/im,
	/^-{2,}\s*Forwarded message\s*-{2,}\s*$/im,
	/^From:\s.+\r?\n(?:Sent|Date):\s.+\r?\nTo:\s.+/im,
	/^(?:On|Am|Le|El|Il)\s.{6,120}\b(?:wrote|schrieb|a écrit|escribió|ha scritto):\s*$/im,
	/^_{8,}\s*$/m,
];

/** Strip trailing quoted reply chains from plain-text email bodies. */
export function stripQuotedText(raw: string): string {
	const text = raw.replace(/\r\n/g, '\n').trim();
	if (!text) return '';
	let cut = text.length;
	for (const re of PLAIN_QUOTE_MARKERS) {
		const m = re.exec(text);
		if (m && m.index < cut) cut = m.index;
	}
	const lines = text.slice(0, cut).split('\n');
	// Trim trailing quoted `>` lines if they appear at the end of the reply.
	while (lines.length > 0 && /^>/.test(lines[lines.length - 1]?.trim() ?? '')) {
		lines.pop();
	}
	return lines
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

const HTML_QUOTE_MARKERS: RegExp[] = [
	/<div[^>]+class=["'][^"']*(?:gmail_quote|gmail_attr|yahoo_quoted|moz-cite-prefix|outreach-quote)[^"']*["'][^>]*>/i,
	/<div[^>]+id=["'](?:divRplyFwdMsg|appendonsend|stopSpelling)["'][^>]*>/i,
	/<blockquote\b[^>]*>/i,
	/<hr[^>]+id=["']stopSpelling["'][^>]*>/i,
];

function decodeHtmlEntities(s: string): string {
	return s
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/** Convert HTML email body (stripped of quoted reply blocks) into clean Markdown-friendly text. */
export function htmlToCleanMarkdown(rawHtml: string): string {
	let html = rawHtml.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
	let cut = html.length;
	for (const re of HTML_QUOTE_MARKERS) {
		const m = re.exec(html);
		if (m && m.index < cut) cut = m.index;
	}
	html = html.slice(0, cut);
	const text = decodeHtmlEntities(
		html
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
			.replace(/<li\b[^>]*>/gi, '- ')
			.replace(/<a\b[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
			.replace(/<[^>]+>/g, ''),
	);
	return stripQuotedText(text);
}

/** Recursively extract body text and attachment filenames from a Gmail MIME tree. */
export function extractEmailBody(payload: GmailPayloadPart | undefined, fallbackSnippet = ''): ExtractedEmailBody {
	const plainParts: string[] = [];
	const htmlParts: string[] = [];
	const attachments = new Set<string>();

	const walk = (part: GmailPayloadPart | undefined) => {
		if (!part) return;
		if (part.filename?.trim()) {
			attachments.add(part.filename.trim());
		}
		if (part.parts?.length) {
			for (const child of part.parts) walk(child);
			return;
		}
		const mime = (part.mimeType ?? '').toLowerCase();
		if (mime === 'text/plain' && part.body?.data) {
			plainParts.push(decodeBase64Url(part.body.data));
		} else if (mime === 'text/html' && part.body?.data) {
			htmlParts.push(decodeBase64Url(part.body.data));
		}
	};
	walk(payload);

	const cleaned =
		plainParts.length > 0
			? stripQuotedText(plainParts.join('\n\n'))
			: htmlParts.length > 0
				? htmlToCleanMarkdown(htmlParts.join('\n\n'))
				: fallbackSnippet.trim();

	const body = cleaned || fallbackSnippet.trim();
	const snippet = (fallbackSnippet.trim() || body.replace(/\s+/g, ' ').trim()).slice(0, 240);
	return { markdown: body, snippet, attachmentNames: [...attachments] };
}
