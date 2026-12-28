/**
 * The Google Meet connector (`google-meet`): per-user OAuth using non-restricted Calendar + Docs + Meet scopes,
 * Calendar-first Gemini Notes summary ingestion, action item extraction, 45-minute post-meeting settle buffer,
 * and opt-in raw transcript support (`includeRawTranscript: false` by default).
 */
import {
	type CallContext,
	type CatalogField,
	type CatalogObject,
	type ChangesPage,
	type ChangesRequest,
	ConnectorError,
	type Credential,
	defineConnector,
	type QueryRequest,
	type VendorRecord,
} from '@sharablework/connector-sdk';
import {
	defaultCapabilities,
	extractDomains,
	extractEmails,
	matchesFilter,
	registrableDomain,
	titleLooksInternal,
} from '@sharablework/metadata';
import { type GoogleDoc, parseGeminiNotesDoc } from './gemini-notes.ts';

const CALENDAR = 'https://www.googleapis.com/calendar/v3';
const DOCS = 'https://docs.googleapis.com/v1/documents';
const MEET = 'https://meet.googleapis.com/v2';
const USERINFO = 'https://www.googleapis.com/oauth2/v2/userinfo';

const SCOPES = [
	'https://www.googleapis.com/auth/userinfo.email',
	'https://www.googleapis.com/auth/calendar.readonly',
	'https://www.googleapis.com/auth/calendar.events.readonly',
	'https://www.googleapis.com/auth/documents.readonly',
	'https://www.googleapis.com/auth/meetings.space.readonly',
];

const MAX_PAGE = 50;
const POST_MEETING_SETTLE_MS = 45 * 60_000;
const PROCESSING_EXPIRY_MS = 24 * 60 * 60_000;
const ROLLING_OVERLAP_MS = 4 * 60 * 60_000;
const DEFAULT_LOOKBACK_DAYS = 90;

export interface GoogleMeetConfig {
	clientId: string;
	clientSecret: string;
	/** Test / local fake override for Google's OAuth consent host. */
	accountsUrl?: string;
}

interface CalendarAttachment {
	fileId?: string;
	fileUrl?: string;
	title?: string;
	mimeType?: string;
}

interface CalendarEvent {
	id: string;
	summary?: string;
	recurringEventId?: string;
	hangoutLink?: string;
	start?: { dateTime?: string; date?: string };
	end?: { dateTime?: string; date?: string };
	organizer?: { email?: string; displayName?: string };
	attendees?: { email?: string; displayName?: string; resource?: boolean; responseStatus?: string }[];
	attachments?: CalendarAttachment[];
}

interface MeetCursor {
	v: 1;
	watermarkMs: number;
	windowStartMs?: number;
	windowEndMs?: number;
	lastEventId?: string;
}

const encodeCursor = (c: MeetCursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

function decodeCursor(raw: string | undefined): MeetCursor | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<MeetCursor>;
		if (parsed.v === 1 && typeof parsed.watermarkMs === 'number') return parsed as MeetCursor;
	} catch {
		return undefined;
	}
	return undefined;
}

async function google<T>(ctx: CallContext, url: string, init: RequestInit = {}): Promise<T> {
	const res = await ctx.fetch(url, {
		...init,
		headers: {
			authorization: `Bearer ${ctx.credential.accessToken}`,
			accept: 'application/json',
			...(init.headers ?? {}),
		},
	});
	if (res.status === 401)
		throw new ConnectorError('credentials_expired', 'This Google Meet connection needs to be connected again.');
	if (res.status === 429) {
		const retryAfter = Number(res.headers.get('retry-after')) || 30;
		throw new ConnectorError('rate_limited', 'Google asked Sharable to slow down.', {
			retryAfterSeconds: retryAfter,
		});
	}
	if (res.status === 404) throw new ConnectorError('not_found', 'That Google Meet document or event was not found.');
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
		const msg = body.error?.message ?? `Google answered ${res.status}.`;
		const problem = res.status === 403 ? 'scope_required' : 'vendor_error';
		throw new ConnectorError(problem, msg);
	}
	return (await res.json()) as T;
}

