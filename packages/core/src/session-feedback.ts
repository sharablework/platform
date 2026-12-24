/**
 * Opt-in session feedback submissions: captures a user's note, category tags, browser diagnostics,
 * frozen Build conversation transcript, frozen app structure snapshot (never live record rows),
 * live `reviewDesign` findings, and an optional screenshot for platform improvement reviews.
 */
import type { Db } from '@sharablework/database';
import { newId, type Principal, ProblemError } from '@sharablework/metadata';
import type { BlobsPort } from '@sharablework/platform';
import type { AppsService } from './apps.ts';
import type { DefinitionsService } from './definitions.ts';
import { type DesignReview, reviewDesign } from './design-review.ts';
import { imageType } from './page-files.ts';
import type { RecordPrincipal } from './records/service.ts';

export const SESSION_FEEDBACK_TAGS = [
	'wrong_layout',
	'ai_missed_intent',
	'bug_or_crash',
	'too_slow',
	'suggestion',
] as const;
export type SessionFeedbackTag = (typeof SESSION_FEEDBACK_TAGS)[number];

export const SESSION_FEEDBACK_STATUSES = ['open', 'triaged', 'fixed', 'wontfix'] as const;
export type SessionFeedbackStatus = (typeof SESSION_FEEDBACK_STATUSES)[number];

const TAG_SET = new Set<string>(SESSION_FEEDBACK_TAGS);
const STATUS_SET = new Set<string>(SESSION_FEEDBACK_STATUSES);
const MAX_NOTE_LEN = 10_000;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_CONSOLE_ERRORS = 50;

export interface ConsoleErrorEntry {
	at: string;
	kind: 'error' | 'unhandledrejection' | 'console';
	message: string;
	stack?: string;
}

export interface FeedbackDiagnostics {
	url?: string;
	viewport?: { width: number; height: number };
	preview?: { width: number; height: number };
	activeScreen?: Record<string, unknown>;
	buildSha?: string;
	userAgent?: string;
	consoleErrors?: ConsoleErrorEntry[];
}

export interface SubmitSessionFeedbackInput {
	appSlug?: string;
	conversationId?: string;
	tags?: string[];
	note?: string;
	includeTranscript?: boolean;
	includeAppSnapshot?: boolean;
	diagnostics?: FeedbackDiagnostics;
	screenshot?: { bytes: Uint8Array; name?: string };
}

export interface SessionFeedbackSummary {
	id: string;
	workspaceId: string;
	workspaceSlug?: string;
	memberId: string;
	submitterName?: string;
	submitterEmail?: string;
	appSlug: string | null;
	conversationId: string | null;
	status: SessionFeedbackStatus;
	tags: SessionFeedbackTag[];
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
	expiresAt: string;
}

export interface SessionFeedbackDetail extends SessionFeedbackSummary {
	diagnostics: FeedbackDiagnostics;
	transcriptSnapshot: Record<string, unknown> | null;
	appSnapshot: Record<string, unknown> | null;
	designReview: DesignReview | null;
}

function sanitizeDiagnostics(raw: FeedbackDiagnostics | undefined): FeedbackDiagnostics {
	if (!raw || typeof raw !== 'object') return {};
	const out: FeedbackDiagnostics = {};
	if (typeof raw.url === 'string' && raw.url) out.url = raw.url.slice(0, 2000);
	if (
		raw.viewport &&
		typeof raw.viewport.width === 'number' &&
		typeof raw.viewport.height === 'number' &&
		Number.isFinite(raw.viewport.width) &&
		Number.isFinite(raw.viewport.height)
	) {
		out.viewport = { width: Math.round(raw.viewport.width), height: Math.round(raw.viewport.height) };
	}
	if (
		raw.preview &&
		typeof raw.preview.width === 'number' &&
		typeof raw.preview.height === 'number' &&
		Number.isFinite(raw.preview.width) &&
		Number.isFinite(raw.preview.height)
	) {
		out.preview = { width: Math.round(raw.preview.width), height: Math.round(raw.preview.height) };
	}
	if (raw.activeScreen && typeof raw.activeScreen === 'object' && !Array.isArray(raw.activeScreen)) {
		out.activeScreen = raw.activeScreen;
	}
	if (typeof raw.buildSha === 'string' && raw.buildSha) out.buildSha = raw.buildSha.slice(0, 80);
	if (typeof raw.userAgent === 'string' && raw.userAgent) out.userAgent = raw.userAgent.slice(0, 500);
	if (Array.isArray(raw.consoleErrors)) {
		out.consoleErrors = raw.consoleErrors
			.filter((e): e is ConsoleErrorEntry => Boolean(e && typeof e === 'object' && typeof e.message === 'string'))
			.slice(-MAX_CONSOLE_ERRORS)
			.map((e) => ({
				at: typeof e.at === 'string' ? e.at.slice(0, 40) : new Date().toISOString(),
				kind: e.kind === 'unhandledrejection' || e.kind === 'console' ? e.kind : 'error',
				message: e.message.slice(0, 2000),
				...(typeof e.stack === 'string' && e.stack ? { stack: e.stack.slice(0, 6000) } : {}),
			}));
	}
	return out;
}

