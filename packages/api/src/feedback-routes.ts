/**
 * Session feedback HTTP routes:
 * - Workspace routes (`/api/admin/v1/w/:ws/feedback`): opt-in session submission, list own, withdraw/delete.
 * - Operator routes (`/api/ops/v1/feedback`): cross-workspace triage, bundle pull, screenshot download, resolve.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Core, FeedbackDiagnostics, SessionFeedbackStatus, SubmitSessionFeedbackInput } from '@sharablework/core';
import { SESSION_FEEDBACK_STATUSES } from '@sharablework/core';
import { ProblemError } from '@sharablework/metadata';
import { type Context, Hono } from 'hono';
import type { Auth } from './auth.ts';
import { type Env, jsonBody } from './context.ts';

const STATUS_SET = new Set<string>(SESSION_FEEDBACK_STATUSES);
const MAX_SCREENSHOT_UPLOAD_BYTES = 6 * 1024 * 1024;

export interface FeedbackOpsConfig {
	/** Static bearer token (`SHARABLE_OPS_TOKEN`) granting cross-workspace operator feedback access. */
	token?: string;
	/**
	 * Lower-cased emails (`SHARABLE_OPERATOR_EMAILS`) whose signed-in sessions have platform-operator access
	 * (Platform operations in Admin and `/api/ops/v1/feedback`).
	 */
	operatorEmails?: string[];
}

function parseOperatorEmails(raw: string | undefined): string[] {
	if (!raw) return [];
	return raw
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
}

/** Whether a signed-in user email belongs to the configured platform-operator allowlist (`SHARABLE_OPERATOR_EMAILS`). */
export function isPlatformOperatorEmail(email: string | undefined | null, config: FeedbackOpsConfig = {}): boolean {
	if (!email) return false;
	const allowlist = new Set(
		(config.operatorEmails ?? parseOperatorEmails(process.env.SHARABLE_OPERATOR_EMAILS))
			.map((e) => e.trim().toLowerCase())
			.filter(Boolean),
	);
	return allowlist.has(email.trim().toLowerCase());
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
	const a = createHash('sha256').update(provided).digest();
	const b = createHash('sha256').update(expected).digest();
	return timingSafeEqual(a, b);
}