function meetingNotesFields(): CatalogField[] {
	const col = (
		name: string,
		label: string,
		type: CatalogField['type'],
		extra: Partial<CatalogField> = {},
	): CatalogField =>
		({
			name,
			label,
			type,
			required: false,
			createable: false,
			updateable: false,
			capabilities: defaultCapabilities(type),
			source: { connector: 'google-meet', nativeName: name, nativeType: type },
			...extra,
		}) as CatalogField;

	const confidentialPii = { level: 'confidential' as const, labels: ['pii'], source: 'suggested' as const };
	const internalPii = { level: 'internal' as const, labels: ['pii'], source: 'suggested' as const };

	return [
		col('calendar_event_id', 'Calendar event ID', 'text', { role: 'key' }),
		col('title', 'Meeting title', 'text', { role: 'title' }),
		col('meeting_at', 'Meeting time', 'datetime', { role: 'createdAt' }),
		col('ended_at', 'Ended at', 'datetime'),
		col('duration_minutes', 'Duration (min)', 'number'),
		col('snippet', 'Summary snippet', 'text', { classification: confidentialPii }),
		col('summary', 'Meeting summary', 'richText', { classification: confidentialPii }),
		col('action_items', 'Action items', 'json', { classification: confidentialPii }),
		col('transcript', 'Raw transcript', 'richText', { classification: confidentialPii }),
		col('organizer_email', 'Organizer', 'email', { classification: internalPii }),
		col('participant_emails', 'Participants', 'multiSelect', { classification: internalPii }),
		col('participant_domains', 'Participant domains', 'multiSelect'),
		col('meeting_url', 'Meeting URL', 'url'),
		col('source_doc_url', 'Notes doc URL', 'url'),
		col('mailbox', 'Account', 'email', { classification: internalPii }),
		col('processing_stage', 'Stage', 'select', {
			options: [
				{ value: 'pending', label: 'Settling', color: 'amber' },
				{ value: 'processed', label: 'Ready', color: 'teal' },
			],
		}),
		col('signals', 'Signals', 'json'),
	];
}

function meetingNotesCatalogObject(): CatalogObject {
	return {
		name: 'meeting_notes',
		label: 'Meeting note',
		pluralLabel: 'Meeting notes',
		description:
			'Google Meet Gemini Notes summaries, action items, and attendees discovered from Google Calendar (raw transcripts opt-in).',
		capabilities: { create: false, update: false, delete: false, query: true, aggregate: false },
		fields: meetingNotesFields(),
		defaultStorage: 'synced',
		defaultSync: { schedule: { everyMinutes: 5 }, deletionStrategy: 'none' },
		defaultUserConnection: 'perUser',
	};
}

function lookbackDaysOf(ctx: CallContext): number {
	const raw = (ctx.credential.options as Record<string, unknown> | undefined)?.lookbackDays;
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : DEFAULT_LOOKBACK_DAYS;
}

function includeRawTranscriptOf(ctx: CallContext): boolean {
	const raw = (ctx.credential.options as Record<string, unknown> | undefined)?.includeRawTranscript;
	return raw === true || raw === 'true';
}

async function resolveAccountEmail(ctx: CallContext): Promise<string> {
	if (typeof ctx.credential.email === 'string' && ctx.credential.email.includes('@')) {
		return ctx.credential.email;
	}
	const info = await google<{ email?: string }>(ctx, USERINFO);
	return info.email ?? '';
}

function docIdFromAttachment(att: CalendarAttachment): string | undefined {
	if (att.fileId) return att.fileId;
	const m = /\/document\/d\/([A-Za-z0-9_-]+)/.exec(att.fileUrl ?? '');
	return m?.[1];
}

function isGeminiNotesAttachment(att: CalendarAttachment): boolean {
	if (att.mimeType !== 'application/vnd.google-apps.document') return false;
	const title = (att.title ?? '').toLowerCase();
	return title.includes('notes by gemini') || title.includes('meeting notes');
}

function eventTimeMs(part: { dateTime?: string; date?: string } | undefined): number {
	if (!part) return 0;
	const raw = part.dateTime ?? (part.date ? `${part.date}T00:00:00.000Z` : '');
	const ms = Date.parse(raw);
	return Number.isFinite(ms) ? ms : 0;
}

