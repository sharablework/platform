/**
 * The Gmail connector (`google-gmail`): per-user OAuth, stateless rolling-window cursor sync,
 * quoted-reply stripping, BCC exclusion, and participant/domain extraction.
 */
import { createHash } from 'node:crypto';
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
	isAutomatedSender,
	matchesFilter,
	registrableDomain,
} from '@sharablework/metadata';
import { extractEmailBody, type GmailPayloadPart } from './email-body.ts';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPES = ['https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.readonly'];

const MAX_PAGE = 100;
const THREAD_FETCH_CONCURRENCY = 10;
const ROLLING_OVERLAP_MS = 3 * 60 * 60_000;
const DEFAULT_LOOKBACK_DAYS = 90;

export interface GoogleGmailConfig {
	clientId: string;
	clientSecret: string;
	/** Test / local fake override for Google's OAuth consent host. */
	accountsUrl?: string;
}

interface GmailMessage {
	id: string;
	threadId: string;
	labelIds?: string[];
	snippet?: string;
	internalDate?: string;
	payload?: GmailPayloadPart;
}

interface GmailThread {
	id: string;
	messages?: GmailMessage[];
}

interface GmailCursor {
	v: 1;
	mode: 'backfill' | 'incremental';
	watermarkMs: number;
	windowStartMs?: number;
	windowEndMs?: number;
	pageToken?: string;
}

const encodeCursor = (c: GmailCursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

function decodeCursor(raw: string | undefined): GmailCursor | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<GmailCursor>;
		if (parsed.v === 1 && typeof parsed.watermarkMs === 'number') return parsed as GmailCursor;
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
		throw new ConnectorError('credentials_expired', 'This Gmail connection needs to be connected again.');
	if (res.status === 429) {
		const retryAfter = Number(res.headers.get('retry-after')) || 30;
		throw new ConnectorError('rate_limited', 'Google asked Sharable to slow down.', {
			retryAfterSeconds: retryAfter,
		});
	}
	if (res.status === 404) throw new ConnectorError('not_found', 'That Gmail thread or message was not found.');
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
		const msg = body.error?.message ?? `Gmail answered ${res.status}.`;
		const problem = res.status === 403 ? 'scope_required' : 'vendor_error';
		throw new ConnectorError(problem, msg);
	}
	return (await res.json()) as T;
}

function headerOf(msg: GmailMessage, name: string): string | undefined {
	const target = name.toLowerCase();
	return msg.payload?.headers?.find((h) => h.name?.toLowerCase() === target)?.value?.trim();
}

function parseFromHeader(raw: string | undefined): { email: string | null; name: string | null } {
	if (!raw) return { email: null, name: null };
	const email = extractEmails(raw)[0] ?? null;
	const nameMatch = /^"?([^"<]+?)"?\s*</.exec(raw.trim());
	return { email, name: nameMatch?.[1]?.trim() || null };
}

