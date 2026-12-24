/**
 * Operator feedback review helpers for `sharable feedback list | pull | resolve`.
 * Runs under plain Node 24 (type stripping only — no parameter properties or enums).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Api, Credentials } from './index.ts';
import { CliError, loadCredentials } from './index.ts';

export interface FeedbackSummaryItem {
	id: string;
	workspaceId: string;
	workspaceSlug?: string;
	submitterName?: string;
	submitterEmail?: string;
	appSlug: string | null;
	conversationId: string | null;
	status: string;
	tags: string[];
	note: string;
	consoleErrorCount: number;
	hasTranscript: boolean;
	hasAppSnapshot: boolean;
	hasScreenshot: boolean;
	screenshotMime: string | null;
	designFindingCount: number | null;
	resolutionNote: string | null;
	linkedPr: string | null;
	createdAt: string;
	resolvedAt: string | null;
}

export interface FeedbackDetailItem extends FeedbackSummaryItem {
	diagnostics: {
		url?: string;
		viewport?: { width: number; height: number };
		preview?: { width: number; height: number };
		activeScreen?: Record<string, unknown>;
		buildSha?: string;
		userAgent?: string;
		consoleErrors?: { at: string; kind: string; message: string; stack?: string }[];
	};
	transcriptSnapshot: {
		id?: string;
		title?: string;
		appSlug?: string | null;
		messages?: { role: string; content: unknown }[];
	} | null;
	appSnapshot: Record<string, unknown> | null;
	designReview: {
		ok: boolean;
		summary: string;
		findings: { check: string; where: string; problem: string; fix: string }[];
	} | null;
}

export async function loadFeedbackCredentials(): Promise<Credentials> {
	if (process.env.SHARABLE_OPS_TOKEN) {
		let fallbackUrl = 'http://localhost:4000';
		try {
			fallbackUrl = (await loadCredentials()).url;
		} catch {
			// No saved credentials file; rely on SHARABLE_URL or default.
		}
		return {
			url: process.env.SHARABLE_URL ?? fallbackUrl,
			token: process.env.SHARABLE_OPS_TOKEN,
		};
	}
	return loadCredentials();
}

export async function listFeedback(
	api: Api,
	opts: { status?: string; workspace?: string; tag?: string; limit?: number } = {},
): Promise<FeedbackSummaryItem[]> {
	const q = new URLSearchParams();
	if (opts.status) q.set('status', opts.status);
	if (opts.workspace) q.set('workspace', opts.workspace);
	if (opts.tag) q.set('tag', opts.tag);
	if (opts.limit) q.set('limit', String(opts.limit));
	const suffix = q.size ? `?${q.toString()}` : '';
	const res = await api.request<{ items: FeedbackSummaryItem[] }>('GET', `/api/ops/v1/feedback${suffix}`);
	return res.items;
}

function extForMime(mime: string | null): string {
	switch (mime) {
		case 'image/jpeg':
			return 'jpg';
		case 'image/webp':
			return 'webp';
		case 'image/gif':
			return 'gif';
		default:
			return 'png';
	}
}

interface ToolCallEntry {
	id: string;
	name: string;
	inputPreview: string;
	isError?: boolean;
	errorPreview?: string;
}

function compactJsonPreview(v: unknown, max = 140): string {
	try {
		const s = JSON.stringify(v);
		return s.length > max ? `${s.slice(0, max - 1)}…` : s;
	} catch {
		return String(v).slice(0, max);
	}
}

/** Render a concise, agent-ready Markdown brief from a full feedback detail record. */
export function renderFeedbackSummary(detail: FeedbackDetailItem, screenshotFile?: string): string {
	const lines: string[] = [];
	lines.push(`# Session Feedback: ${detail.id}`);
	lines.push('');
	lines.push(`- **Status:** ${detail.status}`);
	lines.push(`- **Created:** ${detail.createdAt}`);
	if (detail.workspaceSlug) lines.push(`- **Workspace:** ${detail.workspaceSlug}`);
	if (detail.submitterName || detail.submitterEmail) {
		lines.push(`- **Submitted by:** ${[detail.submitterName, detail.submitterEmail].filter(Boolean).join(' ')}`);
	}
	if (detail.appSlug) lines.push(`- **App:** \`${detail.appSlug}\``);
	if (detail.conversationId) lines.push(`- **Conversation:** \`${detail.conversationId}\``);
	if (detail.tags.length) lines.push(`- **Tags:** ${detail.tags.map((t) => `\`${t}\``).join(', ')}`);
	if (detail.linkedPr) lines.push(`- **Linked PR:** ${detail.linkedPr}`);
	if (detail.resolutionNote) lines.push(`- **Resolution note:** ${detail.resolutionNote}`);
	lines.push('');

	lines.push('## User Note');
	lines.push('');
	lines.push(detail.note ? detail.note : '_(No text note provided.)_');
	lines.push('');

	const diag = detail.diagnostics ?? {};
	lines.push('## Diagnostics');
	lines.push('');
	if (diag.url) lines.push(`- **URL:** ${diag.url}`);
	if (diag.viewport) lines.push(`- **Viewport:** ${diag.viewport.width} × ${diag.viewport.height}`);
	if (diag.preview) lines.push(`- **Preview iframe:** ${diag.preview.width} × ${diag.preview.height}`);
	if (diag.activeScreen) lines.push(`- **Active screen:** \`${compactJsonPreview(diag.activeScreen, 240)}\``);
	if (diag.buildSha) lines.push(`- **Build SHA:** \`${diag.buildSha}\``);
	if (diag.userAgent) lines.push(`- **User-Agent:** ${diag.userAgent}`);
	if (screenshotFile) lines.push(`- **Screenshot:** \`${screenshotFile}\``);
	if (detail.transcriptSnapshot) lines.push('- **Full transcript:** `transcript.json`');
	if (detail.appSnapshot) lines.push('- **App snapshot:** `app-snapshot.json`');
	lines.push('');

	const errors = diag.consoleErrors ?? [];
	if (errors.length > 0) {
		lines.push(`## Browser Console Errors (${errors.length})`);
		lines.push('');
		for (const e of errors) {
			lines.push(`### [${e.kind}] ${e.at}`);
			lines.push('');
			lines.push('```text');
			lines.push(e.message);
			if (e.stack) lines.push(e.stack);
			lines.push('```');
			lines.push('');
		}
	}

	if (detail.designReview) {
		lines.push(
			`## Design Review Snapshot (${detail.designReview.ok ? 'clean' : `${detail.designReview.findings.length} findings`})`,
		);
		lines.push('');
		if (detail.designReview.findings.length === 0) {
			lines.push('_No design review findings._');
		} else {
			for (const f of detail.designReview.findings) {
				lines.push(`- **\`${f.check}\`** (${f.where}): ${f.problem}`);
				lines.push(`  - Suggested fix: ${f.fix}`);
			}
		}
		lines.push('');
	}

	const msgs = detail.transcriptSnapshot?.messages;
	if (Array.isArray(msgs) && msgs.length > 0) {
		lines.push('## Conversation & Tool Timeline');
		lines.push('');
		const toolById = new Map<string, ToolCallEntry>();
		const timeline: { text: string; toolId?: string }[] = [];
		for (const msg of msgs) {
			if (msg.role === 'user') {
				if (typeof msg.content === 'string') {
					timeline.push({ text: `- **User:** ${msg.content.replace(/\s+/g, ' ').slice(0, 260)}` });
				} else if (Array.isArray(msg.content)) {
					for (const part of msg.content as Record<string, unknown>[]) {
						if (part.type === 'tool_result' && typeof part.tool_use_id === 'string') {
							const entry = toolById.get(part.tool_use_id);
							if (entry && part.is_error) {
								entry.isError = true;
								entry.errorPreview = compactJsonPreview(part.content, 200);
							}
						} else if (part.type === 'text' && typeof part.text === 'string') {
							timeline.push({ text: `- **User:** ${part.text.replace(/\s+/g, ' ').slice(0, 260)}` });
						}
					}
				}
			} else if (msg.role === 'assistant' && Array.isArray(msg.content)) {
				const textParts: string[] = [];
				const calls: ToolCallEntry[] = [];
				for (const part of msg.content as Record<string, unknown>[]) {
					if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
						textParts.push(part.text.trim());
					} else if (part.type === 'tool_use' && typeof part.name === 'string') {
						const entry: ToolCallEntry = {
							id: String(part.id ?? ''),
							name: part.name,
							inputPreview: compactJsonPreview(part.input, 140),
						};
						if (entry.id) toolById.set(entry.id, entry);
						calls.push(entry);
					}
				}
				if (calls.length > 0) {
					for (const c of calls) {
						timeline.push({ text: `- **Tool** \`${c.name}\` \`${c.inputPreview}\``, toolId: c.id });
					}
				}
				if (textParts.length > 0) {
					timeline.push({ text: `- **Assistant:** ${textParts.join(' ').replace(/\s+/g, ' ').slice(0, 280)}` });
				}
			}
		}
		for (const item of timeline) {
			const entry = item.toolId ? toolById.get(item.toolId) : undefined;
			lines.push(entry?.isError ? `${item.text} **[ERROR: ${entry.errorPreview}]**` : item.text);
		}
		lines.push('');
	}

	return lines.join('\n');
}