async function fetchMeetApiTranscriptFallback(
	ctx: CallContext,
	meetingUrl: string | undefined,
): Promise<string | null> {
	const codeMatch = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(meetingUrl ?? '');
	if (!codeMatch) return null;
	try {
		const recs = await google<{ conferenceRecords?: { name?: string }[] }>(
			ctx,
			`${MEET}/conferenceRecords?filter=${encodeURIComponent(`space.meeting_code="${codeMatch[1]}"`)}&pageSize=1`,
		);
		const recName = recs.conferenceRecords?.[0]?.name;
		if (!recName) return null;
		const transcripts = await google<{ transcripts?: { name?: string }[] }>(ctx, `${MEET}/${recName}/transcripts`);
		const trName = transcripts.transcripts?.[0]?.name;
		if (!trName) return null;
		const entriesRes = await google<{
			transcriptEntries?: { participant?: string; startOffset?: string; text?: string }[];
		}>(ctx, `${MEET}/${trName}/entries?pageSize=250`);
		const entries = entriesRes.transcriptEntries ?? [];
		if (!entries.length) return null;
		return entries
			.map((e) => `**${e.participant ?? 'Speaker'}**${e.startOffset ? ` (${e.startOffset})` : ''}\n${e.text ?? ''}`)
			.join('\n\n');
	} catch {
		return null;
	}
}

