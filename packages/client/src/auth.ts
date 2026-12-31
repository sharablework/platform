/**
 * Browser & Node 24+ OAuth 2.1 Authorization Code + PKCE (S256) auth client for Sharable external frontends.
 * Uses standard Web Crypto (`globalThis.crypto.subtle`) and `fetch` — zero dependencies.
 */
import {
	type FetchLike,
	type MeResponse,
	type SharableAuthClient,
	type SharableAuthOptions,
	SharableError,
	type TokenSet,
	type TokenStorage,
} from './types.ts';

const DEFAULT_SCOPE = 'openid profile email offline_access sharable';
const REFRESH_SKEW_MS = 30_000;

function createMemoryStorage(): TokenStorage {
	const map = new Map<string, string>();
	return {
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => {
			map.set(k, v);
		},
		removeItem: (k) => {
			map.delete(k);
		},
	};
}

function defaultStorage(kind: 'local' | 'session'): TokenStorage {
	try {
		const g = globalThis as unknown as { localStorage?: TokenStorage; sessionStorage?: TokenStorage };
		const candidate = kind === 'session' ? g.sessionStorage : g.localStorage;
		if (candidate && typeof candidate.getItem === 'function') return candidate;
	} catch {
		// Private browsing or non-browser runtime
	}
	return createMemoryStorage();
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	const b64 =
		typeof btoa === 'function'
			? btoa(binary)
			: (globalThis as unknown as { Buffer: { from(b: Uint8Array): { toString(e: string): string } } }).Buffer.from(
					bytes,
				).toString('base64');
	return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(byteLength = 32): string {
	const bytes = new Uint8Array(byteLength);
	globalThis.crypto.getRandomValues(bytes);
	return toBase64Url(bytes);
}

async function sha256Base64Url(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
	return toBase64Url(new Uint8Array(digest));
}

interface PkceState {
	verifier: string;
	state: string;
	redirectUri: string;
}

export function createAuthClient(options: SharableAuthOptions): SharableAuthClient {
	const baseUrl = options.baseUrl.replace(/\/$/, '');
	const resource = options.resource ?? `${baseUrl}/api/w`;
	const defaultScope = options.scope ?? DEFAULT_SCOPE;
	const prefix = options.storagePrefix ?? `sharable.oauth.${options.clientId}`;
	const tokenKey = `${prefix}.tokens`;
	const pkceKey = `${prefix}.pkce`;
	const storage = options.storage ?? defaultStorage('local');
	const pkceStorage = options.pkceStorage ?? options.storage ?? defaultStorage('session');
	const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

	let refreshInFlight: Promise<TokenSet> | null = null;

	const readTokens = (): TokenSet | null => {
		try {
			const raw = storage.getItem(tokenKey);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as TokenSet;
			return parsed?.accessToken ? parsed : null;
		} catch {
			return null;
		}
	};

	const saveTokens = (tokens: TokenSet): void => {
		storage.setItem(tokenKey, JSON.stringify(tokens));
	};

	const parseTokenResponse = async (res: Response): Promise<TokenSet> => {
		const text = await res.text();
		let json: Record<string, unknown> = {};
		try {
			json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		} catch {
			// non-json error
		}
		if (!res.ok) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: String(json.error ?? `OAuth error (HTTP ${res.status})`),
				status: res.status,
				detail: typeof json.error_description === 'string' ? json.error_description : undefined,
			});
		}
		const accessToken = String(json.access_token ?? '');
		if (!accessToken) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'Missing access_token in OAuth token response',
				status: 500,
			});
		}
		const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : undefined;
		const tokens: TokenSet = {
			accessToken,
			...(typeof json.refresh_token === 'string' ? { refreshToken: json.refresh_token } : {}),
			...(typeof json.id_token === 'string' ? { idToken: json.id_token } : {}),
			...(typeof json.token_type === 'string' ? { tokenType: json.token_type } : {}),
			...(typeof json.scope === 'string' ? { scope: json.scope } : {}),
			...(expiresIn !== undefined ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
		};
		saveTokens(tokens);
		return tokens;
	};

	const buildLoginUrl: SharableAuthClient['buildLoginUrl'] = async (opts = {}) => {
		const verifier = randomBase64Url(32);
		const challenge = await sha256Base64Url(verifier);
		const state = opts.state ?? randomBase64Url(16);
		const redirectUri = opts.redirectUri ?? options.redirectUri;
		const pkce: PkceState = { verifier, state, redirectUri };
		pkceStorage.setItem(pkceKey, JSON.stringify(pkce));

		const url = new URL(`${baseUrl}/api/auth/oauth2/authorize`);
		url.searchParams.set('response_type', 'code');
		url.searchParams.set('client_id', options.clientId);
		url.searchParams.set('redirect_uri', redirectUri);
		url.searchParams.set('scope', opts.scope ?? defaultScope);
		url.searchParams.set('state', state);
		url.searchParams.set('code_challenge', challenge);
		url.searchParams.set('code_challenge_method', 'S256');
		url.searchParams.set('resource', resource);
		return url.toString();
	};

	const login: SharableAuthClient['login'] = async (opts = {}) => {
		const url = await buildLoginUrl(opts);
		if (
			opts.redirect !== false &&
			typeof globalThis.location !== 'undefined' &&
			typeof globalThis.location.assign === 'function'
		) {
			globalThis.location.assign(url);
		}
		return url;
	};

	const handleCallback: SharableAuthClient['handleCallback'] = async (callbackUrl) => {
		const rawUrl = callbackUrl ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.href : '');
		if (!rawUrl) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'Missing callback URL',
				status: 400,
			});
		}
		const u = new URL(rawUrl);
		const oauthError = u.searchParams.get('error');
		if (oauthError) {
			pkceStorage.removeItem(pkceKey);
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: oauthError,
				status: 400,
				detail: u.searchParams.get('error_description') ?? undefined,
			});
		}
		const code = u.searchParams.get('code');
		const state = u.searchParams.get('state');
		if (!code) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'Missing authorization code',
				status: 400,
			});
		}

		const rawPkce = pkceStorage.getItem(pkceKey);
		pkceStorage.removeItem(pkceKey);
		if (!rawPkce) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'Missing PKCE verifier state (start login again)',
				status: 400,
			});
		}
		const pkce = JSON.parse(rawPkce) as PkceState;
		if (pkce.state !== state) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'OAuth state mismatch',
				status: 400,
			});
		}

		const body = new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: pkce.redirectUri,
			client_id: options.clientId,
			code_verifier: pkce.verifier,
			resource,
		});
		const res = await fetchImpl(`${baseUrl}/api/auth/oauth2/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: body.toString(),
		});
		return parseTokenResponse(res);
	};

	const refresh: SharableAuthClient['refresh'] = async () => {
		if (refreshInFlight) return refreshInFlight;
		const current = readTokens();
		if (!current?.refreshToken) {
			throw new SharableError({
				type: 'https://sharable.work/problems/oauth',
				title: 'No refresh token available',
				status: 401,
			});
		}
		const run = (async () => {
			try {
				const body = new URLSearchParams({
					grant_type: 'refresh_token',
					refresh_token: current.refreshToken!,
					client_id: options.clientId,
					resource,
				});
				const res = await fetchImpl(`${baseUrl}/api/auth/oauth2/token`, {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded' },
					body: body.toString(),
				});
				return await parseTokenResponse(res);
			} catch (err) {
				if (err instanceof SharableError && (err.status === 400 || err.status === 401)) {
					storage.removeItem(tokenKey);
				}
				throw err;
			} finally {
				refreshInFlight = null;
			}
		})();
		refreshInFlight = run;
		return run;
	};

	const getAccessToken: SharableAuthClient['getAccessToken'] = async () => {
		const current = readTokens();
		if (!current) return null;
		const expired = current.expiresAt !== undefined && Date.now() >= current.expiresAt - REFRESH_SKEW_MS;
		if (!expired) return current.accessToken;
		if (!current.refreshToken) return null;
		const refreshed = await refresh();
		return refreshed.accessToken;
	};

	const isAuthenticated: SharableAuthClient['isAuthenticated'] = () => {
		const current = readTokens();
		if (!current) return false;
		if (current.refreshToken) return true;
		return current.expiresAt === undefined || Date.now() < current.expiresAt - REFRESH_SKEW_MS;
	};

	const me: SharableAuthClient['me'] = async () => {
		const token = await getAccessToken();
		if (!token) {
			throw new SharableError({
				type: 'https://sharable.work/problems/unauthorized',
				title: 'Not signed in',
				status: 401,
			});
		}
		const res = await fetchImpl(`${baseUrl}/api/me`, {
			method: 'GET',
			headers: { authorization: `Bearer ${token}` },
		});
		const text = await res.text();
		const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		if (!res.ok) {
			throw new SharableError({
				type: String(data.type ?? 'about:blank'),
				title: String(data.title ?? `HTTP ${res.status}`),
				status: res.status,
				detail: typeof data.detail === 'string' ? data.detail : undefined,
			});
		}
		return data as unknown as MeResponse;
	};

	const logout: SharableAuthClient['logout'] = () => {
		storage.removeItem(tokenKey);
		pkceStorage.removeItem(pkceKey);
	};

	return {
		buildLoginUrl,
		login,
		handleCallback,
		refresh,
		getAccessToken,
		getTokens: readTokens,
		isAuthenticated,
		me,
		logout,
	};
}
