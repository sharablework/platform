/**
 * Secrets for code (§9.3): API keys and the like that functions need, per environment. Builders set and replace them
 * in the Studio; nobody reads a value back. A function gets only the secrets it declares, at run time.
 *
 * Also the egress proxy (§9.3 `fetch`, §11.5 SSRF): code reaches other services only through the platform, to the
 * hosts it declares, never to private, link-local or metadata addresses, and redirects are checked the same way.
 */
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import type { Db } from '@sharablework/database';
import { canBuild, type Principal, ProblemError, principalRef } from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import type { DefinitionsService } from './definitions.ts';

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export interface SecretSummary {
	name: string;
	updatedAt: string;
	updatedBy: string;
	/** Code that declares it, as `app/function`. */
	usedBy: string[];
}

const context = (workspaceId: string, environment: string, name: string) => ({
	workspaceId,
	environment,
	connectionId: `secret:${name}`,
	field: 'value',
});

export class SecretsService {
	/** Told when a secret is set or removed, so custom connector handles reload fresh credentials. */
	onChange?: (workspaceId: string) => void;

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly definitions: DefinitionsService,
	) {}

	/** Names only, with what uses them. */
	async list(p: Principal): Promise<SecretSummary[]> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can see secrets.');
		const rows = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('secrets').select(['name', 'updated_at', 'updated_by']).orderBy('name').execute());
		const snap = await this.definitions.snapshot(p);
		const used = new Map<string, string[]>();
		for (const fn of snap.functions.values())
			for (const s of fn.capabilities.secrets ?? []) used.set(s, [...(used.get(s) ?? []), fn.name]);
		const names = new Set([...rows.map((r) => r.name), ...used.keys()]);
		return [...names].sort().map((name) => {
			const r = rows.find((x) => x.name === name);
			return {
				name,
				updatedAt: r ? new Date(r.updated_at as unknown as string).toISOString() : '',
				updatedBy: r?.updated_by ?? '',
				usedBy: used.get(name) ?? [],
			};
		});
	}

	async set(p: Principal, name: string, value: string): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can set secrets.');
		if (!SECRET_NAME.test(name))
			throw new ProblemError('validation', 'Name a secret in capitals with underscores, like PAGERDUTY_ROUTING_KEY.');
		if (!value || value.length > 8192) throw new ProblemError('validation', 'Give the secret a value (at most 8 KB).');
		const ciphertext = await this.host.secrets.encrypt(value, context(p.workspaceId, p.environment, name));
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('secrets')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					name,
					ciphertext,
					updated_by: principalRef(p),
				})
				.onConflict((oc) =>
					oc
						.columns(['workspace_id', 'environment', 'name'])
						.doUpdateSet({ ciphertext, updated_by: principalRef(p), updated_at: new Date() }),
				)
				.execute();
			await audit(tx, p, { action: 'secret.set', targetKind: 'secret', targetId: name });
		});
		this.onChange?.(p.workspaceId);
	}

	async remove(p: Principal, name: string): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can remove secrets.');
		await this.db.writeAs(p).run(async (tx) => {
			await tx.deleteFrom('secrets').where('name', '=', name).execute();
			await audit(tx, p, { action: 'secret.remove', targetKind: 'secret', targetId: name });
		});
		this.onChange?.(p.workspaceId);
	}

	/** The values a run needs, decrypted (the platform only). Names not set are returned as `missing`. */
	async valuesFor(
		workspaceId: string,
		environment: string,
		names: string[],
	): Promise<{ values: Record<string, string>; missing: string[] }> {
		if (!names.length) return { values: {}, missing: [] };
		const rows = await this.db
			.systemRead('function-secrets')
			.run((tx) =>
				tx
					.selectFrom('secrets')
					.select(['name', 'ciphertext'])
					.where('workspace_id', '=', workspaceId)
					.where('environment', '=', environment)
					.where('name', 'in', names)
					.execute(),
			);
		const values: Record<string, string> = {};
		for (const r of rows)
			values[r.name] = await this.host.secrets.decrypt(r.ciphertext, context(workspaceId, environment, r.name));
		return { values, missing: names.filter((n) => !(n in values)) };
	}
}

// -------------------------------------------------------------------------------------------------
// The egress proxy
// -------------------------------------------------------------------------------------------------