async function changes(ctx: CallContext, req: ChangesRequest): Promise<ChangesPage> {
	if (req.object !== 'meeting_notes')
		throw new ConnectorError('not_found', `Unknown Google Meet object '${req.object}'.`);
	const nowMs = Date.now();
	const prev = decodeCursor(req.cursor);
	const includeRawTranscript = includeRawTranscriptOf(ctx);

	let windowStartMs: number;
	let windowEndMs: number;
	let lastEventId: string | undefined;
	if (!prev) {
		windowStartMs = nowMs - lookbackDaysOf(ctx) * 86_400_000;
		windowEndMs = nowMs;
	} else if (prev.lastEventId && prev.windowStartMs && prev.windowEndMs) {
		windowStartMs = prev.windowStartMs;
		windowEndMs = prev.windowEndMs;
		lastEventId = prev.lastEventId;
	} else {
		// Rolling 4-hour overlap captures meetings whose Gemini Notes finished generating after the 45m settle buffer.
		windowStartMs = Math.max(0, prev.watermarkMs - ROLLING_OVERLAP_MS);
		windowEndMs = nowMs;
	}

	const account = await resolveAccountEmail(ctx);
	const userDomain = account.includes('@') ? registrableDomain(account.split('@')[1] ?? '') : undefined;

	const params = new URLSearchParams({
		singleEvents: 'true',
		orderBy: 'startTime',
		timeMin: new Date(windowStartMs).toISOString(),
		timeMax: new Date(windowEndMs).toISOString(),
		maxResults: '2500',
	});
	const cal = await google<{ items?: CalendarEvent[] }>(
		ctx,
		`${CALENDAR}/calendars/primary/events?${params.toString()}`,
	);

	const candidates = (cal.items ?? [])
		.filter((ev) => (ev.attachments ?? []).some(isGeminiNotesAttachment))
		.sort((a, b) => eventTimeMs(a.start) - eventTimeMs(b.start) || a.id.localeCompare(b.id));

	let startIdx = 0;
	if (lastEventId) {
		const idx = candidates.findIndex((c) => c.id === lastEventId);
		startIdx = idx >= 0 ? idx + 1 : 0;
	}

	const windowSize = Math.min(Math.max(req.pageSize, 1), 15);
	const slice = candidates.slice(startIdx, startIdx + windowSize);
	const hasMore = startIdx + slice.length < candidates.length;
	const wanted = new Set(req.fields);
	const items: VendorRecord[] = [];

	for (const ev of slice) {
		const notesAtt = (ev.attachments ?? []).find(isGeminiNotesAttachment);
		const docId = notesAtt ? docIdFromAttachment(notesAtt) : undefined;
		if (!docId) continue;

		let doc: GoogleDoc;
		try {
			doc = await google<GoogleDoc>(ctx, `${DOCS}/${encodeURIComponent(docId)}?includeTabsContent=true`);
		} catch (e) {
			if (e instanceof ConnectorError && (e.problem === 'not_found' || e.problem === 'scope_required')) continue;
			throw e;
		}

		const parsed = parseGeminiNotesDoc(doc, ev.id, { includeRawTranscript });
		let transcriptMd = parsed.transcriptMarkdown;
		if (includeRawTranscript && !transcriptMd) {
			transcriptMd = await fetchMeetApiTranscriptFallback(ctx, ev.hangoutLink);
		}

		const startMs = eventTimeMs(ev.start) || nowMs;
		const endMs = eventTimeMs(ev.end) || startMs;
		const durationMinutes = Math.max(0, Math.round((endMs - startMs) / 60_000));
		const organizer = extractEmails(ev.organizer?.email)[0] ?? null;
		const attendees = (ev.attendees ?? []).filter((a) => !a.resource && a.email).flatMap((a) => extractEmails(a.email));
		const participantEmails = [...new Set([...(organizer ? [organizer] : []), ...attendees])].sort();
		const participantDomains = extractDomains(participantEmails);
		const hasExternalAttendee = Boolean(
			userDomain && participantEmails.some((e) => registrableDomain(e.split('@')[1] ?? '') !== userDomain),
		);

		const settled =
			(nowMs >= endMs + POST_MEETING_SETTLE_MS && parsed.hasNotes) || nowMs >= endMs + PROCESSING_EXPIRY_MS;

		const fullValues: Record<string, unknown> = {
			calendar_event_id: ev.id,
			title: ev.summary?.trim() || 'Untitled meeting',
			meeting_at: new Date(startMs).toISOString(),
			ended_at: new Date(endMs).toISOString(),
			duration_minutes: durationMinutes,
			snippet: parsed.snippet,
			summary: parsed.summaryMarkdown ? { format: 'markdown', value: parsed.summaryMarkdown } : null,
			action_items: parsed.actionItems,
			transcript: transcriptMd ? { format: 'markdown', value: transcriptMd } : null,
			organizer_email: organizer,
			participant_emails: participantEmails,
			participant_domains: participantDomains,
			meeting_url: ev.hangoutLink ?? null,
			source_doc_url: notesAtt?.fileUrl ?? `https://docs.google.com/document/d/${docId}`,
			mailbox: account.toLowerCase(),
			processing_stage: settled ? 'processed' : 'pending',
			signals: {
				hasExternalAttendee,
				isRecurring: Boolean(ev.recurringEventId),
				titleLooksInternal: titleLooksInternal(ev.summary),
				hasNotes: parsed.hasNotes,
				hasTranscript: parsed.hasTranscript || Boolean(transcriptMd),
			},
		};

		items.push({
			id: `mtg_${ev.id}`,
			values: Object.fromEntries(Object.entries(fullValues).filter(([k]) => wanted.size === 0 || wanted.has(k))),
		});
	}

	const nextCursor: MeetCursor = hasMore
		? {
				v: 1,
				watermarkMs: prev?.watermarkMs ?? windowEndMs,
				windowStartMs,
				windowEndMs,
				lastEventId: slice[slice.length - 1]?.id,
			}
		: { v: 1, watermarkMs: windowEndMs };

	return {
		items,
		deletedIds: [],
		cursor: encodeCursor(nextCursor),
		hasMore,
	};
}

async function query(ctx: CallContext, req: QueryRequest) {
	if (req.object !== 'meeting_notes')
		throw new ConnectorError('not_found', `Unknown Google Meet object '${req.object}'.`);
	const page = await changes(ctx, {
		object: req.object,
		fields: req.fields,
		pageSize: Math.min(req.pageSize, 15),
		cursor: req.cursor,
	});
	let rows = page.items;
	if (req.filter) rows = rows.filter((r) => matchesFilter(r.values, req.filter!));
	if (req.search) {
		const q = req.search.toLowerCase();
		rows = rows.filter((r) =>
			Object.values(r.values).some((v) =>
				String(v ?? '')
					.toLowerCase()
					.includes(q),
			),
		);
	}
	return {
		items: rows,
		pagination: {
			hasMore: page.hasMore,
			...(page.hasMore ? { cursor: page.cursor } : {}),
			pageSize: req.pageSize,
		},
	};
}

