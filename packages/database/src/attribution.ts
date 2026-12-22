/**
 * Cross-subdomain marketing attribution contract from `sharable.work` (`sharable_attr` cookie + fallback query params).
 *
 * Stored as nullable JSONB on the user's initial workspace (`workspaces.attribution`) so growth engineering can join
 * acquisition channels directly against `workspace_billing` and `usage_events` in SQL.
 */

export const ATTRIBUTION_COOKIE_NAME = 'sharable_attr';

export const ATTRIBUTION_CHANNELS = [
	'ai_search',
	'organic_search',
	'developer_community',
	'social',
	'paid',
	'email',
	'referral',
	'campaign',
	'direct',
] as const;

export type AttributionChannel = (typeof ATTRIBUTION_CHANNELS)[number];

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref'] as const;
export type UtmKey = (typeof UTM_KEYS)[number];

export type MarketingUtm = Partial<Record<UtmKey, string>>;

export interface MarketingAttribution {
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

/** Validate and bound an incoming attribution payload; returns `undefined` if empty or invalid. */
export function sanitizeAttribution(raw: unknown): MarketingAttribution | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const out: MarketingAttribution = {};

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

	// Must have at least one substantive attribution signal (not just `source`).
	const signalKeys = Object.keys(out).filter((k) => k !== 'source');
	return signalKeys.length > 0 ? out : undefined;
}

/** Extract and parse the `sharable_attr` cookie from an HTTP `Cookie` header or `document.cookie` string. */
export function parseAttributionCookieHeader(
	cookieHeader: string | null | undefined,
): MarketingAttribution | undefined {
	if (!cookieHeader) return undefined;
	const parts = cookieHeader.split(';');
	let rawVal: string | undefined;
	for (const part of parts) {
		const eq = part.indexOf('=');
		if (eq === -1) continue;
		const name = part.slice(0, eq).trim();
		if (name === ATTRIBUTION_COOKIE_NAME) {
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
		return sanitized ? { ...sanitized, source: sanitized.source ?? 'cookie' } : undefined;
	} catch {
		return undefined;
	}
}