function toIso(d: Date | string | null | undefined): string | null {
	if (!d) return null;
	return d instanceof Date ? d.toISOString() : String(d);
}

interface JoinedFeedbackRow {
	id: string;
	workspace_id: string;
	workspace_slug?: string | null;
	member_id: string;
	submitter_name?: string | null;
	submitter_email?: string | null;
	app_slug: string | null;
	conversation_id: string | null;
	status: string;
	tags: string[];
	note: string;
	diagnostics: Record<string, unknown>;
	transcript_snapshot: Record<string, unknown> | null;
	app_snapshot: Record<string, unknown> | null;
	design_review: Record<string, unknown> | null;
	screenshot_hash: string | null;
	screenshot_mime: string | null;
	resolution_note: string | null;
	linked_pr: string | null;
	created_at: Date | string;
	resolved_at: Date | string | null;
	expires_at: Date | string;
}

function mapSummary(row: JoinedFeedbackRow): SessionFeedbackSummary {
	const diag = (row.diagnostics ?? {}) as FeedbackDiagnostics;
	const dr = row.design_review as DesignReview | null;
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		...(row.workspace_slug ? { workspaceSlug: row.workspace_slug } : {}),
		memberId: row.member_id,
		...(row.submitter_name ? { submitterName: row.submitter_name } : {}),
		...(row.submitter_email ? { submitterEmail: row.submitter_email } : {}),
		appSlug: row.app_slug,
		conversationId: row.conversation_id,
		status: (STATUS_SET.has(row.status) ? row.status : 'open') as SessionFeedbackStatus,
		tags: (row.tags ?? []).filter((t): t is SessionFeedbackTag => TAG_SET.has(t)),
		note: row.note,
		consoleErrorCount: Array.isArray(diag.consoleErrors) ? diag.consoleErrors.length : 0,
		hasTranscript: row.transcript_snapshot !== null,
		hasAppSnapshot: row.app_snapshot !== null,
		hasScreenshot: Boolean(row.screenshot_hash),
		screenshotMime: row.screenshot_mime,
		designFindingCount: dr && Array.isArray(dr.findings) ? dr.findings.length : null,
		resolutionNote: row.resolution_note,
		linkedPr: row.linked_pr,
		createdAt: toIso(row.created_at) ?? '',
		resolvedAt: toIso(row.resolved_at),
		expiresAt: toIso(row.expires_at) ?? '',
	};
}

function mapDetail(row: JoinedFeedbackRow): SessionFeedbackDetail {
	return {
		...mapSummary(row),
		diagnostics: (row.diagnostics ?? {}) as FeedbackDiagnostics,
		transcriptSnapshot: row.transcript_snapshot,
		appSnapshot: row.app_snapshot,
		designReview: row.design_review as DesignReview | null,
	};
}

export class SessionFeedbackService {
	constructor(
		private readonly db: Db,
		private readonly blobs: BlobsPort,
		private readonly apps: AppsService,
		private readonly definitions: DefinitionsService,
	) {}