function stableEmailId(messageIdHeader: string | undefined, gmailId: string): string {
	const key = (messageIdHeader?.trim() || gmailId).toLowerCase();
	return `eml_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

async function mapChunked<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += size) {
		const slice = items.slice(i, i + size);
		out.push(...(await Promise.all(slice.map(fn))));
	}
	return out;
}

function emailFields(): CatalogField[] {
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
			source: { connector: 'google-gmail', nativeName: name, nativeType: type },
			...extra,
		}) as CatalogField;

	const confidentialPii = { level: 'confidential' as const, labels: ['pii'], source: 'suggested' as const };
	const internalPii = { level: 'internal' as const, labels: ['pii'], source: 'suggested' as const };

	return [
		col('message_id', 'Message ID', 'text', { role: 'key' }),
		col('thread_id', 'Thread ID', 'text'),
		col('subject', 'Subject', 'text', { role: 'title', classification: confidentialPii }),
		col('snippet', 'Snippet', 'text', { classification: confidentialPii }),
		col('body', 'Body', 'richText', { classification: confidentialPii }),
		col('direction', 'Direction', 'select', {
			options: [
				{ value: 'inbound', label: 'Inbound', color: 'blue' },
				{ value: 'outbound', label: 'Outbound', color: 'teal' },
			],
		}),
		col('from_email', 'From email', 'email', { classification: internalPii }),
		col('from_name', 'From name', 'text'),
		col('to_emails', 'To', 'multiSelect', { classification: internalPii }),
		col('cc_emails', 'CC', 'multiSelect', { classification: internalPii }),
		col('participant_emails', 'Participants', 'multiSelect', { classification: internalPii }),
		col('participant_domains', 'Participant domains', 'multiSelect'),
		col('sent_at', 'Sent at', 'datetime', { role: 'createdAt' }),
		col('mailbox', 'Mailbox', 'email', { classification: internalPii }),
		col('has_attachments', 'Has attachments', 'boolean'),
		col('attachment_names', 'Attachments', 'multiSelect'),
		col('signals', 'Signals', 'json'),
	];
}

function emailsCatalogObject(): CatalogObject {
	return {
		name: 'emails',
		label: 'Email',
		pluralLabel: 'Emails',
		description:
			'Ingested Gmail messages with quoted replies stripped and participant domains extracted (BCC excluded).',
		capabilities: { create: false, update: false, delete: false, query: true, aggregate: false },
		fields: emailFields(),
		defaultStorage: 'synced',
		defaultSync: { schedule: { everyMinutes: 5 }, deletionStrategy: 'none' },
		defaultUserConnection: 'perUser',
	};
}

function convertThread(thread: GmailThread, mailbox: string, excludeDrafts: boolean): VendorRecord[] {
	const messages = thread.messages ?? [];
	const userDomain = mailbox.includes('@') ? registrableDomain(mailbox.split('@')[1] ?? '') : undefined;
	const threadHasUserDomainSender = Boolean(
		userDomain &&
			messages.some((m) => {
				const from = parseFromHeader(headerOf(m, 'From')).email;
				return from ? registrableDomain(from.split('@')[1] ?? '') === userDomain : false;
			}),
	);

	const records: VendorRecord[] = [];
	for (const msg of messages) {
		const labels = new Set(msg.labelIds ?? []);
		const isDraft = labels.has('DRAFT');
		if (excludeDrafts && isDraft) continue;
		const fromRaw = headerOf(msg, 'From');
		const from = parseFromHeader(fromRaw);
		if (!from.email) continue;

		// Intentionally discard Bcc to avoid exposing hidden recipients.
		const toEmails = extractEmails(headerOf(msg, 'To'));
		const ccEmails = extractEmails(headerOf(msg, 'Cc'));
		const participantEmails = [...new Set([from.email, ...toEmails, ...ccEmails])].sort();
		const participantDomains = extractDomains(participantEmails);

		const listUnsub = headerOf(msg, 'List-Unsubscribe');
		const precedence = (headerOf(msg, 'Precedence') ?? '').toLowerCase();
		const autoSubmitted = (headerOf(msg, 'Auto-Submitted') ?? '').toLowerCase();
		const isReply = Boolean(headerOf(msg, 'In-Reply-To') || headerOf(msg, 'References'));
		const signals = {
			isDraft,
			hasListUnsubscribe: Boolean(listUnsub),
			isBulkPrecedence: precedence === 'bulk' || precedence === 'list',
			isAutoSubmitted: Boolean(autoSubmitted && autoSubmitted !== 'no'),
			isReply,
			threadHasUserDomainSender,
			isAutomated: false,
		};
		signals.isAutomated = isAutomatedSender(from.email, signals);

		const isOutbound =
			labels.has('SENT') ||
			from.email === mailbox.toLowerCase() ||
			Boolean(
				userDomain &&
					registrableDomain(from.email.split('@')[1] ?? '') === userDomain &&
					participantEmails.some((e) => registrableDomain(e.split('@')[1] ?? '') !== userDomain),
			);

		const extracted = extractEmailBody(msg.payload, msg.snippet ?? '');
		const sentMs = msg.internalDate ? Number(msg.internalDate) : Date.parse(headerOf(msg, 'Date') ?? '');
		const sentAt = Number.isFinite(sentMs) ? new Date(sentMs).toISOString() : new Date().toISOString();
		const messageIdHeader = headerOf(msg, 'Message-ID') ?? msg.id;
		const id = stableEmailId(messageIdHeader, msg.id);

		records.push({
			id,
			values: {
				message_id: messageIdHeader,
				thread_id: msg.threadId || thread.id,
				subject: headerOf(msg, 'Subject') || '(No subject)',
				snippet: extracted.snippet,
				body: { format: 'markdown', value: extracted.markdown },
				direction: isOutbound ? 'outbound' : 'inbound',
				from_email: from.email,
				from_name: from.name,
				to_emails: toEmails,
				cc_emails: ccEmails,
				participant_emails: participantEmails,
				participant_domains: participantDomains,
				sent_at: sentAt,
				mailbox: mailbox.toLowerCase(),
				has_attachments: extracted.attachmentNames.length > 0,
				attachment_names: extracted.attachmentNames,
				signals,
			},
		});
	}
	return records;
}

function lookbackDaysOf(ctx: CallContext): number {
	const raw = (ctx.credential.options as Record<string, unknown> | undefined)?.lookbackDays;
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : DEFAULT_LOOKBACK_DAYS;
}

function excludeDraftsOf(ctx: CallContext): boolean {
	const raw = (ctx.credential.options as Record<string, unknown> | undefined)?.excludeDrafts;
	return raw === undefined ? true : Boolean(raw);
}

async function resolveMailbox(ctx: CallContext): Promise<string> {
	if (typeof ctx.credential.email === 'string' && ctx.credential.email.includes('@')) {
		return ctx.credential.email;
	}
	const profile = await google<{ emailAddress?: string }>(ctx, `${GMAIL}/profile`);
	return profile.emailAddress ?? '';
}

async function listThreadsWindow(
	ctx: CallContext,
	startMs: number,
	endMs: number,
	maxResults: number,
	pageToken?: string,
): Promise<{ threads: { id: string }[]; nextPageToken?: string }> {
	const afterSec = Math.floor(startMs / 1000);
	const beforeSec = Math.floor(endMs / 1000) + 1;
	const qParts = [`after:${afterSec}`, `before:${beforeSec}`, '-filename:ics'];
	if (excludeDraftsOf(ctx)) qParts.push('-in:draft');
	const params = new URLSearchParams({
		q: qParts.join(' '),
		maxResults: String(Math.min(Math.max(maxResults, 1), MAX_PAGE)),
	});
	if (pageToken) params.set('pageToken', pageToken);
	const res = await google<{ threads?: { id: string }[]; nextPageToken?: string }>(
		ctx,
		`${GMAIL}/threads?${params.toString()}`,
	);
	return { threads: res.threads ?? [], nextPageToken: res.nextPageToken };
}

async function changes(ctx: CallContext, req: ChangesRequest): Promise<ChangesPage> {
	if (req.object !== 'emails') throw new ConnectorError('not_found', `Unknown Gmail object '${req.object}'.`);
	const nowMs = Date.now();
	const prev = decodeCursor(req.cursor);
	const mode: 'backfill' | 'incremental' = prev ? prev.mode : 'backfill';

	let windowStartMs: number;
	let windowEndMs: number;
	let pageToken: string | undefined;
	if (!prev) {
		windowStartMs = nowMs - lookbackDaysOf(ctx) * 86_400_000;
		windowEndMs = nowMs;
	} else if (prev.pageToken && prev.windowStartMs && prev.windowEndMs) {
		windowStartMs = prev.windowStartMs;
		windowEndMs = prev.windowEndMs;
		pageToken = prev.pageToken;
	} else {
		// Next incremental sync starts 3 hours behind watermark for late-arriving messages.
		windowStartMs = Math.max(0, prev.watermarkMs - ROLLING_OVERLAP_MS);
		windowEndMs = nowMs;
	}

	const mailbox = await resolveMailbox(ctx);
	const excludeDrafts = excludeDraftsOf(ctx);
	const list = await listThreadsWindow(ctx, windowStartMs, windowEndMs, Math.min(req.pageSize, 50), pageToken);

	const threads = await mapChunked(list.threads, THREAD_FETCH_CONCURRENCY, (t) =>
		google<GmailThread>(ctx, `${GMAIL}/threads/${encodeURIComponent(t.id)}?format=full`),
	);

	const wanted = new Set(req.fields);
	const items: VendorRecord[] = [];
	for (const t of threads) {
		for (const rec of convertThread(t, mailbox, excludeDrafts)) {
			items.push({
				id: rec.id,
				values: Object.fromEntries(Object.entries(rec.values).filter(([k]) => wanted.size === 0 || wanted.has(k))),
			});
		}
	}

	const hasMore = Boolean(list.nextPageToken);
	const nextCursor: GmailCursor = hasMore
		? {
				v: 1,
				mode,
				watermarkMs: prev?.watermarkMs ?? windowEndMs,
				windowStartMs,
				windowEndMs,
				pageToken: list.nextPageToken,
			}
		: { v: 1, mode: 'incremental', watermarkMs: windowEndMs };

	return {
		items,
		deletedIds: [],
		cursor: encodeCursor(nextCursor),
		hasMore,
	};
}

async function query(ctx: CallContext, req: QueryRequest) {
	if (req.object !== 'emails') throw new ConnectorError('not_found', `Unknown Gmail object '${req.object}'.`);
	const page = await changes(ctx, {
		object: req.object,
		fields: req.fields,
		pageSize: Math.min(req.pageSize, 50),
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

export function googleGmailConnector(config: GoogleGmailConfig) {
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
			name: 'google-gmail',
			label: 'Gmail',
			contractVersion: '1',
			brand: {
				buttonStyle: 'branded-light',
			},
			connectOptions: [
				{
					name: 'lookbackDays',
					kind: 'select',
					label: 'Initial email history',
					help: 'How far back to sync emails on your first connection.',
					default: '90',
					options: [
						{ value: '30', label: 'Last 30 days' },
						{ value: '90', label: 'Last 90 days' },
						{ value: '180', label: 'Last 180 days' },
					],
				},
				{
					name: 'excludeDrafts',
					kind: 'boolean',
					label: 'Skip draft messages',
					default: true,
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
					'Your Google Workspace only lets trusted apps read Gmail. In the **Google Admin console**, open **Security → Access and data control → API controls → Manage Third-Party App Access**, find Sharable, and set it to **Trusted**.',
			},
		},
		auth: {
			resolveOptions: (raw) => {
				const lookbackDays = String(raw.lookbackDays ?? '90');
				if (!['30', '90', '180'].includes(lookbackDays)) {
					throw new Error('Choose 30, 90, or 180 days for initial email history.');
				}
				return {
					values: {
						lookbackDays,
						excludeDrafts: raw.excludeDrafts === undefined ? true : Boolean(raw.excludeDrafts),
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
					throw new ConnectorError('credentials_expired', 'This Gmail connection needs to be connected again.');
				const next = await token(fetchImpl, { grant_type: 'refresh_token', refresh_token: credential.refreshToken });
				return { ...credential, ...next, refreshToken: next.refreshToken ?? credential.refreshToken };
			},
			check: async (ctx) => {
				const profile = await google<{ emailAddress?: string }>(ctx, `${GMAIL}/profile`);
				return { status: 'ok', account: profile.emailAddress };
			},
		},
		async catalog(_ctx, req) {
			const obj = emailsCatalogObject();
			if (req.object && req.object !== obj.name)
				throw new ConnectorError('not_found', `Unknown Gmail object '${req.object}'.`);
			return { objects: [obj] };
		},
		records: { query, changes },
	});
}
