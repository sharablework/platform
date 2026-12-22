/**
 * Rate limits (§2 table, §12): 600 requests a minute for each signed-in caller on the APIs and MCP, 60 a minute for
 * each address that calls without signing in (public forms, public apps and MCP, web endpoints). WAF limits addresses
 * at the edge too; this limit counts per caller, which WAF can't see.
 *
 * Counts are kept in each API task's memory, in one-minute windows: with several tasks behind the load balancer a
 * caller can get up to that many times the limit. That is enough to stop a runaway loop, which is what it is for.
 */
import { createHash } from 'node:crypto';
import { ProblemError } from '@sharablework/metadata';
import type { MiddlewareHandler } from 'hono';

export interface RateLimits {
	/** Requests a minute for each signed-in caller (a session, a token). */
	perMinute: number;
	/** Requests a minute for each address calling without credentials. */
	anonymousPerMinute: number;
}

export type RateLimitObserver = (obs: {
	callerKind: 'signed_in' | 'anonymous';
	count: number;
	limit: number;
	hit: boolean;
}) => void;

export const DEFAULT_RATE_LIMITS: RateLimits = { perMinute: 600, anonymousPerMinute: 60 };

/** Routes that aren't counted: health checks, function callbacks, Stripe webhooks, and Slack signature-verified webhooks. */
const EXEMPT = /^\/api\/(health$|fn\/|webhooks\/stripe$|slack\/(events|interactions|options|mcp)$)/;

const MAX_BUCKETS = 50_000;

/** Extract the caller's IP address using the trusted edge header when configured. */
export function clientIp(headers: Headers): string {
	const edge = process.env.SHARABLE_CLIENT_IP_HEADER;
	if (edge) return headers.get(edge)?.trim() || 'unknown';
	return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

/** Who is calling: the credential they present, or else their address. */
export function callerKey(headers: Headers): { key: string; ipKey: string; signedIn: boolean } {
	const ipKey = `a:${clientIp(headers)}`;
	const auth = headers.get('authorization');
	const cookie = headers.get('cookie') ?? '';
	const session = /(?:^|;\s*)(?:__Secure-)?(?:better-auth\.session_token|sharable_link)=([^;]+)/.exec(cookie)?.[1];
	const credential = auth ?? session;
	if (credential)
		return {
			key: `c:${createHash('sha256').update(credential).digest('base64url').slice(0, 22)}`,
			ipKey,
			signedIn: true,
		};
	return { key: ipKey, ipKey, signedIn: false };
}

function setBounded(
	map: Map<string, { window: number; n: number }>,
	key: string,
	value: { window: number; n: number },
) {
	if (map.has(key)) map.delete(key);
	else if (map.size >= MAX_BUCKETS) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

export function rateLimit(
	limits: RateLimits,
	now: () => number = Date.now,
	onObserve?: RateLimitObserver,
): MiddlewareHandler {
	const counts = new Map<string, { window: number; n: number }>();
	const ipInvalid = new Map<string, { window: number; n: number }>();
	let swept = 0;
	return async (c, next) => {
		const path = new URL(c.req.url).pathname;
		if (EXEMPT.test(path) || !(path.startsWith('/api/') || path.startsWith('/mcp'))) return next();
		const { key, ipKey, signedIn } = callerKey(c.req.raw.headers);
		const t = now();
		const window = Math.floor(t / 60_000);
		if (window !== swept) {
			// Forget earlier windows, once a minute.
			for (const [k, v] of counts) if (v.window !== window) counts.delete(k);
			for (const [k, v] of ipInvalid) if (v.window !== window) ipInvalid.delete(k);
			swept = window;
		}
		const tooMany = (limit: number, isSignedIn: boolean) => {
			const retry = Math.max(1, Math.ceil(((window + 1) * 60_000 - t) / 1000));
			c.header('Retry-After', String(retry));
			return new ProblemError(
				'tooManyRequests',
				`Too many requests: at most ${limit} a minute${isSignedIn ? '' : ' without signing in'}. Try again in ${retry} seconds.`,
			);
		};
		if (!signedIn) {
			const entry = counts.get(ipKey);
			const n = entry?.window === window ? entry.n + 1 : 1;
			setBounded(counts, ipKey, { window, n });
			const hit = n > limits.anonymousPerMinute;
			onObserve?.({ callerKind: 'anonymous', count: n, limit: limits.anonymousPerMinute, hit });
			if (hit) throw tooMany(limits.anonymousPerMinute, false);
			await next();
			return;
		}
		// Never allow rotating fake Authorization/Cookie headers to bypass anonymous IP limits.
		const bad = ipInvalid.get(ipKey);
		if (bad?.window === window && bad.n >= limits.anonymousPerMinute) {
			onObserve?.({ callerKind: 'anonymous', count: bad.n + 1, limit: limits.anonymousPerMinute, hit: true });
			throw tooMany(limits.anonymousPerMinute, false);
		}
		const entry = counts.get(key);
		const n = entry?.window === window ? entry.n + 1 : 1;
		setBounded(counts, key, { window, n });
		const hit = n > limits.perMinute;
		onObserve?.({ callerKind: 'signed_in', count: n, limit: limits.perMinute, hit });
		if (hit) throw tooMany(limits.perMinute, true);
		await next();
		// If authentication rejected the presented credential (401), charge the caller's IP anonymous bucket and drop
		// the fake credential key so spoofed headers cannot bypass limits or bloat memory.
		if (c.res.status === 401) {
			counts.delete(key);
			const prev = ipInvalid.get(ipKey);
			const inv = prev?.window === window ? prev.n + 1 : 1;
			setBounded(ipInvalid, ipKey, { window, n: inv });
		}
	};
}
