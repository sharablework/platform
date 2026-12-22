/**
 * Cross-subdomain attribution handoff from `sharable.work` (`sharable_attr` cookie + fallback query params).
 *
 * Captured synchronously on first render (mirroring `pending-prompt.ts` and `pending-plan.ts`) before client-side
 * redirects, URL stripping, or OAuth / magic-link round-trips can drop query parameters, and persisted in
 * `localStorage` for 30 days (matching the cookie's `Max-Age=2592000`).
 */
import { api } from '@sharablework/renderer';

export const ATTRIBUTION_COOKIE = 'sharable_attr';
export const ATTRIBUTION_STORAGE_KEY = 'sharable.attribution';
export const ATTRIBUTION_SYNCED_KEY = 'sharable.attributionSynced';

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref'] as const;
export type UtmKey = (typeof UTM_KEYS)[number];
export const ATTRIBUTION_QUERY_PARAMS = [...UTM_KEYS, 'sh_ch'] as const;

export type MarketingUtm = Partial<Record<UtmKey, string>>;

export interface SharableAttribution {
	aid?: string;
	first_channel?: string;
	first_detail?: string;
	first_landing?: string;
	first_ref?: string;
	first_utm?: MarketingUtm;
	first_seen?: string;
	last_channel?: string;
	last_detail?: string;
	last_landing?: string;
	last_ref?: string;
	last_utm?: MarketingUtm;
	last_seen?: string;
	last_page?: string;
	trail?: string[];
	source?: 'cookie' | 'query';
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_COOKIE_BYTES = 8_192;
const MAX_FIELD_LEN = 256;
const MAX_PATH_LEN = 512;
const MAX_TRAIL_ITEMS = 50;

function cleanString(value: unknown, maxLen = MAX_FIELD_LEN): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function cleanUtm(raw: unknown): MarketingUtm | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const out: MarketingUtm = {};
	for (const key of UTM_KEYS) {
		const val = cleanString(obj[key]);
		if (val) out[key] = val;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function cleanTrail(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: string[] = [];
	for (const item of raw) {
		if (out.length >= MAX_TRAIL_ITEMS) break;
		const s = cleanString(item, MAX_PATH_LEN);
		if (s) out.push(s);
	}
	return out.length > 0 ? out : undefined;
}

/** Validate and bound an attribution payload; returns `undefined` if no substantive fields exist. */
export function sanitizeAttribution(raw: unknown): SharableAttribution | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const out: SharableAttribution = {};

	const aid = cleanString(obj.aid, 128);
	if (aid) out.aid = aid;

	const first_channel = cleanString(obj.first_channel, 64);
	if (first_channel) out.first_channel = first_channel;

	const first_detail = cleanString(obj.first_detail);
	if (first_detail) out.first_detail = first_detail;

	const first_landing = cleanString(obj.first_landing, MAX_PATH_LEN);
	if (first_landing) out.first_landing = first_landing;

	const first_ref = cleanString(obj.first_ref);
	if (first_ref) out.first_ref = first_ref;

	const first_utm = cleanUtm(obj.first_utm);
	if (first_utm) out.first_utm = first_utm;

	const first_seen = cleanString(obj.first_seen, 64);
	if (first_seen) out.first_seen = first_seen;

	const last_channel = cleanString(obj.last_channel, 64);
	if (last_channel) out.last_channel = last_channel;

	const last_detail = cleanString(obj.last_detail);
	if (last_detail) out.last_detail = last_detail;

	const last_landing = cleanString(obj.last_landing, MAX_PATH_LEN);
	if (last_landing) out.last_landing = last_landing;

	const last_ref = cleanString(obj.last_ref);
	if (last_ref) out.last_ref = last_ref;

	const last_utm = cleanUtm(obj.last_utm);
	if (last_utm) out.last_utm = last_utm;

	const last_seen = cleanString(obj.last_seen, 64);
	if (last_seen) out.last_seen = last_seen;

	const last_page = cleanString(obj.last_page, MAX_PATH_LEN);
	if (last_page) out.last_page = last_page;

	const trail = cleanTrail(obj.trail);
	if (trail) out.trail = trail;

	if (obj.source === 'cookie' || obj.source === 'query') {
		out.source = obj.source;
	}

	const signalKeys = Object.keys(out).filter((k) => k !== 'source');
	return signalKeys.length > 0 ? out : undefined;
}

/** Parse the `sharable_attr` first-party cookie from `document.cookie` (URL-encoded JSON). */
export function parseAttributionCookie(cookieStr: string): SharableAttribution | undefined {
	if (!cookieStr) return undefined;
	let rawVal: string | undefined;
	for (const part of cookieStr.split(';')) {
		const eq = part.indexOf('=');
		if (eq === -1) continue;
		const name = part.slice(0, eq).trim();
		if (name === ATTRIBUTION_COOKIE) {
			rawVal = part.slice(eq + 1).trim();
			break;
		}
	}
	if (!rawVal || rawVal.length > MAX_COOKIE_BYTES) return undefined;

	let decoded: string;
	try {
		decoded = decodeURIComponent(rawVal);
	} catch {
		decoded = rawVal;
	}
	if (decoded.length > MAX_COOKIE_BYTES) return undefined;

	try {
		const parsed = JSON.parse(decoded) as unknown;
		const sanitized = sanitizeAttribution(parsed);
		return sanitized ? { ...sanitized, source: 'cookie' } : undefined;
	} catch {
		return undefined;
	}
}

function inferChannelFromParams(utm: MarketingUtm, shCh: string | undefined): string {
	if (shCh) return shCh;
	const medium = utm.utm_medium?.toLowerCase();
	if (medium) {
		if (/^(cpc|ppc|paid|paid_social|paid_search|display|sem|sponsored)$/.test(medium)) return 'paid';
		if (/^(email|newsletter)$/.test(medium)) return 'email';
		if (/^(social|social_organic)$/.test(medium)) return 'social';
		if (medium === 'referral') return 'referral';
	}
	if (utm.utm_source || utm.utm_campaign || utm.utm_medium || utm.utm_term || utm.utm_content) {
		return 'campaign';
	}
	if (utm.ref) return 'referral';
	return 'direct';
}

/**
 * Parse fallback attribution query parameters (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`,
 * `ref`, `sh_ch`) from a handoff URL query string.
 */
export function readQueryAttribution(
	search: string,
	opts: { pathname?: string; nowIso?: string } = {},
): SharableAttribution | undefined {
	const params = new URLSearchParams(search);
	const utm: MarketingUtm = {};
	for (const key of UTM_KEYS) {
		const val = cleanString(params.get(key));
		if (val) utm[key] = val;
	}
	const shCh = cleanString(params.get('sh_ch'), 64);
	if (Object.keys(utm).length === 0 && !shCh) return undefined;

	const channel = inferChannelFromParams(utm, shCh);
	const detail = utm.utm_source ?? utm.ref ?? shCh;
	const landing = cleanString(opts.pathname, MAX_PATH_LEN);
	const seen = opts.nowIso ?? new Date().toISOString();

	return sanitizeAttribution({
		first_channel: channel,
		...(detail ? { first_detail: detail } : {}),
		...(landing ? { first_landing: landing } : {}),
		...(utm.ref ? { first_ref: utm.ref } : {}),
		...(Object.keys(utm).length > 0 ? { first_utm: utm } : {}),
		first_seen: seen,
		last_channel: channel,
		...(detail ? { last_detail: detail } : {}),
		...(landing ? { last_landing: landing, last_page: landing } : {}),
		...(utm.ref ? { last_ref: utm.ref } : {}),
		...(Object.keys(utm).length > 0 ? { last_utm: utm } : {}),
		last_seen: seen,
		source: 'query',
	});
}

/**
 * Merge stored, cookie, and query-param attribution preserving first-touch semantics:
 * - Authoritative `sharable_attr` cookie upgrades a query-only stored record for first-touch fields.
 * - Existing first-touch fields from an earlier cookie/capture are preserved.
 * - Freshest last-touch fields (`last_*`, `last_page`, `trail`) win.
 */
export function mergeAttribution(
	stored: SharableAttribution | undefined,
	cookie: SharableAttribution | undefined,
	query: SharableAttribution | undefined,
): SharableAttribution | undefined {
	if (!stored && !cookie && !query) return undefined;

	// Determine the authoritative first-touch source:
	// 1. Stored cookie attribution (earliest verified first-touch)
	// 2. Incoming cookie attribution (upgrades a prior query-only capture)
	// 3. Stored query attribution
	// 4. Incoming query attribution
	const firstSource = stored?.source === 'cookie' || stored?.aid ? stored : (cookie ?? stored ?? query);

	// Determine last-touch source: cookie carries rich trail + last_page from sharable.work;
	// explicit query params on the handoff URL fill in missing last_utm/last_channel if cookie didn't have them.
	const lastSource = cookie ?? query ?? stored;

	const mergedUtmLast = cookie?.last_utm ?? query?.last_utm ?? stored?.last_utm;

	const merged: SharableAttribution = {
		...(firstSource?.aid ? { aid: firstSource.aid } : cookie?.aid ? { aid: cookie.aid } : {}),
		...(firstSource?.first_channel ? { first_channel: firstSource.first_channel } : {}),
		...(firstSource?.first_detail ? { first_detail: firstSource.first_detail } : {}),
		...(firstSource?.first_landing ? { first_landing: firstSource.first_landing } : {}),
		...(firstSource?.first_ref ? { first_ref: firstSource.first_ref } : {}),
		...(firstSource?.first_utm ? { first_utm: firstSource.first_utm } : {}),
		...(firstSource?.first_seen ? { first_seen: firstSource.first_seen } : {}),
		...(lastSource?.last_channel ? { last_channel: lastSource.last_channel } : {}),
		...(lastSource?.last_detail ? { last_detail: lastSource.last_detail } : {}),
		...(lastSource?.last_landing ? { last_landing: lastSource.last_landing } : {}),
		...(lastSource?.last_ref ? { last_ref: lastSource.last_ref } : {}),
		...(mergedUtmLast ? { last_utm: mergedUtmLast } : {}),
		...(lastSource?.last_seen ? { last_seen: lastSource.last_seen } : {}),
		...((cookie?.last_page ?? stored?.last_page ?? query?.last_page)
			? { last_page: cookie?.last_page ?? stored?.last_page ?? query?.last_page }
			: {}),
		...((cookie?.trail ?? stored?.trail) ? { trail: cookie?.trail ?? stored?.trail } : {}),
		source: cookie || stored?.source === 'cookie' ? 'cookie' : 'query',
	};

	return sanitizeAttribution(merged);
}

export function readStoredAttribution(): SharableAttribution | undefined {
	try {
		const raw = localStorage.getItem(ATTRIBUTION_STORAGE_KEY);
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as { attr?: unknown; at?: number };
		if (!parsed.at || Date.now() - parsed.at > THIRTY_DAYS_MS) {
			localStorage.removeItem(ATTRIBUTION_STORAGE_KEY);
			return undefined;
		}
		return sanitizeAttribution(parsed.attr);
	} catch {
		return undefined;
	}
}

export function saveStoredAttribution(attr: SharableAttribution): void {
	const sanitized = sanitizeAttribution(attr);
	if (!sanitized) return;
	try {
		localStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify({ attr: sanitized, at: Date.now() }));
	} catch {
		// Storage disabled (private browsing).
	}
}