export function googleMeetConnector(config: GoogleMeetConfig) {
	const accounts = (config.accountsUrl ?? 'https://accounts.google.com').replace(/\/$/, '');
	const token = async (fetchImpl: typeof fetch, form: Record<string, string>): Promise<Credential> => {
		const res = await fetchImpl('https://oauth2.googleapis.com/token', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
			body: new URLSearchParams({ ...form, client_id: config.clientId, client_secret: config.clientSecret }),
		});
		const body = (await res.json()) as {
			access_token?: string;
			refresh_token?: string;
			expires_in?: number;
			error?: string;
			error_description?: string;
		};
		if (!res.ok || !body.access_token)
			throw new ConnectorError(
				body.error === 'invalid_grant' ? 'credentials_expired' : 'bad_request',
				body.error_description ?? body.error ?? 'Google refused the sign-in.',
			);
		return {
			accessToken: body.access_token,
			...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
			expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000).toISOString(),
		};
	};

	return defineConnector({
		manifest: {
			name: 'google-meet',
			label: 'Google Meet',
			contractVersion: '1',
			brand: {
				buttonStyle: 'branded-light',
			},
			connectOptions: [
				{
					name: 'lookbackDays',
					kind: 'select',
					label: 'Initial meeting history',
					help: 'How far back to sync meeting notes on your first connection.',
					default: '90',
					options: [
						{ value: '30', label: 'Last 30 days' },
						{ value: '90', label: 'Last 90 days' },
						{ value: '180', label: 'Last 180 days' },
					],
				},
				{
					name: 'includeRawTranscript',
					kind: 'boolean',
					label: 'Include full raw transcript',
					help: 'Off by default — only enable if you need word-for-word speaker turns in addition to meeting summary notes.',
					default: false,
				},
			],
			auth: { kind: 'oauth2', scopes: SCOPES },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				changes: 'cursor',
				create: false,
				update: false,
				delete: false,
				webhooks: false,
				actions: false,
			},
			classificationHints: true,
			limits: { maxPageSize: MAX_PAGE, maxBatchWrite: 0 },
			adminSetup: {
				blockedErrors: ['admin_policy_enforced', 'org_internal'],
				instructions:
					'Your Google Workspace only lets trusted apps read Calendar and Google Meet notes. In the **Google Admin console**, open **Security → Access and data control → API controls → Manage Third-Party App Access**, find Sharable, and set it to **Trusted**.',
			},
		},
		auth: {
			resolveOptions: (raw) => {
				const lookbackDays = String(raw.lookbackDays ?? '90');
				if (!['30', '90', '180'].includes(lookbackDays)) {
					throw new Error('Choose 30, 90, or 180 days for initial meeting history.');
				}
				return {
					values: {
						lookbackDays,
						includeRawTranscript: raw.includeRawTranscript === true || raw.includeRawTranscript === 'true',
					},
				};
			},
			authorizeUrl: ({ redirectUri, state }) =>
				`${accounts}/o/oauth2/v2/auth?${new URLSearchParams({
					client_id: config.clientId,
					redirect_uri: redirectUri,
					response_type: 'code',
					scope: SCOPES.join(' '),
					access_type: 'offline',
					prompt: 'consent',
					include_granted_scopes: 'true',
					state,
				})}`,
			exchange: async (p, fetchImpl) => {
				const cred = await token(fetchImpl, {
					grant_type: 'authorization_code',
					code: p.code,
					redirect_uri: p.redirectUri,
				});
				return { ...cred, ...(p.options ? { options: p.options } : {}) };
			},
			refresh: async (credential, fetchImpl) => {
				if (!credential.refreshToken)
					throw new ConnectorError('credentials_expired', 'This Google Meet connection needs to be connected again.');
				const next = await token(fetchImpl, { grant_type: 'refresh_token', refresh_token: credential.refreshToken });
				return { ...credential, ...next, refreshToken: next.refreshToken ?? credential.refreshToken };
			},
			check: async (ctx) => {
				const info = await google<{ email?: string }>(ctx, USERINFO);
				return { status: 'ok', account: info.email };
			},
		},
		async catalog(_ctx, req) {
			const obj = meetingNotesCatalogObject();
			if (req.object && req.object !== obj.name)
				throw new ConnectorError('not_found', `Unknown Google Meet object '${req.object}'.`);
			return { objects: [obj] };
		},
		records: { query, changes },
	});
}