export async function pullFeedback(
	api: Api,
	id: string,
	dir: string,
): Promise<{ dir: string; files: string[]; detail: FeedbackDetailItem }> {
	if (!id) throw new CliError('Which submission? `sharable feedback pull <id>`');
	const detail = await api.request<FeedbackDetailItem>('GET', `/api/ops/v1/feedback/${encodeURIComponent(id)}`);
	await mkdir(dir, { recursive: true });
	const files: string[] = [];

	let screenshotFile: string | undefined;
	if (detail.hasScreenshot) {
		const bytes = await api.requestBytes('GET', `/api/ops/v1/feedback/${encodeURIComponent(id)}/screenshot`);
		screenshotFile = `screenshot.${extForMime(detail.screenshotMime)}`;
		await writeFile(join(dir, screenshotFile), bytes);
		files.push(screenshotFile);
	}

	if (detail.transcriptSnapshot) {
		await writeFile(join(dir, 'transcript.json'), JSON.stringify(detail.transcriptSnapshot, null, 2));
		files.push('transcript.json');
	}

	if (detail.appSnapshot) {
		await writeFile(join(dir, 'app-snapshot.json'), JSON.stringify(detail.appSnapshot, null, 2));
		files.push('app-snapshot.json');
	}

	const summary = renderFeedbackSummary(detail, screenshotFile);
	await writeFile(join(dir, 'summary.md'), summary);
	files.unshift('summary.md');

	return { dir, files, detail };
}

export async function resolveFeedback(
	api: Api,
	id: string,
	patch: { status?: string; resolutionNote?: string; linkedPr?: string },
): Promise<FeedbackSummaryItem> {
	if (!id) throw new CliError('Which submission? `sharable feedback resolve <id> --status fixed`');
	return api.request<FeedbackSummaryItem>('PATCH', `/api/ops/v1/feedback/${encodeURIComponent(id)}`, {
		...(patch.status !== undefined ? { status: patch.status } : {}),
		...(patch.resolutionNote !== undefined ? { resolutionNote: patch.resolutionNote } : {}),
		...(patch.linkedPr !== undefined ? { linkedPr: patch.linkedPr } : {}),
	});
}
