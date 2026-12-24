import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	Api,
	type FeedbackDetailItem,
	listFeedback,
	pullFeedback,
	renderFeedbackSummary,
	resolveFeedback,
} from './index.ts';

const SAMPLE_DETAIL: FeedbackDetailItem = {
	id: 'fb_01test123456789012',
	workspaceId: 'ws_1',
	workspaceSlug: 'steve',
	submitterName: 'Steve',
	submitterEmail: 'steve@example.com',
	appSlug: 'student-budgeting',
	conversationId: 'run_123',
	status: 'open',
	tags: ['wrong_layout', 'bug_or_crash'],
	note: 'Dashboard tables overflow horizontally and overlap.',
	consoleErrorCount: 1,
	hasTranscript: true,
	hasAppSnapshot: true,
	hasScreenshot: true,
	screenshotMime: 'image/png',
	designFindingCount: 1,
	resolutionNote: null,
	linkedPr: null,
	createdAt: '2026-12-24T05:00:00.000Z',
	resolvedAt: null,
	diagnostics: {
		url: 'https://app.sharable.work/w/steve/build/run_123?app=student-budgeting',
		viewport: { width: 1440, height: 900 },
		preview: { width: 710, height: 760 },
		consoleErrors: [
			{
				at: '2026-12-24T04:59:50.000Z',
				kind: 'error',
				message: 'RangeError: Value need to be finite number',
				stack: 'at RelativeTimeFormat.format (<anonymous>)',
			},
		],
	},
	transcriptSnapshot: {
		id: 'run_123',
		title: 'Student Budgeting',
		messages: [
			{ role: 'user', content: 'Build a student budgeting app with a dashboard.' },
			{
				role: 'assistant',
				content: [
					{ type: 'tool_use', id: 'tu_1', name: 'upsert_page', input: { name: 'dashboard' } },
					{ type: 'text', text: 'Created the dashboard.' },
				],
			},
			{
				role: 'user',
				content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: 'Unknown query' }],
			},
		],
	},
	appSnapshot: { app: { slug: 'student-budgeting' }, pages: {} },
	designReview: {
		ok: false,
		summary: '1 thing to polish.',
		findings: [
			{
				check: 'dashboard_no_summary',
				where: 'the Budget Dashboard page',
				problem: 'It has no summary numbers or charts.',
				fix: 'upsert_page dashboard: add KPI metrics.',
			},
		],
	},
};

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('CLI feedback review workflow', () => {
	it('renders an agent-ready summary.md with errors, design review, and tool timeline', () => {
		const md = renderFeedbackSummary(SAMPLE_DETAIL, 'screenshot.png');
		expect(md).toContain('# Session Feedback: fb_01test123456789012');
		expect(md).toContain('Dashboard tables overflow horizontally and overlap.');
		expect(md).toContain('Preview iframe:** 710 × 760');
		expect(md).toContain('RangeError: Value need to be finite number');
		expect(md).toContain('`dashboard_no_summary`');
		expect(md).toContain('`upsert_page`');
		expect(md).toContain('[ERROR: "Unknown query"]');
		expect(md).toContain('`screenshot.png`');
	});

	it('lists, pulls a full review bundle, and resolves feedback via the ops API', async () => {
		const calls: { method: string; url: string; body?: string }[] = [];
		const api = new Api({ url: 'https://api.sharable.test', token: 'ops-secret' }, async (url, init) => {
			calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? String(init.body) : undefined });
			if (url.endsWith('/api/ops/v1/feedback?status=open')) {
				return new Response(JSON.stringify({ items: [SAMPLE_DETAIL] }), { status: 200 });
			}
			if (url.endsWith(`/api/ops/v1/feedback/${SAMPLE_DETAIL.id}`)) {
				if (init?.method === 'PATCH') {
					return new Response(
						JSON.stringify({ ...SAMPLE_DETAIL, status: 'fixed', linkedPr: 'https://github.com/org/repo/pull/79' }),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify(SAMPLE_DETAIL), { status: 200 });
			}
			if (url.endsWith(`/api/ops/v1/feedback/${SAMPLE_DETAIL.id}/screenshot`)) {
				return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
			}
			return new Response('not found', { status: 404 });
		});

		const items = await listFeedback(api, { status: 'open' });
		expect(items).toHaveLength(1);
		expect(items[0].id).toBe(SAMPLE_DETAIL.id);

		const dir = await mkdtemp(join(tmpdir(), 'sharable-fb-'));
		try {
			const pulled = await pullFeedback(api, SAMPLE_DETAIL.id, dir);
			expect(pulled.files.sort()).toEqual(['app-snapshot.json', 'screenshot.png', 'summary.md', 'transcript.json']);
			expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain('RangeError: Value need to be finite number');
			expect(JSON.parse(await readFile(join(dir, 'transcript.json'), 'utf8')).id).toBe('run_123');
			expect(JSON.parse(await readFile(join(dir, 'app-snapshot.json'), 'utf8')).app.slug).toBe('student-budgeting');
			expect(new Uint8Array(await readFile(join(dir, 'screenshot.png')))).toEqual(PNG_BYTES);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}

		const resolved = await resolveFeedback(api, SAMPLE_DETAIL.id, {
			status: 'fixed',
			linkedPr: 'https://github.com/org/repo/pull/79',
			resolutionNote: 'Fixed overflow.',
		});
		expect(resolved.status).toBe('fixed');
		expect(resolved.linkedPr).toBe('https://github.com/org/repo/pull/79');
		expect(calls.some((c) => c.method === 'PATCH')).toBe(true);
	});
});