/** Whether a host is one the code declared: exact, or under a `*.example.com` wildcard. */
export function hostAllowed(host: string, allowed: string[]): boolean {
	const h = host.toLowerCase().replace(/\.$/, '');
	return allowed.some((a) => {
		const x = a.toLowerCase();
		return x.startsWith('*.') ? h.endsWith(x.slice(1)) && h !== x.slice(2) : h === x;
	});
}

function ipv4ToInt(ip: string): number | undefined {
	const parts = ip.split('.');
	if (parts.length !== 4) return undefined;
	let out = 0;
	for (const p of parts) {
		if (!/^\d{1,3}$/.test(p)) return undefined;
		const n = Number(p);
		if (n < 0 || n > 255) return undefined;
		out = (out * 256 + n) >>> 0;
	}
	return out;
}

function isPrivateIpv4Int(v: number): boolean {
	const a = (v >>> 24) & 0xff;
	const b = (v >>> 16) & 0xff;
	const c = (v >>> 8) & 0xff;
	return (
		a === 0 || // 0.0.0.0/8
		a === 10 || // 10.0.0.0/8
		(a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
		a === 127 || // 127.0.0.0/8 (loopback)
		(a === 169 && b === 254) || // 169.254.0.0/16 (link-local / cloud metadata)
		(a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
		(a === 192 && b === 0 && c === 0) || // 192.0.0.0/24
		(a === 192 && b === 0 && c === 2) || // 192.0.2.0/24
		(a === 192 && b === 168) || // 192.168.0.0/16
		(a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15
		(a === 198 && b === 51 && c === 100) || // 198.51.100.0/24
		(a === 203 && b === 0 && c === 113) || // 203.0.113.0/24
		a >= 224 // multicast + reserved
	);
}

/** Parse any IPv6 string (compressed, uncompressed, or IPv4-embedded) into a 128-bit BigInt. */
function ipv6ToBigInt(raw: string): bigint | undefined {
	const ip = raw.toLowerCase().split('%')[0] ?? '';
	let work = ip;
	// Replace trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) with two hex hextets.
	const v4Match = /:(\d+\.\d+\.\d+\.\d+)$/.exec(work);
	if (v4Match) {
		const v4 = ipv4ToInt(v4Match[1]);
		if (v4 === undefined) return undefined;
		work = `${work.slice(0, v4Match.index)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
	}
	const halves = work.split('::');
	if (halves.length > 2) return undefined;
	const left = halves[0] ? halves[0].split(':') : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const missing = 8 - (left.length + right.length);
	if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;
	const groups = [...left, ...Array<string>(Math.max(missing, 0)).fill('0'), ...right];
	if (groups.length !== 8) return undefined;
	let out = 0n;
	for (const g of groups) {
		if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
		out = (out << 16n) | BigInt(Number.parseInt(g, 16));
	}
	return out;
}

/** Private, loopback, link-local, NAT64, 6to4, ULA, multicast and metadata addresses: never reachable from code. */
export function privateAddress(ip: string): boolean {
	const kind = isIP(ip);
	if (kind === 4) {
		const v = ipv4ToInt(ip);
		return v === undefined ? true : isPrivateIpv4Int(v);
	}
	if (kind === 6) {
		const n = ipv6ToBigInt(ip);
		if (n === undefined) return true;
		if (n === 0n || n === 1n) return true; // ::/128, ::1/128
		// IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
		if (n >> 32n === 0xffffn || n >> 32n === 0n) return isPrivateIpv4Int(Number(n & 0xffffffffn));
		// NAT64 well-known 64:ff9b::/96 or local-use 64:ff9b:1::/48
		if (n >> 32n === 0x0064ff9b0000000000000000n || n >> 80n === 0x0064ff9b0001n) return true;
		// 6to4 2002::/16 (embeds IPv4 in bits 16..47)
		if (n >> 112n === 0x2002n) return true;
		// Discard 100::/64
		if (n >> 64n === 0x0100000000000000n) return true;
		// IETF protocol assignments 2001::/23 (includes Teredo 2001::/32) & documentation 2001:db8::/32
		if (n >> 105n === 0x200100n >> 9n || n >> 96n === 0x20010db8n) return true;
		// Unique local fc00::/7
		if (n >> 121n === 0x7en) return true;
		// Link-local fe80::/10 and site-local fec0::/10
		if (n >> 118n === 0x3fan || n >> 118n === 0x3fbn) return true;
		// Multicast ff00::/8
		if (n >> 120n === 0xffn) return true;
		return false;
	}
	return true;
}

export interface EgressRequest {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
}

export interface EgressResponse {
	status: number;
	headers: Record<string, string>;
	body: string;
}

const MAX_RESPONSE = 5 * 1024 * 1024;
const HOP_HEADERS = new Set([
	'host',
	'connection',
	'content-length',
	'transfer-encoding',
	'cookie',
	'proxy-authorization',
]);
const SENSITIVE_REDIRECT_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

/** Validate an HTTPS URL resolves only to public IP addresses (returns the pinned IP + family). */
export async function resolvePublicHost(hostname: string): Promise<{ address: string; family: 4 | 6 }> {
	if (isIP(hostname)) throw new ProblemError('forbidden', 'Addresses must be named by hostname, not raw IP.');
	const addrs = await lookup(hostname, { all: true }).catch(() => []);
	if (!addrs.length) throw new ProblemError('unavailable', `'${hostname}' can't be found.`);
	if (addrs.some((a) => privateAddress(a.address)))
		throw new ProblemError('forbidden', `'${hostname}' points inside a private network, which is not allowed.`);
	const first = addrs[0];
	return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

/** Validate a user-supplied HTTPS URL (e.g. SSO issuer/discovery/entryPoint) against SSRF. */
export async function validatePublicHttpsUrl(raw: string, label = 'URL'): Promise<URL> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new ProblemError('validation', `${label} is not a valid web address.`);
	}
	const isLocalDev = process.env.NODE_ENV !== 'production' && process.env.SHARABLE_HOST !== 'cloud';
	const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
	if (isLocalDev && isLoopback && (url.protocol === 'http:' || url.protocol === 'https:')) return url;
	if (url.protocol !== 'https:') throw new ProblemError('validation', `${label} must use https://.`);
	if (url.username || url.password) throw new ProblemError('validation', `${label} cannot include credentials.`);
	if (isIP(url.hostname) && privateAddress(url.hostname))
		throw new ProblemError('validation', `${label} cannot point to a private network address.`);
	if (!isIP(url.hostname)) {
		const addrs = await lookup(url.hostname, { all: true }).catch(() => []);
		if (addrs.some((a) => privateAddress(a.address)))
			throw new ProblemError('validation', `${label} resolves to a private network address.`);
	}
	return url;
}

/** Perform an HTTPS request pinned to one pre-validated IP address (eliminating DNS rebinding TOCTOU) with a hard byte cap. */
async function pinnedHttpsRequest(
	url: URL,
	pinned: { address: string; family: 4 | 6 },
	opts: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number; maxBytes: number },
): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }> {
	return new Promise((resolve, reject) => {
		const req = https.request(
			{
				protocol: url.protocol,
				hostname: url.hostname,
				port: url.port ? Number(url.port) : 443,
				path: `${url.pathname}${url.search}`,
				method: opts.method,
				headers: opts.headers,
				servername: url.hostname,
				lookup: (_host, _options, cb) => {
					cb(null, pinned.address, pinned.family);
				},
			},
			(res) => {
				const cl = Number(res.headers['content-length'] ?? 0);
				if (cl > opts.maxBytes) {
					res.destroy();
					reject(new ProblemError('validation', 'The answer was larger than 5 MB.'));
					return;
				}
				const chunks: Buffer[] = [];
				let total = 0;
				res.on('data', (chunk: Buffer) => {
					total += chunk.byteLength;
					if (total > opts.maxBytes) {
						res.destroy();
						reject(new ProblemError('validation', 'The answer was larger than 5 MB.'));
						return;
					}
					chunks.push(chunk);
				});
				res.on('end', () => {
					const hdrs: Record<string, string> = {};
					for (const [k, v] of Object.entries(res.headers)) {
						if (k.toLowerCase() === 'set-cookie' || v === undefined) continue;
						hdrs[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
					}
					resolve({ status: res.statusCode ?? 502, headers: hdrs, body: Buffer.concat(chunks) });
				});
				res.on('error', reject);
			},
		);
		req.setTimeout(opts.timeoutMs, () => {
			req.destroy(new ProblemError('unavailable', 'The remote service timed out.'));
		});
		req.on('error', reject);
		if (opts.body !== undefined) req.write(opts.body);
		req.end();
	});
}

async function readResponseCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
	const cl = Number(res.headers.get('content-length') ?? 0);
	if (cl > maxBytes) throw new ProblemError('validation', 'The answer was larger than 5 MB.');
	if (!res.body) return new Uint8Array(0);
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			throw new ProblemError('validation', 'The answer was larger than 5 MB.');
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.byteLength;
	}
	return out;
}

