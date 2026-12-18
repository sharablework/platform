/**
 * Cryptographic helpers for the Slack extension:
 * - Timing-safe Slack request signature verification (`X-Slack-Signature`, 5-min replay window)
 * - Signed expiring tokens (OAuth state, Standardized Auth state, signed snapshot/embed URLs)
 * - Optional AES-256-GCM encryption at rest for stored tokens
 */
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	hkdfSync,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto';

const MAX_TIMESTAMP_DRIFT_SECONDS = 60 * 5;

/** Verify a Slack HTTP request signature (`v0=<hex>`) and replay timestamp. */
export function verifySlackSignature(opts: {
	signingSecret: string;
	timestamp: string | null | undefined;
	signature: string | null | undefined;
	rawBody: string;
	nowSeconds?: number;
}): boolean {
	if (!opts.signingSecret || !opts.timestamp || !opts.signature) return false;
	const ts = Number(opts.timestamp);
	if (!Number.isFinite(ts)) return false;
	const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
	if (Math.abs(now - ts) > MAX_TIMESTAMP_DRIFT_SECONDS) return false;
	const base = `v0:${opts.timestamp}:${opts.rawBody}`;
	const expected = `v0=${createHmac('sha256', opts.signingSecret).update(base).digest('hex')}`;
	const a = Buffer.from(expected, 'utf8');
	const b = Buffer.from(opts.signature, 'utf8');
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/** Produce a Slack-compatible signature (useful for tests and local harnesses). */
export function signSlackRequest(signingSecret: string, timestamp: string, rawBody: string): string {
	return `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;
}

/** Sign a JSON payload with an expiration timestamp (seconds from now). */
export function signToken<T extends object>(
	payload: T,
	secret: string,
	ttlSeconds: number,
	nowMs = Date.now(),
): string {
	const envelope = { ...payload, exp: Math.floor(nowMs / 1000) + ttlSeconds };
	const body = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
	const sig = createHmac('sha256', secret).update(body).digest('base64url');
	return `${body}.${sig}`;
}

/** Verify and decode a signed token. Returns `undefined` if tampered or expired. */
export function verifyToken<T extends object>(
	token: string | undefined,
	secret: string,
	nowMs = Date.now(),
): T | undefined {
	if (!token) return undefined;
	const dot = token.indexOf('.');
	if (dot <= 0) return undefined;
	const body = token.slice(0, dot);
	const sig = token.slice(dot + 1);
	const expected = createHmac('sha256', secret).update(body).digest('base64url');
	const a = Buffer.from(expected, 'utf8');
	const b = Buffer.from(sig, 'utf8');
	if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
	try {
		const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp?: number };
		if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(nowMs / 1000)) return undefined;
		return parsed;
	} catch {
		return undefined;
	}
}

function deriveTokenKey(secret: string): Buffer {
	return Buffer.from(hkdfSync('sha256', secret, 'sharable-slack-v2', 'token-encryption', 32));
}

/** Encrypt a sensitive string (bot token / user token) using AES-256-GCM with an HKDF-derived key. */
export function encryptSecret(plaintext: string, secret: string): string {
	const key = deriveTokenKey(secret);
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return `v2:${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

/** Decrypt a value produced by `encryptSecret` (supports v2 HKDF and legacy v1 SHA-256). */
export function decryptSecret(stored: string, secret: string): string {
	const isV2 = stored.startsWith('v2:');
	const isV1 = stored.startsWith('v1:');
	if (!isV2 && !isV1) return stored;
	const parts = stored.slice(3).split('.');
	if (parts.length !== 3) throw new Error('Corrupt encrypted secret.');
	const [ivB64, tagB64, dataB64] = parts;
	const key = isV2 ? deriveTokenKey(secret) : createHash('sha256').update(secret).digest();
	const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
	decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
	return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
}