	/** Submit an opt-in feedback bundle from a workspace member. */
	async submit(p: RecordPrincipal, input: SubmitSessionFeedbackInput): Promise<SessionFeedbackSummary> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can submit session feedback.');
		const note = (input.note ?? '').trim();
		if (note.length > MAX_NOTE_LEN) {
			throw new ProblemError('validation', `Feedback note can be at most ${MAX_NOTE_LEN} characters.`);
		}
		const tags: SessionFeedbackTag[] = [];
		for (const t of input.tags ?? []) {
			if (!TAG_SET.has(t)) throw new ProblemError('validation', `Unknown feedback tag '${t}'.`);
			if (!tags.includes(t as SessionFeedbackTag)) tags.push(t as SessionFeedbackTag);
		}
		if (!note && tags.length === 0) {
			throw new ProblemError('validation', 'Add a short note or choose at least one tag.');
		}

		const diagnostics = sanitizeDiagnostics(input.diagnostics);
		let appSlug = input.appSlug?.trim() || null;
		const conversationId = input.conversationId?.trim() || null;

		// 1. Freeze the submitting member's own conversation transcript when opted in.
		let transcriptSnapshot: Record<string, unknown> | null = null;
		if (input.includeTranscript !== false && conversationId) {
			const conv = await this.db.asMember(p).run((tx) =>
				tx
					.selectFrom('assistant_conversations')
					.select(['id', 'title', 'app_slug', 'messages', 'created_at', 'updated_at'])
					.where('id', '=', conversationId)
					.where('member_id', '=', p.memberId ?? '')
					.executeTakeFirst(),
			);
			if (conv) {
				if (!appSlug && conv.app_slug) appSlug = conv.app_slug;
				transcriptSnapshot = {
					id: conv.id,
					title: conv.title,
					appSlug: conv.app_slug,
					createdAt: toIso(conv.created_at),
					updatedAt: toIso(conv.updated_at),
					messages: conv.messages,
				};
			}
		}

		// 2. Freeze the app's structure (definitions + design review, never customer record rows) when opted in.
		let appSnapshot: Record<string, unknown> | null = null;
		let designReview: DesignReview | null = null;
		if (input.includeAppSnapshot !== false && appSlug) {
			try {
				const rt = await this.apps.runtime(p, appSlug, { draft: true });
				designReview = reviewDesign(rt);
				// Also include query definitions so dashboard issues can be diagnosed directly.
				const queryDefs = await this.definitions.list(p, 'query');
				const referencedQueries = new Set<string>();
				for (const page of Object.values(rt.pages)) {
					for (const row of page.layout.rows) {
						for (const cell of row.cells) {
							const b = cell.block;
							if (!b) continue;
							if (b.kind === 'metric' || b.kind === 'chart' || b.kind === 'table' || b.kind === 'pivot') {
								referencedQueries.add(b.query);
								if (b.kind === 'metric' && b.compare?.query) referencedQueries.add(b.compare.query);
							}
						}
					}
				}
				const queries = Object.fromEntries(
					queryDefs.filter((q) => referencedQueries.has(q.name)).map((q) => [q.name, q.definition]),
				);
				appSnapshot = {
					app: rt.app,
					audience: rt.audience,
					environment: rt.environment,
					timeZone: rt.timeZone,
					roles: rt.roles,
					recordTypes: rt.recordTypes,
					views: rt.views,
					pages: rt.pages,
					queries,
					actions: rt.actions ?? [],
				};
			} catch {
				// Best-effort: an app may not exist yet (e.g. failed before create_app).
			}
		}

		// 3. Optional screenshot upload (PNG/JPEG/GIF/WebP, max 5 MB).
		let screenshotHash: string | null = null;
		let screenshotMime: string | null = null;
		if (input.screenshot) {
			const { bytes } = input.screenshot;
			if (bytes.byteLength > MAX_SCREENSHOT_BYTES) {
				throw new ProblemError('validation', 'Screenshots can be up to 5 MB.');
			}
			const mime = imageType(bytes);
			if (!mime) throw new ProblemError('validation', 'Use a PNG, JPEG, GIF or WebP screenshot.');
			screenshotHash = await this.blobs.put(bytes, { contentType: mime });
			screenshotMime = mime;
		}

