/**
 * Pure HTTP client for Sharable's public APIs.
 *
 * Every read, write, query, action, proposal, access-request, and MCP call from the Slack extension
 * flows through this client — guaranteeing that Sharable's auth, RLS, roles, row filters, hidden
 * fields, governance, audit logs, and validations are enforced identically to the web UI.
 */
import type { Filter, SortSpec } from '@sharablework/metadata';
import type {
	FetchLike,
	SharableAccessRequestContext,
	SharableAppRuntime,
	SharableAppSummary,
	SharableListPage,
	SharableMeResponse,
	SharableProposal,
	SharableQueryResult,
	SharableRecord,
	SharableSiteResolution,
} from './types.ts';

export class SharableApiError extends Error {
	readonly status: number;
	readonly title?: string;
	readonly detail?: string;
	readonly errors?: { path: string; message: string }[];

	constructor(
		status: number,
		body: { title?: string; detail?: string; errors?: { path: string; message: string }[] } | undefined,
	) {
		super(body?.detail ?? body?.title ?? `Sharable API error (${status})`);
		this.name = 'SharableApiError';
		this.status = status;
		this.title = body?.title;
		this.detail = body?.detail;
		this.errors = body?.errors;
	}
}

export interface ListRecordsRequest {
	filter?: Filter;
	sort?: SortSpec[];
	search?: string;
	limit?: number;
	cursor?: string;
	count?: boolean;
	totals?: { field: string; fn: 'sum' | 'avg' | 'min' | 'max' }[];
}

export class SharableApiClient {
	private readonly baseUrl: string;
	private readonly fetchImpl: FetchLike;

	constructor(baseUrl: string, fetchImpl: FetchLike = (u, i) => fetch(u, i)) {
		this.baseUrl = baseUrl.replace(/\/$/, '');
		this.fetchImpl = fetchImpl;
	}