/**
 * One request from code, through the proxy: https only, to an allowed host whose addresses are all public; redirects
 * are followed (at most three) only when they stay allowed. The response comes back as text.
 */
export async function egress(host: Host, req: EgressRequest, allowed: string[]): Promise<EgressResponse> {
	let url: URL;
	try {
		url = new URL(req.url);
	} catch {
		throw new ProblemError('validation', `'${req.url}' isn't a web address.`);
	}
	let method = (req.method ?? 'GET').toUpperCase();
	let body = req.body !== undefined && !['GET', 'HEAD'].includes(method) ? req.body : undefined;
	const headers: Record<string, string> = Object.fromEntries(
		Object.entries(req.headers ?? {}).filter(([k]) => !HOP_HEADERS.has(k.toLowerCase())),
	);
	for (let hop = 0; hop < 4; hop++) {
		if (url.protocol !== 'https:') throw new ProblemError('forbidden', 'Code can only call https addresses.');
		if (!hostAllowed(url.hostname, allowed))
			throw new ProblemError(
				'forbidden',
				`This code didn't declare '${url.hostname}'. Add it to its capabilities (network) to call it.`,
			);
		let status: number;
		let resHeaders: Record<string, string>;
		let resBody: Uint8Array;
		if (!host.egress) {
			const pinned = await resolvePublicHost(url.hostname);
			const r = await pinnedHttpsRequest(url, pinned, {
				method,
				headers,
				...(body !== undefined ? { body } : {}),
				timeoutMs: 20_000,
				maxBytes: MAX_RESPONSE,
			});
			status = r.status;
			resHeaders = r.headers;
			resBody = r.body;
		} else {
			const res = await host.egress.fetch(url.toString(), {
				method,
				headers,
				...(body !== undefined ? { body } : {}),
				redirect: 'manual',
				signal: AbortSignal.timeout(20_000),
			});
			status = res.status;
			resHeaders = Object.fromEntries([...res.headers].filter(([k]) => k.toLowerCase() !== 'set-cookie'));
			resBody = status >= 300 && status < 400 ? new Uint8Array(0) : await readResponseCapped(res, MAX_RESPONSE);
		}
		if (status >= 300 && status < 400 && resHeaders.location) {
			const nextUrl = new URL(resHeaders.location, url);
			// Strip credentials when redirecting across origins.
			if (nextUrl.origin !== url.origin) {
				for (const k of Object.keys(headers)) if (SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) delete headers[k];
			}
			// RFC 9110: downgrade POST/PUT/PATCH/DELETE to GET on 301/302/303.
			if ((status === 301 || status === 302 || status === 303) && method !== 'GET' && method !== 'HEAD') {
				method = 'GET';
				body = undefined;
			}
			url = nextUrl;
			continue;
		}
		return {
			status,
			headers: resHeaders,
			body: new TextDecoder().decode(resBody),
		};
	}
	throw new ProblemError('validation', 'Too many redirects.');
}

