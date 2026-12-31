/**
 * Operator signup notification emails (opt-in via `SHARABLE_SIGNUP_NOTIFY_EMAILS`; off by default for open-source
 * and self-hosted installs). Captures request-scoped signup context (landing-page idea, selected plan, invite info,
 * and first-party referral/UTM attribution) without modifying Better Auth's schema.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { newUserSignupMail, type SignupAttribution } from '@sharablework/core';
import type { MailPort } from '@sharablework/platform';

export const SIGNUP_CONTEXT_HEADER = 'x-sharable-signup-context';

const ATTR_COOKIE = 'sharable_attr';
const DISABLED_VALUES = new Set(['off', 'false', '0', 'none']);
const MAX_HEADER_BYTES = 4096;
const MAX_IDEA_CHARS = 1500;
const MAX_FIELD_CHARS = 240;
const MAX_TRAIL_ITEMS = 12;
const PENDING_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING_ENTRIES = 1000;

export interface SignupContext {
	method?: string;
	idea?: string;
	plan?: string;
	invitedTo?: { workspace: string; app?: string; from?: string };
	attribution?: SignupAttribution;
	referer?: string;
}

/**
 * Parse `SHARABLE_SIGNUP_NOTIFY_EMAILS` into a deduplicated list of recipient addresses.
 * Returns an empty list (feature disabled) when unset, empty, or set to `off` / `false` / `0` / `none`.
 */
export function parseSignupNotifyEmails(raw: string | undefined): string[] {
	const trimmed = raw?.trim();
	if (!trimmed || DISABLED_VALUES.has(trimmed.toLowerCase())) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of trimmed.split(',')) {
		const email = part.trim();
		const lower = email.toLowerCase();
		if (!email.includes('@') || seen.has(lower)) continue;
		seen.add(lower);
		out.push(email);
	}
	return out;
}

function cleanStr(v: unknown, max = MAX_FIELD_CHARS): string | undefined {
	if (typeof v !== 'string') return undefined;
	const s = v.trim();
	if (!s) return undefined;
	return s.length > max ? s.slice(0, max) : s;
}

function cleanTrail(v: unknown): string[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const items = v
		.map((item) => cleanStr(item, 120))
		.filter((item): item is string => Boolean(item))
		.slice(0, MAX_TRAIL_ITEMS);
	return items.length > 0 ? items : undefined;
}

function normalizeAttribution(raw: unknown): SignupAttribution | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const firstUtm =
		obj.first_utm && typeof obj.first_utm === 'object' && !Array.isArray(obj.first_utm)
			? (obj.first_utm as Record<string, unknown>)
			: undefined;
	const lastUtm =
		obj.last_utm && typeof obj.last_utm === 'object' && !Array.isArray(obj.last_utm)
			? (obj.last_utm as Record<string, unknown>)
			: undefined;

	const attr: SignupAttribution = {
		firstChannel: cleanStr(obj.firstChannel ?? obj.first_channel, 80),
		firstDetail: cleanStr(obj.firstDetail ?? obj.first_detail, 120),
		firstLanding: cleanStr(obj.firstLanding ?? obj.first_landing),
		firstRef: cleanStr(obj.firstRef ?? obj.first_ref),
		lastChannel: cleanStr(obj.lastChannel ?? obj.last_channel, 80),
		lastDetail: cleanStr(obj.lastDetail ?? obj.last_detail, 120),
		lastLanding: cleanStr(obj.lastLanding ?? obj.last_landing),
		lastRef: cleanStr(obj.lastRef ?? obj.last_ref),
		utmSource: cleanStr(obj.utmSource ?? lastUtm?.utm_source ?? firstUtm?.utm_source, 120),
		utmMedium: cleanStr(obj.utmMedium ?? lastUtm?.utm_medium ?? firstUtm?.utm_medium, 120),
		utmCampaign: cleanStr(obj.utmCampaign ?? lastUtm?.utm_campaign ?? firstUtm?.utm_campaign, 120),
		utmTerm: cleanStr(obj.utmTerm ?? lastUtm?.utm_term ?? firstUtm?.utm_term, 120),
		utmContent: cleanStr(obj.utmContent ?? lastUtm?.utm_content ?? firstUtm?.utm_content, 120),
		ref: cleanStr(obj.ref ?? lastUtm?.ref ?? firstUtm?.ref, 120),
		trail: cleanTrail(obj.trail),
	};
	return Object.values(attr).some((v) => v !== undefined) ? attr : undefined;
}