		const id = newId('fb');
		const inserted = await this.db.writeAs(p).run((tx) =>
			tx
				.insertInto('session_feedback')
				.values({
					workspace_id: p.workspaceId,
					id,
					member_id: p.memberId ?? 'system',
					app_slug: appSlug,
					conversation_id: conversationId,
					status: 'open',
					tags,
					note,
					diagnostics: JSON.stringify(diagnostics),
					transcript_snapshot: transcriptSnapshot ? JSON.stringify(transcriptSnapshot) : null,
					app_snapshot: appSnapshot ? JSON.stringify(appSnapshot) : null,
					design_review: designReview ? JSON.stringify(designReview) : null,
					screenshot_hash: screenshotHash,
					screenshot_mime: screenshotMime,
				})
				.returningAll()
				.executeTakeFirstOrThrow(),
		);
		return mapSummary(inserted as unknown as JoinedFeedbackRow);
	}

	/** List feedback submissions visible to a workspace member (own submissions, or all for owner/admin). */
	async listForWorkspace(
		p: Principal,
		opts: { status?: SessionFeedbackStatus; limit?: number } = {},
	): Promise<SessionFeedbackSummary[]> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can view feedback.');
		const isAdmin = p.workspaceRole === 'owner' || p.workspaceRole === 'admin';
		const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
		const rows = await this.db.asMember(p).run((tx) => {
			let q = tx.selectFrom('session_feedback').selectAll().orderBy('created_at', 'desc').limit(limit);
			if (!isAdmin) q = q.where('member_id', '=', p.memberId ?? '');
			if (opts.status) q = q.where('status', '=', opts.status);
			return q.execute();
		});
		return rows.map((r) => mapSummary(r as unknown as JoinedFeedbackRow));
	}

	/** Withdraw / delete a feedback submission (author, or workspace owner/admin). */
	async deleteForWorkspace(p: Principal, id: string): Promise<void> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can delete feedback.');
		const isAdmin = p.workspaceRole === 'owner' || p.workspaceRole === 'admin';
		const deleted = await this.db.writeAs(p).run((tx) => {
			let q = tx.deleteFrom('session_feedback').where('id', '=', id);
			if (!isAdmin) q = q.where('member_id', '=', p.memberId ?? '');
			return q.returning('id').executeTakeFirst();
		});
		if (!deleted) throw new ProblemError('notFound', `Feedback submission '${id}' not found.`);
	}

	/** Operator cross-workspace list for triage & agent review. */
	async listAll(
		opts: { status?: SessionFeedbackStatus | 'all'; workspace?: string; tag?: string; limit?: number } = {},
	): Promise<SessionFeedbackSummary[]> {
		const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
		const rows = await this.db.systemRead('ops-feedback-list').run((tx) => {
			let q = tx
				.selectFrom('session_feedback')
				.leftJoin('workspaces', 'workspaces.id', 'session_feedback.workspace_id')
				.leftJoin('members', (join) =>
					join
						.onRef('members.workspace_id', '=', 'session_feedback.workspace_id')
						.onRef('members.id', '=', 'session_feedback.member_id'),
				)
				.leftJoin('user', 'user.id', 'members.user_id')
				.select([
					'session_feedback.id',
					'session_feedback.workspace_id',
					'workspaces.slug as workspace_slug',
					'session_feedback.member_id',
					'members.display_name as submitter_name',
					'user.email as submitter_email',
					'session_feedback.app_slug',
					'session_feedback.conversation_id',
					'session_feedback.status',
					'session_feedback.tags',
					'session_feedback.note',
					'session_feedback.diagnostics',
					'session_feedback.transcript_snapshot',
					'session_feedback.app_snapshot',
					'session_feedback.design_review',
					'session_feedback.screenshot_hash',
					'session_feedback.screenshot_mime',
					'session_feedback.resolution_note',
					'session_feedback.linked_pr',
					'session_feedback.created_at',
					'session_feedback.resolved_at',
					'session_feedback.expires_at',
				])
				.orderBy('session_feedback.created_at', 'desc')
				.limit(limit);
			if (opts.status && opts.status !== 'all') q = q.where('session_feedback.status', '=', opts.status);
			if (opts.workspace) q = q.where('workspaces.slug', '=', opts.workspace);
			return q.execute();
		});
		const mapped = rows.map((r) => mapSummary(r as unknown as JoinedFeedbackRow));
		return opts.tag ? mapped.filter((m) => m.tags.includes(opts.tag as SessionFeedbackTag)) : mapped;
	}

	/** Operator cross-workspace full bundle fetch. */
	async getById(id: string): Promise<SessionFeedbackDetail | undefined> {
		const row = await this.db.systemRead('ops-feedback-get').run((tx) =>
			tx
				.selectFrom('session_feedback')
				.leftJoin('workspaces', 'workspaces.id', 'session_feedback.workspace_id')
				.leftJoin('members', (join) =>
					join
						.onRef('members.workspace_id', '=', 'session_feedback.workspace_id')
						.onRef('members.id', '=', 'session_feedback.member_id'),
				)
				.leftJoin('user', 'user.id', 'members.user_id')
				.select([
					'session_feedback.id',
					'session_feedback.workspace_id',
					'workspaces.slug as workspace_slug',
					'session_feedback.member_id',
					'members.display_name as submitter_name',
					'user.email as submitter_email',
					'session_feedback.app_slug',
					'session_feedback.conversation_id',
					'session_feedback.status',
					'session_feedback.tags',
					'session_feedback.note',
					'session_feedback.diagnostics',
					'session_feedback.transcript_snapshot',
					'session_feedback.app_snapshot',
					'session_feedback.design_review',
					'session_feedback.screenshot_hash',
					'session_feedback.screenshot_mime',
					'session_feedback.resolution_note',
					'session_feedback.linked_pr',
					'session_feedback.created_at',
					'session_feedback.resolved_at',
					'session_feedback.expires_at',
				])
				.where('session_feedback.id', '=', id)
				.executeTakeFirst(),
		);
		return row ? mapDetail(row as unknown as JoinedFeedbackRow) : undefined;
	}

	/** Operator download of a submission's attached screenshot. */
	async readScreenshot(id: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined> {
		const row = await this.db
			.systemRead('ops-feedback-screenshot')
			.run((tx) =>
				tx
					.selectFrom('session_feedback')
					.select(['screenshot_hash', 'screenshot_mime'])
					.where('id', '=', id)
					.executeTakeFirst(),
			);
		if (!row?.screenshot_hash || !row.screenshot_mime) return undefined;
		const bytes = await this.blobs.get(row.screenshot_hash);
		return bytes ? { bytes, contentType: row.screenshot_mime } : undefined;
	}

	/** Operator update of triage status, resolution note, and linked PR. */
	async resolve(
		id: string,
		patch: { status?: SessionFeedbackStatus; resolutionNote?: string | null; linkedPr?: string | null },
	): Promise<SessionFeedbackSummary> {
		if (patch.status !== undefined && !STATUS_SET.has(patch.status)) {
			throw new ProblemError('validation', `Invalid status '${patch.status}'.`);
		}
		const values: Record<string, unknown> = {};
		if (patch.status !== undefined) {
			values.status = patch.status;
			values.resolved_at = patch.status === 'fixed' || patch.status === 'wontfix' ? new Date() : null;
		}
		if (patch.resolutionNote !== undefined) {
			values.resolution_note = patch.resolutionNote ? patch.resolutionNote.trim().slice(0, 4000) : null;
		}
		if (patch.linkedPr !== undefined) {
			values.linked_pr = patch.linkedPr ? patch.linkedPr.trim().slice(0, 500) : null;
		}
		if (Object.keys(values).length === 0) {
			const existing = await this.getById(id);
			if (!existing) throw new ProblemError('notFound', `Feedback submission '${id}' not found.`);
			return existing;
		}
		const updated = await this.db
			.systemWrite('ops-feedback-resolve')
			.run((tx) =>
				tx.updateTable('session_feedback').set(values).where('id', '=', id).returningAll().executeTakeFirst(),
			);
		if (!updated) throw new ProblemError('notFound', `Feedback submission '${id}' not found.`);
		return mapSummary(updated as unknown as JoinedFeedbackRow);
	}
}
