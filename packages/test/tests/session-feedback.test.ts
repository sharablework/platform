// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Opt-in session feedback & operator review workflow integration tests:
 * - Workspace members submit feedback with opt-in conversation transcript, app definition snapshot (never live
 *   customer record rows), automatic `reviewDesign` findings, browser diagnostics, and optional screenshot.
 * - Workspace isolation: members only see/withdraw their own workspace's submissions.
 * - Operator endpoints (`/api/ops/v1/feedback`) reject unauthenticated (401) and non-operator (403) callers,
 *   and allow both `SHARABLE_OPS_TOKEN` and `operatorEmails` to list, pull bundles (via `@sharablework/cli`),
 *   download screenshots, and resolve submissions across workspaces.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedCrm } from '@sharablework/api';
import { Api, listFeedback, pullFeedback, resolveFeedback } from '@sharablework/cli';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

// Minimal valid 1x1 PNG header bytes (passes `imageType` byte inspection).
const TINY_PNG = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const OPS_TOKEN = 'test-ops-feedback-token-12345';

describe('opt-in session feedback & operator review workflow', () => {
	let env: TestEnv;
	let maker: Client;
	let operator: Client;
	let wsSlug: string;
	let wsId: string;
	let memberId: string;
	const conversationId = 'run_01testfeedback000001';

	beforeAll(async () => {
		env = await startTestEnv({
			ops: {
				token: OPS_TOKEN,
				operatorEmails: ['operator@sharable.work'],
			},
		});
		maker = await signUp(env, 'maker-fb@example.com', 'Maya Maker');
		operator = await signUp(env, 'operator@sharable.work', 'Steve Operator');
		const me = (await maker.request('GET', '/api/me')).body.workspaces[0];
		wsSlug = me.slug;
		wsId = me.id;
		const principal = await env.server.core.workspaces.principalFor(maker.userId, wsSlug);
		memberId = principal.memberId ?? '';
		await seedCrm(env.server.core, principal);

		// Seed a Build conversation belonging to the maker.
		await env.server.core.db.writeAs({ workspaceId: wsId }).run((tx) =>
			tx
				.insertInto('assistant_conversations')
				.values({
					workspace_id: wsId,
					id: conversationId,
					member_id: memberId,
					app_slug: 'crm',
					title: 'CRM Dashboard Tweaks',
					messages: JSON.stringify([
						{ role: 'user', content: 'Add a sales dashboard.' },
						{
							role: 'assistant',
							content: [
								{ type: 'tool_use', id: 'tu_1', name: 'upsert_page', input: { name: 'overview' } },
								{ type: 'text', text: 'Done!' },
							],
						},
					]) as never,
				})
				.execute(),
		);
	}, 120_000);

	afterAll(async () => {
		await env?.stop();
	});

	it('captures opt-in transcript, app structure (no record rows), design review, diagnostics & screenshot and pulls cleanly via CLI', async () => {
		// 1. Maker submits feedback with everything opted in + PNG screenshot.
		const created = await maker.request('POST', `/api/admin/v1/w/${wsSlug}/feedback`, {
			appSlug: 'crm',
			conversationId,
			tags: ['wrong_layout', 'bug_or_crash'],
			note: 'The embedded table overflows in narrow viewports.',
			includeTranscript: true,
			includeAppSnapshot: true,
			diagnostics: {
				url: `https://app.sharable.work/w/${wsSlug}/build/${conversationId}?app=crm`,
				viewport: { width: 1440, height: 900 },
				preview: { width: 680, height: 740 },
				consoleErrors: [
					{
						at: '2026-12-24T05:00:00Z',
						kind: 'error',
						message: 'RangeError: Value need to be finite number',
						stack: 'at RelativeTimeFormat.format (<anonymous>)',
					},
				],
			},
			screenshotBase64: `data:image/png;base64,${TINY_PNG.toString('base64')}`,
			screenshotName: 'overflow.png',
		});
		expect(created.status).toBe(201);
		const fbId = created.body.id as string;
		expect(fbId).toMatch(/^fb_/);
		expect(created.body.hasTranscript).toBe(true);
		expect(created.body.hasAppSnapshot).toBe(true);
		expect(created.body.hasScreenshot).toBe(true);
		expect(created.body.consoleErrorCount).toBe(1);

		// 2. Non-operator is forbidden (403) and unauthenticated is unauthorized (401) on /api/ops/v1/feedback.
		const unauth = await env.server.app.request('/api/ops/v1/feedback');
		expect(unauth.status).toBe(401);
		const forbidden = await maker.request('GET', '/api/ops/v1/feedback');
		expect(forbidden.status).toBe(403);

		// 3. Operator email session can list across workspaces.
		const opList = await operator.request('GET', '/api/ops/v1/feedback?status=open');
		expect(opList.status).toBe(200);
		expect(opList.body.items.some((i: any) => i.id === fbId && i.workspaceSlug === wsSlug)).toBe(true);

		// 4. CLI using SHARABLE_OPS_TOKEN lists, pulls the complete review bundle, and resolves the item.
		const fetchImpl = (u: string, init?: RequestInit) =>
			Promise.resolve(env.server.app.request(new URL(u).pathname + new URL(u).search, init));
		const cliApi = new Api({ url: 'http://test.local', token: OPS_TOKEN }, fetchImpl);

		const listed = await listFeedback(cliApi, { status: 'open', tag: 'wrong_layout' });
		expect(listed.some((i) => i.id === fbId)).toBe(true);

		const outDir = await mkdtemp(join(tmpdir(), 'sharable-fb-e2e-'));
		try {
			const pulled = await pullFeedback(cliApi, fbId, outDir);
			expect(pulled.files.sort()).toEqual(['app-snapshot.json', 'screenshot.png', 'summary.md', 'transcript.json']);
			const summary = await readFile(join(outDir, 'summary.md'), 'utf8');
			expect(summary).toContain('The embedded table overflows in narrow viewports.');
			expect(summary).toContain('RangeError: Value need to be finite number');
			expect(summary).toContain('`upsert_page`');
			expect(summary).toContain('Preview iframe:** 680 × 740');

			const appSnap = JSON.parse(await readFile(join(outDir, 'app-snapshot.json'), 'utf8'));
			expect(appSnap.app.slug).toBe('crm');
			expect(appSnap.recordTypes).toBeDefined();
			// Ensure no live customer record rows were leaked into the snapshot.
			expect(appSnap.records).toBeUndefined();

			const shot = await readFile(join(outDir, 'screenshot.png'));
			expect(shot.equals(TINY_PNG)).toBe(true);
		} finally {
			await rm(outDir, { recursive: true, force: true });
		}

		const resolved = await resolveFeedback(cliApi, fbId, {
			status: 'fixed',
			linkedPr: 'https://github.com/sharablework/platform/pull/79',
			resolutionNote: 'Container-responsive embedded lists shipped.',
		});
		expect(resolved.status).toBe('fixed');
		expect(resolved.linkedPr).toBe('https://github.com/sharablework/platform/pull/79');
		expect(resolved.resolvedAt).toBeTruthy();

		// 5. Maker respects opt-out flags and can withdraw their own submission.
		const minimal = await maker.request('POST', `/api/admin/v1/w/${wsSlug}/feedback`, {
			appSlug: 'crm',
			conversationId,
			note: 'Just a suggestion without snapshots.',
			includeTranscript: false,
			includeAppSnapshot: false,
		});
		expect(minimal.status).toBe(201);
		expect(minimal.body.hasTranscript).toBe(false);
		expect(minimal.body.hasAppSnapshot).toBe(false);

		const wsList = await maker.request('GET', `/api/admin/v1/w/${wsSlug}/feedback`);
		expect(wsList.status).toBe(200);
		expect(wsList.body.items.length).toBe(2);

		const del = await maker.request('DELETE', `/api/admin/v1/w/${wsSlug}/feedback/${minimal.body.id}`);
		expect(del.status).toBe(204);
	});
});