function decodeBase64Image(raw: string): Uint8Array {
	const stripped = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
	// Reject obviously oversized base64 before allocating.
	if (stripped.length > Math.ceil((MAX_SCREENSHOT_UPLOAD_BYTES * 4) / 3) + 16) {
		throw new ProblemError('validation', 'Screenshots can be up to 5 MB.');
	}
	const buf = Buffer.from(stripped, 'base64');
	if (buf.byteLength === 0) throw new ProblemError('validation', 'Screenshot image is empty.');
	return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function parseSubmitRequest(c: Context<Env>): Promise<SubmitSessionFeedbackInput> {
	const ct = c.req.header('content-type') ?? '';
	if (ct.includes('multipart/form-data')) {
		const len = Number(c.req.header('content-length') ?? 0);
		if (len > MAX_SCREENSHOT_UPLOAD_BYTES + 2 * 1024 * 1024) {
			throw new ProblemError('validation', 'Feedback payload is too large.');
		}
		const form = await c.req.formData();
		const payloadRaw = form.get('payload');
		let body: Record<string, unknown> = {};
		if (typeof payloadRaw === 'string' && payloadRaw.trim()) {
			try {
				body = JSON.parse(payloadRaw) as Record<string, unknown>;
			} catch {
				throw new ProblemError('badRequest', 'Invalid JSON in multipart "payload" field.');
			}
		}
		let screenshot: { bytes: Uint8Array; name?: string } | undefined;
		const file = form.get('screenshot');
		if (file && typeof file !== 'string') {
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (bytes.byteLength > 0) screenshot = { bytes, name: file.name || 'screenshot' };
		}
		return extractInput(body, screenshot);
	}
	const body = await jsonBody(c);
	const screenshot =
		typeof body.screenshotBase64 === 'string' && body.screenshotBase64.trim()
			? {
					bytes: decodeBase64Image(body.screenshotBase64),
					name: typeof body.screenshotName === 'string' ? body.screenshotName : 'screenshot',
				}
			: undefined;
	return extractInput(body, screenshot);
}

function extractInput(
	body: Record<string, unknown>,
	screenshot?: { bytes: Uint8Array; name?: string },
): SubmitSessionFeedbackInput {
	return {
		appSlug: typeof body.appSlug === 'string' ? body.appSlug : undefined,
		conversationId: typeof body.conversationId === 'string' ? body.conversationId : undefined,
		tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string') : undefined,
		note: typeof body.note === 'string' ? body.note : undefined,
		includeTranscript: typeof body.includeTranscript === 'boolean' ? body.includeTranscript : undefined,
		includeAppSnapshot: typeof body.includeAppSnapshot === 'boolean' ? body.includeAppSnapshot : undefined,
		diagnostics:
			body.diagnostics && typeof body.diagnostics === 'object' && !Array.isArray(body.diagnostics)
				? (body.diagnostics as FeedbackDiagnostics)
				: undefined,
		screenshot,
	};
}

function parseStatusParam(raw: string | undefined): SessionFeedbackStatus | undefined {
	if (!raw) return undefined;
	if (!STATUS_SET.has(raw)) throw new ProblemError('validation', `Invalid status '${raw}'.`);
	return raw as SessionFeedbackStatus;
}

/** Workspace-scoped feedback routes (mounted under `/api/admin/v1/w/:ws/feedback`). */
export function workspaceFeedbackRoutes(core: Core): Hono<Env> {
	const r = new Hono<Env>();

	r.post('/', async (c) => {
		const input = await parseSubmitRequest(c);
		const created = await core.sessionFeedback.submit(c.get('principal'), input);
		return c.json(created, 201);
	});

	r.get('/', async (c) => {
		const status = parseStatusParam(c.req.query('status'));
		const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
		const items = await core.sessionFeedback.listForWorkspace(c.get('principal'), { status, limit });
		return c.json({ items });
	});

	r.delete('/:id', async (c) => {
		await core.sessionFeedback.deleteForWorkspace(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});

	return r;
}

/** Platform-operator cross-workspace feedback routes (mounted under `/api/ops/v1/feedback`). */
export function opsFeedbackRoutes(core: Core, auth: Auth, config: FeedbackOpsConfig = {}): Hono<Env> {
	const r = new Hono<Env>();

	r.use('*', async (c, next) => {
		const opsToken = config.token ?? process.env.SHARABLE_OPS_TOKEN;
		const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
		if (opsToken && bearer && constantTimeTokenMatch(bearer, opsToken)) {
			await next();
			return;
		}
		const session = await auth.api.getSession({ headers: c.req.raw.headers });
		if (session?.user?.email) {
			if (isPlatformOperatorEmail(session.user.email, config)) {
				await next();
				return;
			}
			throw new ProblemError('forbidden', 'Operator access is required to review feedback across workspaces.');
		}
		throw new ProblemError('unauthorized', 'Sign in as a platform operator or pass SHARABLE_OPS_TOKEN.');
	});

	r.get('/', async (c) => {
		const rawStatus = c.req.query('status');
		const status = rawStatus === 'all' ? 'all' : (parseStatusParam(rawStatus) ?? 'open');
		const workspace = c.req.query('workspace') || undefined;
		const tag = c.req.query('tag') || undefined;
		const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
		const items = await core.sessionFeedback.listAll({ status, workspace, tag, limit });
		return c.json({ items });
	});

	r.get('/:id', async (c) => {
		const detail = await core.sessionFeedback.getById(c.req.param('id'));
		if (!detail) throw new ProblemError('notFound', `Feedback submission '${c.req.param('id')}' not found.`);
		return c.json(detail);
	});

	r.get('/:id/screenshot', async (c) => {
		const file = await core.sessionFeedback.readScreenshot(c.req.param('id'));
		if (!file) throw new ProblemError('notFound', 'No screenshot attached to this feedback submission.');
		return new Response(new Uint8Array(file.bytes), {
			status: 200,
			headers: {
				'content-type': file.contentType,
				'cache-control': 'private, max-age=3600',
				'x-content-type-options': 'nosniff',
			},
		});
	});

	r.patch('/:id', async (c) => {
		const body = await jsonBody(c);
		const status = body.status !== undefined ? parseStatusParam(String(body.status)) : undefined;
		const resolutionNote =
			body.resolutionNote === null ? null : typeof body.resolutionNote === 'string' ? body.resolutionNote : undefined;
		const linkedPr = body.linkedPr === null ? null : typeof body.linkedPr === 'string' ? body.linkedPr : undefined;
		const updated = await core.sessionFeedback.resolve(c.req.param('id'), { status, resolutionNote, linkedPr });
		return c.json(updated);
	});

	return r;
}