	private async request<T>(
		method: string,
		path: string,
		opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
	): Promise<T> {
		const url = `${this.baseUrl}${path}`;
		const headers: Record<string, string> = {
			accept: 'application/json',
			'sharable-host': 'sharable-slack',
			...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
			...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
			...(opts.headers ?? {}),
		};
		const res = await this.fetchImpl(url, {
			method,
			headers,
			body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
		});
		const text = await res.text();
		let parsed: unknown;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = { detail: text };
			}
		}
		if (!res.ok) {
			throw new SharableApiError(
				res.status,
				parsed && typeof parsed === 'object' ? (parsed as Record<string, never>) : undefined,
			);
		}
		return parsed as T;
	}

	/** Verify a Sharable bearer token and list the user's workspaces. */
	me(token: string): Promise<SharableMeResponse> {
		return this.request('GET', '/api/me', { token });
	}

	/** Resolve the current browser session from a forwarded Better Auth cookie header. */
	async getSession(cookie: string): Promise<{ token: string; user: SharableMeResponse['user'] } | undefined> {
		if (!cookie) return undefined;
		const url = `${this.baseUrl}/api/auth/get-session`;
		const res = await this.fetchImpl(url, {
			method: 'GET',
			headers: {
				accept: 'application/json',
				cookie,
				origin: new URL(this.baseUrl).origin,
			},
		});
		if (!res.ok) return undefined;
		const text = await res.text();
		if (!text) return undefined;
		let data: { session?: { token?: unknown }; user?: SharableMeResponse['user'] } | null = null;
		try {
			data = JSON.parse(text) as { session?: { token?: unknown }; user?: SharableMeResponse['user'] };
		} catch {
			return undefined;
		}
		if (!data?.user) return undefined;
		const token =
			res.headers.get('set-auth-token') ?? (typeof data.session?.token === 'string' ? data.session.token : undefined);
		if (!token) return undefined;
		return { token, user: data.user };
	}

	/** Sign in with email & password (used by the built-in Slack account-link page when standalone). */
	async signInWithEmail(email: string, password: string): Promise<{ token: string; user: SharableMeResponse['user'] }> {
		const url = `${this.baseUrl}/api/auth/sign-in/email`;
		const res = await this.fetchImpl(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: new URL(this.baseUrl).origin,
			},
			body: JSON.stringify({ email, password }),
		});
		const text = await res.text();
		const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		if (!res.ok) {
			throw new SharableApiError(res.status, {
				title: 'Sign in failed',
				detail: String(data.message ?? data.detail ?? 'Invalid email or password.'),
			});
		}
		const token =
			res.headers.get('set-auth-token') ??
			(typeof data.token === 'string' ? data.token : undefined) ??
			(typeof (data.session as { token?: unknown } | undefined)?.token === 'string'
				? String((data.session as { token?: unknown }).token)
				: undefined);
		if (!token) throw new SharableApiError(500, { detail: 'Sharable did not return a session token.' });
		const me = await this.me(token);
		return { token, user: me.user };
	}

	/** Resolve a custom domain to `{ workspace, app }`. */
	async resolveSite(host: string): Promise<SharableSiteResolution | undefined> {
		try {
			return await this.request<SharableSiteResolution>('GET', `/api/sites/resolve?host=${encodeURIComponent(host)}`);
		} catch (e) {
			if (e instanceof SharableApiError && e.status === 404) return undefined;
			throw e;
		}
	}

	/** List apps visible to the user in a workspace. */
	async listApps(workspace: string, token: string): Promise<SharableAppSummary[]> {
		const r = await this.request<{ items: SharableAppSummary[] }>(
			'GET',
			`/api/w/${encodeURIComponent(workspace)}/apps`,
			{ token },
		);
		return r.items;
	}

	private appBase(workspace: string, app: string, preview = false): string {
		const prefix = preview ? 'preview/v1' : 'v1';
		return `/api/w/${encodeURIComponent(workspace)}/apps/${encodeURIComponent(app)}/${prefix}`;
	}

	/** Fetch server-resolved AppRuntime (respects permissions, roles, hidden fields, governance). */
	getRuntime(workspace: string, app: string, token?: string, preview = false): Promise<SharableAppRuntime> {
		return this.request('GET', `${this.appBase(workspace, app, preview)}/_runtime`, { token });
	}

	/** Fetch a single record. */
	getRecord(
		workspace: string,
		app: string,
		recordType: string,
		id: string,
		token?: string,
		preview = false,
	): Promise<SharableRecord> {
		return this.request(
			'GET',
			`${this.appBase(workspace, app, preview)}/${encodeURIComponent(recordType)}/${encodeURIComponent(id)}`,
			{ token },
		);
	}

	/** List records with filter, sort, search, pagination, count, and totals. */
	listRecords(
		workspace: string,
		app: string,
		recordType: string,
		params: ListRecordsRequest = {},
		token?: string,
		preview = false,
	): Promise<SharableListPage> {
		const q = new URLSearchParams();
		if (params.filter) q.set('filter', JSON.stringify(params.filter));
		if (params.sort?.length)
			q.set('sort', params.sort.map((s) => (s.direction === 'desc' ? `-${s.field}` : s.field)).join(','));
		if (params.search) q.set('q', params.search);
		if (params.limit) q.set('limit', String(params.limit));
		if (params.cursor) q.set('cursor', params.cursor);
		if (params.count) q.set('count', 'true');
		if (params.totals?.length) q.set('totals', params.totals.map((t) => `${t.fn}:${t.field}`).join(','));
		const qs = q.toString();
		return this.request(
			'GET',
			`${this.appBase(workspace, app, preview)}/${encodeURIComponent(recordType)}${qs ? `?${qs}` : ''}`,
			{ token },
		);
	}

	/** Create a record via the app's Data API. */
	createRecord(
		workspace: string,
		app: string,
		recordType: string,
		values: Record<string, unknown>,
		token: string,
		preview = false,
	): Promise<SharableRecord> {
		return this.request('POST', `${this.appBase(workspace, app, preview)}/${encodeURIComponent(recordType)}`, {
			token,
			body: values,
		});
	}

	/** Update a record via the app's Data API. */
	updateRecord(
		workspace: string,
		app: string,
		recordType: string,
		id: string,
		values: Record<string, unknown>,
		token: string,
		opts: { preview?: boolean; expectedVersion?: number } = {},
	): Promise<SharableRecord> {
		return this.request(
			'PATCH',
			`${this.appBase(workspace, app, opts.preview)}/${encodeURIComponent(recordType)}/${encodeURIComponent(id)}`,
			{
				token,
				body: values,
				headers: opts.expectedVersion !== undefined ? { 'if-match': `"${opts.expectedVersion}"` } : undefined,
			},
		);
	}

	/** Run a dashboard query (`GET /_queries/:query`) with optional params & pageFilter. */
	runQuery(
		workspace: string,
		app: string,
		queryName: string,
		opts: {
			params?: Record<string, unknown>;
			pageFilter?: { field: string; op: string; value?: unknown }[];
			token?: string;
			preview?: boolean;
		} = {},
	): Promise<SharableQueryResult> {
		const q = new URLSearchParams();
		if (opts.params && Object.keys(opts.params).length) q.set('params', JSON.stringify(opts.params));
		if (opts.pageFilter?.length) q.set('pageFilter', JSON.stringify(opts.pageFilter));
		const qs = q.toString();
		return this.request(
			'GET',
			`${this.appBase(workspace, app, opts.preview)}/_queries/${encodeURIComponent(queryName)}${qs ? `?${qs}` : ''}`,
			{ token: opts.token },
		);
	}

	/** Execute an app action (`POST /_actions/:name`) as the acting user. */
	runAction(
		workspace: string,
		app: string,
		actionName: string,
		payload: { recordIds?: string[]; input?: Record<string, unknown> },
		token: string,
		preview = false,
	): Promise<{ status: string; output?: unknown; error?: string; run: string }> {
		return this.request('POST', `${this.appBase(workspace, app, preview)}/_actions/${encodeURIComponent(actionName)}`, {
			token,
			body: payload,
		});
	}

	/** Proposal inspection & confirmation (`/confirm/:id`). */
	getProposal(workspace: string, app: string, id: string, token: string): Promise<SharableProposal> {
		return this.request('GET', `${this.appBase(workspace, app)}/_proposals/${encodeURIComponent(id)}`, { token });
	}

	confirmProposal(workspace: string, app: string, id: string, token: string): Promise<unknown> {
		return this.request('POST', `${this.appBase(workspace, app)}/_proposals/${encodeURIComponent(id)}/confirm`, {
			token,
			body: {},
		});
	}

	dismissProposal(workspace: string, app: string, id: string, token: string): Promise<unknown> {
		return this.request('POST', `${this.appBase(workspace, app)}/_proposals/${encodeURIComponent(id)}/dismiss`, {
			token,
			body: {},
		});
	}

	/** Request access to an app/screen (`§11.6.6`). */
	getAccessRequestContext(workspace: string, app: string, token: string): Promise<SharableAccessRequestContext> {
		return this.request('GET', `/api/access-requests/${encodeURIComponent(workspace)}/${encodeURIComponent(app)}`, {
			token,
		});
	}

	requestAccess(
		workspace: string,
		app: string,
		input: { path?: string; note?: string; from?: string },
		token: string,
	): Promise<{ ok: boolean }> {
		return this.request('POST', `/api/access-requests/${encodeURIComponent(workspace)}/${encodeURIComponent(app)}`, {
			token,
			body: input,
		});
	}

	/** Forward a JSON-RPC MCP call to an app's MCP endpoint (`/mcp/w/:ws/apps/:app`). */
	async callAppMcp(
		workspace: string,
		app: string,
		rpcBody: unknown,
		token: string,
		sessionId?: string,
	): Promise<{ status: number; body: unknown; sessionId?: string }> {
		const url = `${this.baseUrl}/mcp/w/${encodeURIComponent(workspace)}/apps/${encodeURIComponent(app)}`;
		const res = await this.fetchImpl(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				authorization: `Bearer ${token}`,
				...(sessionId ? { 'mcp-session-id': sessionId } : {}),
			},
			body: JSON.stringify(rpcBody),
		});
		const text = await res.text();
		let parsed: unknown = null;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				// Handle SSE-framed JSON-RPC response if returned
				const dataLine = text
					.split('\n')
					.find((l) => l.startsWith('data:'))
					?.slice(5)
					.trim();
				parsed = dataLine ? JSON.parse(dataLine) : { raw: text };
			}
		}
		return {
			status: res.status,
			body: parsed,
			sessionId: res.headers.get('mcp-session-id') ?? undefined,
		};
	}
}