/**
 * A `fetch` for a custom connector (§9.6): https to its own hosts only, never a private address, and redirects not
 * followed (they would need checking again). With a fake egress (tests, local), its fetch and no address checks.
 */
export function guardedFetch(host: Host, allowed: string[]): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.protocol !== 'https:') throw new ProblemError('forbidden', 'Connectors call https addresses only.');
		if (!hostAllowed(url.hostname, allowed))
			throw new ProblemError('forbidden', `This connector may only call ${allowed.join(', ')}, not ${url.hostname}.`);
		if (!host.egress) {
			const pinned = await resolvePublicHost(url.hostname);
			const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
			const hdrs: Record<string, string> = {};
			const srcHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
			for (const [k, v] of srcHeaders.entries()) if (!HOP_HEADERS.has(k.toLowerCase())) hdrs[k] = v;
			const bodyText =
				typeof init?.body === 'string'
					? init.body
					: init?.body instanceof Uint8Array
						? new TextDecoder().decode(init.body)
						: undefined;
			const r = await pinnedHttpsRequest(url, pinned, {
				method,
				headers: hdrs,
				...(bodyText !== undefined ? { body: bodyText } : {}),
				timeoutMs: 30_000,
				maxBytes: MAX_RESPONSE,
			});
			return new Response(r.body as BodyInit, { status: r.status, headers: r.headers });
		}
		return host.egress.fetch(url.toString(), {
			...init,
			redirect: 'manual',
			signal: AbortSignal.timeout(30_000),
		});
	}) as typeof fetch;
}