/** Parse the first-party `sharable_attr` cookie set by `sharable.work` into structured attribution. */
export function parseAttributionCookieHeader(cookieHeader: string | null): SignupAttribution | undefined {
	if (!cookieHeader) return undefined;
	const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${ATTR_COOKIE}=([^;]*)`));
	if (!match?.[1]) return undefined;
	try {
		const decoded = decodeURIComponent(match[1]);
		return normalizeAttribution(JSON.parse(decoded));
	} catch {
		return undefined;
	}
}

/** Decode the base64url UTF-8 JSON payload carried by `x-sharable-signup-context`. */
export function decodeSignupContextHeader(raw: string | null): Partial<SignupContext> {
	if (!raw || raw.length > MAX_HEADER_BYTES) return {};
	try {
		const json = Buffer.from(raw, 'base64url').toString('utf8');
		const parsed = JSON.parse(json) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const obj = parsed as Record<string, unknown>;
		const method = cleanStr(obj.method, 40);
		const idea = cleanStr(obj.idea, MAX_IDEA_CHARS);
		const plan = cleanStr(obj.plan, 120);
		const attribution = normalizeAttribution(obj.attribution);
		return {
			...(method ? { method } : {}),
			...(idea ? { idea } : {}),
			...(plan ? { plan } : {}),
			...(attribution ? { attribution } : {}),
		};
	} catch {
		return {};
	}
}

function mergeAttribution(
	base: SignupAttribution | undefined,
	override: SignupAttribution | undefined,
): SignupAttribution | undefined {
	if (!base) return override;
	if (!override) return base;
	return {
		firstChannel: override.firstChannel ?? base.firstChannel,
		firstDetail: override.firstDetail ?? base.firstDetail,
		firstLanding: override.firstLanding ?? base.firstLanding,
		firstRef: override.firstRef ?? base.firstRef,
		lastChannel: override.lastChannel ?? base.lastChannel,
		lastDetail: override.lastDetail ?? base.lastDetail,
		lastLanding: override.lastLanding ?? base.lastLanding,
		lastRef: override.lastRef ?? base.lastRef,
		utmSource: override.utmSource ?? base.utmSource,
		utmMedium: override.utmMedium ?? base.utmMedium,
		utmCampaign: override.utmCampaign ?? base.utmCampaign,
		utmTerm: override.utmTerm ?? base.utmTerm,
		utmContent: override.utmContent ?? base.utmContent,
		ref: override.ref ?? base.ref,
		trail: override.trail ?? base.trail,
	};
}

export function mergeSignupContext(
	base: SignupContext | undefined,
	override: SignupContext | undefined,
): SignupContext {
	if (!base) return override ?? {};
	if (!override) return base;
	const attribution = mergeAttribution(base.attribution, override.attribution);
	return {
		...(base.method || override.method ? { method: override.method ?? base.method } : {}),
		...(base.idea || override.idea ? { idea: override.idea ?? base.idea } : {}),
		...(base.plan || override.plan ? { plan: override.plan ?? base.plan } : {}),
		...(base.invitedTo || override.invitedTo ? { invitedTo: override.invitedTo ?? base.invitedTo } : {}),
		...(attribution ? { attribution } : {}),
		...(base.referer || override.referer ? { referer: override.referer ?? base.referer } : {}),
	};
}

function inferMethodFromPath(path: string | undefined): string | undefined {
	if (!path) return undefined;
	if (path.includes('/sign-up/email')) return 'password';
	if (path.includes('/magic-link')) return 'magic_link';
	if (path.includes('/email-otp')) return 'email_otp';
	if (path.includes('/sso/') || path.includes('/callback/')) return 'sso';
	return undefined;
}

/** Extract signup context from an incoming auth or invite HTTP request. */
export function extractSignupContextFromRequest(req: Request, path?: string): SignupContext {
	const headerCtx = decodeSignupContextHeader(req.headers.get(SIGNUP_CONTEXT_HEADER));
	const cookieAttr = parseAttributionCookieHeader(req.headers.get('cookie'));
	const attribution = mergeAttribution(cookieAttr, headerCtx.attribution);
	const referer = cleanStr(req.headers.get('referer'));
	const method = headerCtx.method ?? inferMethodFromPath(path ?? new URL(req.url).pathname);
	return {
		...(method ? { method } : {}),
		...(headerCtx.idea ? { idea: headerCtx.idea } : {}),
		...(headerCtx.plan ? { plan: headerCtx.plan } : {}),
		...(attribution ? { attribution } : {}),
		...(referer ? { referer } : {}),
	};
}

/**
 * Per-server tracker carrying signup context across both synchronous auth calls (AsyncLocalStorage) and
 * multi-step flows such as email magic links, 6-digit codes, and invitation links (bounded TTL cache by email).
 */
export class SignupContextTracker {
	private readonly als = new AsyncLocalStorage<SignupContext>();
	private readonly pending = new Map<string, { ctx: SignupContext; expiresAt: number }>();

	run<T>(ctx: SignupContext, fn: () => Promise<T>): Promise<T> {
		return this.als.run(ctx, fn);
	}

	rememberForEmail(email: string, ctx: SignupContext): void {
		const key = email.trim().toLowerCase();
		if (!key) return;
		const now = Date.now();
		this.prune(now);
		const existing = this.pending.get(key);
		const merged = mergeSignupContext(existing && existing.expiresAt > now ? existing.ctx : undefined, ctx);
		this.pending.delete(key);
		if (this.pending.size >= MAX_PENDING_ENTRIES) {
			const oldest = this.pending.keys().next().value;
			if (oldest !== undefined) this.pending.delete(oldest);
		}
		this.pending.set(key, { ctx: merged, expiresAt: now + PENDING_TTL_MS });
	}

	consumeForEmail(email: string): SignupContext {
		const key = email.trim().toLowerCase();
		const now = Date.now();
		const entry = key ? this.pending.get(key) : undefined;
		if (key) this.pending.delete(key);
		const stashed = entry && entry.expiresAt > now ? entry.ctx : undefined;
		const current = this.als.getStore();
		// Prefer explicit invite context from the stashed step over the generic magic_link verify path.
		const merged = mergeSignupContext(stashed, current);
		if (stashed?.method === 'invite' && (!current?.method || current.method === 'magic_link')) {
			merged.method = 'invite';
		}
		return merged;
	}

	private prune(now: number): void {
		for (const [k, v] of this.pending) {
			if (v.expiresAt <= now) this.pending.delete(k);
		}
	}
}

export async function notifyUserSignup(opts: {
	recipients: string[];
	mail: MailPort | undefined;
	user: { id: string; email: string; name: string };
	workspace?: { name: string; slug: string };
	context?: SignupContext;
	signedUpAt?: Date;
	appUrl?: string;
}): Promise<void> {
	if (opts.recipients.length === 0 || !opts.mail) return;
	const signedUpAt = opts.signedUpAt ?? new Date();
	const results = await Promise.allSettled(
		opts.recipients.map((to) =>
			opts.mail?.send(
				newUserSignupMail({
					to,
					user: opts.user,
					workspace: opts.workspace,
					method: opts.context?.method,
					idea: opts.context?.idea,
					plan: opts.context?.plan,
					invitedTo: opts.context?.invitedTo,
					attribution: opts.context?.attribution,
					referer: opts.context?.referer,
					signedUpAt,
					appUrl: opts.appUrl,
				}),
			),
		),
	);
	for (const r of results) {
		if (r.status === 'rejected') {
			console.error('Could not send signup notification email', r.reason);
		}
	}
}