export function clearStoredAttribution(): void {
	try {
		localStorage.removeItem(ATTRIBUTION_STORAGE_KEY);
	} catch {
		// Ignore.
	}
}

/**
 * Capture `sharable_attr` cookie + fallback query parameters and persist merged attribution into `localStorage`.
 * Safe to call synchronously on first render and on every route change.
 */
export function captureAttribution(opts?: {
	cookie?: string;
	search?: string;
	pathname?: string;
	nowIso?: string;
}): SharableAttribution | undefined {
	const cookieStr = opts?.cookie ?? (typeof document !== 'undefined' ? document.cookie : '');
	const search = opts?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
	const pathname = opts?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : undefined);

	const stored = readStoredAttribution();
	const fromCookie = parseAttributionCookie(cookieStr);
	const fromQuery = readQueryAttribution(search, { pathname, nowIso: opts?.nowIso });
	const merged = mergeAttribution(stored, fromCookie, fromQuery);
	if (merged && (fromCookie || fromQuery)) {
		saveStoredAttribution(merged);
	}
	return merged;
}

/** Flat event properties attached to funnel events (e.g., `user_signed_up`, `workspace_created`). */
export function attributionEventProps(attr: SharableAttribution | undefined): Record<string, unknown> {
	if (!attr) return {};
	const props: Record<string, unknown> = {};
	if (attr.aid) props.aid = attr.aid;
	if (attr.first_channel) props.first_channel = attr.first_channel;
	if (attr.first_detail) props.first_detail = attr.first_detail;
	if (attr.first_landing) props.first_landing = attr.first_landing;
	if (attr.first_ref) props.first_ref = attr.first_ref;
	if (attr.first_utm?.utm_source) props.first_utm_source = attr.first_utm.utm_source;
	if (attr.first_utm?.utm_medium) props.first_utm_medium = attr.first_utm.utm_medium;
	if (attr.first_utm?.utm_campaign) props.first_utm_campaign = attr.first_utm.utm_campaign;
	if (attr.last_channel) props.last_channel = attr.last_channel;
	if (attr.last_detail) props.last_detail = attr.last_detail;
	if (attr.last_page) props.last_page = attr.last_page;
	if (attr.trail?.length) props.journey_trail = attr.trail;
	if (attr.source) props.attribution_source = attr.source;
	return props;
}

