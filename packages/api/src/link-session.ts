/**
 * Link sessions (§10.8): what a one-time sign-in link starts. A signed, HttpOnly cookie that names one person and
 * one app for 12 hours. It reaches only that app's runtime, preview and Studio pages (and the read-only lists the
 * Studio shell needs); anything else asks for a full sign-in. A real session always wins over a link session, and
 * MCP never accepts one.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';

export const LINK_COOKIE = 'sharable_link';
export const LINK_SESSION_SECONDS = 12 * 60 * 60;

export interface LinkSession {
	userId: string;
	name: string;
	email: string;
	workspaceId: string;
	workspaceSlug: string;
	app: string;
	exp: number;
}

function secret(): string {
	const s = process.env.BETTER_AUTH_SECRET;
	if (!s) {
		if (process.env.NODE_ENV === 'production' || process.env.SHARABLE_HOST === 'cloud')
			throw new Error('BETTER_AUTH_SECRET must be set in production.');
		return 'sharable-local-development-secret-change-me';
	}
	return s;
}

function sign(payload: string): string {
	return createHmac('sha256', secret()).update(payload).digest('base64url');
}

export function encodeLinkSession(s: LinkSession): string {
	const payload = Buffer.from(JSON.stringify(s)).toString('base64url');
	return `${payload}.${sign(payload)}`;
}

export function decodeLinkSession(value: string | undefined): LinkSession | undefined {
	if (!value) return undefined;
	const [payload, sig] = value.split('.');
	if (!payload || !sig) return undefined;
	const expected = Buffer.from(sign(payload));
	const given = Buffer.from(sig);
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
	try {
		const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as LinkSession;
		return s.exp > Date.now() ? s : undefined;
	} catch {
		return undefined;
	}
}

export function readLinkSession(c: Context): LinkSession | undefined {
	const cookie = c.req.header('cookie') ?? '';
	const m = new RegExp(`(?:^|;\\s*)${LINK_COOKIE}=([^;]+)`).exec(cookie);
	return decodeLinkSession(m?.[1]);
}

function secureFlag(publicUrl?: string): string {
	const isHttps = Boolean(publicUrl?.startsWith('https://')) || process.env.NODE_ENV === 'production';
	return isHttps ? '; Secure' : '';
}

export function linkCookie(s: LinkSession, publicUrl?: string): string {
	return `${LINK_COOKIE}=${encodeLinkSession(s)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${LINK_SESSION_SECONDS}${secureFlag(publicUrl)}`;
}

export function clearLinkCookie(publicUrl?: string): string {
	return `${LINK_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag(publicUrl)}`;
}

/** The API routes a link session may use: its app's data/preview, and read-only admin/Studio views. */
export function linkAllows(s: LinkSession, method: string, path: string): boolean {
	const ws = `(?:${escapeRegExp(s.workspaceSlug)}|${escapeRegExp(s.workspaceId)})`;
	const app = escapeRegExp(s.app);
	const any = ['^/api/me$', `^/api/w/${ws}/apps/${app}/(?:preview/)?v1(?:/.*)?$`];
	const readOnly = [
		`^/api/admin/v1/w/${ws}/apps/${app}(?:/.*)?$`,
		`^/api/admin/v1/w/${ws}/_runtime$`,
		`^/api/admin/v1/w/${ws}/(?:tables|assets|upgrades)$`,
		`^/api/admin/v1/w/${ws}/(?:tables|record-types|views)/[a-z0-9_]+$`,
	];
	if (any.some((r) => new RegExp(r).test(path))) return true;
	return (method === 'GET' || method === 'HEAD') && readOnly.some((r) => new RegExp(r).test(path));
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