function readSyncedUsers(): Set<string> {
	try {
		const raw = localStorage.getItem(ATTRIBUTION_SYNCED_KEY);
		if (!raw) return new Set();
		const arr = JSON.parse(raw) as unknown;
		return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
	} catch {
		return new Set();
	}
}

function markUserSynced(userId: string): void {
	try {
		const set = readSyncedUsers();
		set.add(userId);
		const trimmed = [...set].slice(-20);
		localStorage.setItem(ATTRIBUTION_SYNCED_KEY, JSON.stringify(trimmed));
	} catch {
		// Ignore.
	}
}

const inflightSync = new Set<string>();

/**
 * Sync captured client-side attribution (cookie or query fallback) to `POST /api/me/attribution` at most once per
 * signed-in user per browser. Backend enforces first-write-wins so existing attribution is never overwritten.
 */
export async function syncAttributionToBackend(
	userId: string,
	attr: SharableAttribution | undefined,
	postFn: (path: string, body: unknown) => Promise<unknown> = (p, b) => api.post(p, b),
): Promise<boolean> {
	if (!userId || !attr) return false;
	if (readSyncedUsers().has(userId) || inflightSync.has(userId)) return false;
	inflightSync.add(userId);
	try {
		await postFn('/api/me/attribution', { attribution: attr });
		markUserSynced(userId);
		return true;
	} catch {
		// Non-critical: never block or surface errors to the user.
		return false;
	} finally {
		inflightSync.delete(userId);
	}
}
