/**
 * Typed Sharable Data API client for external frontends (Lovable, v0, Bolt, Cursor, Claude Code) and Node services.
 */
import { createAuthClient } from './auth.ts';
import { subscribeEvents } from './events.ts';
import {
	type ActionRunOptions,
	type ActionRunResult,
	type AnyRecord,
	type ApprovalRecord,
	type EventSubscription,
	type FetchLike,
	type ListRecordsOptions,
	type ListRecordsResult,
	type QueryResult,
	type RecordComment,
	type RecordFileRef,
	type SharableAuthClient,
	type SharableClientOptions,
	SharableError,
	type SharableProblem,
	type SharableRealtimeEvent,
	type SharableSchemaMap,
	type SubscribeEventsOptions,
} from './types.ts';

type RecordNameOf<S extends SharableSchemaMap> = keyof S['records'] extends never
	? string
	: Extract<keyof NonNullable<S['records']>, string>;

type RecordOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['records']>
	? NonNullable<S['records']>[K]['record']
	: AnyRecord;

type CreateOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['records']>
	? NonNullable<S['records']>[K]['create']
	: Record<string, unknown>;

type UpdateOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['records']>
	? NonNullable<S['records']>[K]['update']
	: Record<string, unknown>;

type QueryNameOf<S extends SharableSchemaMap> = keyof S['queries'] extends never
	? string
	: Extract<keyof NonNullable<S['queries']>, string>;

type QueryParamsOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['queries']>
	? NonNullable<S['queries']>[K]['params']
	: Record<string, unknown>;

type QueryRowOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['queries']>
	? NonNullable<S['queries']>[K]['row']
	: Record<string, unknown>;

type ActionNameOf<S extends SharableSchemaMap> = keyof S['actions'] extends never
	? string
	: Extract<keyof NonNullable<S['actions']>, string>;

type ActionInputOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['actions']>
	? NonNullable<S['actions']>[K]['input']
	: Record<string, unknown>;

type ActionOutputOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['actions']>
	? NonNullable<S['actions']>[K]['output']
	: unknown;

type FunctionNameOf<S extends SharableSchemaMap> = keyof S['functions'] extends never
	? string
	: Extract<keyof NonNullable<S['functions']>, string>;

type FunctionBodyOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['functions']>
	? NonNullable<S['functions']>[K]['body']
	: unknown;

type FunctionResponseOf<S extends SharableSchemaMap, K extends string> = K extends keyof NonNullable<S['functions']>
	? NonNullable<S['functions']>[K]['response']
	: unknown;

function isAuthClient(v: unknown): v is SharableAuthClient {
	return Boolean(v && typeof v === 'object' && typeof (v as SharableAuthClient).getAccessToken === 'function');
}

function formatIfMatch(v: string | number | undefined): string | undefined {
	if (v === undefined) return undefined;
	if (typeof v === 'number') return `"${v}"`;
	const trimmed = v.trim();
	if (!trimmed) return undefined;
	return trimmed.startsWith('"') ? trimmed : `"${trimmed}"`;
}

export class SharableClient<S extends SharableSchemaMap = SharableSchemaMap> {
	readonly baseUrl: string;
	readonly webUrl: string;
	readonly workspace: string;
	readonly app: string;
	readonly apiPrefix: string;
	readonly auth?: SharableAuthClient;
	private readonly contract?: number;
	private readonly tokenOpt?: SharableClientOptions['token'];
	private readonly apiKey?: string;
	private readonly fetchImpl: FetchLike;

	constructor(options: SharableClientOptions) {
		this.baseUrl = options.baseUrl.replace(/\/$/, '');
		this.webUrl = (options.webUrl ?? 'https://app.sharable.work').replace(/\/$/, '');
		this.workspace = options.workspace;
		this.app = options.app;
		const segment = options.preview ? 'preview/v1' : 'v1';
		this.apiPrefix = `${this.baseUrl}/api/w/${encodeURIComponent(this.workspace)}/apps/${encodeURIComponent(this.app)}/${segment}`;
		this.contract = options.contract;
		this.tokenOpt = options.token;
		this.apiKey = options.apiKey;
		this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

		if (options.auth) {
			if (isAuthClient(options.auth)) {
				this.auth = options.auth;
			} else {
				const defaultResource = `${this.baseUrl}/api/w/${encodeURIComponent(this.workspace)}/apps/${encodeURIComponent(this.app)}/v1`;
				this.auth = createAuthClient({
					...options.auth,
					baseUrl: options.auth.baseUrl ?? this.baseUrl,
					resource: options.auth.resource ?? defaultResource,
					fetch: options.auth.fetch ?? this.fetchImpl,
				});
			}
		}
	}

	private async resolveBearerToken(): Promise<string | undefined> {
		if (this.apiKey) return this.apiKey;
		if (typeof this.tokenOpt === 'function') {
			const t = await this.tokenOpt();
			return t ?? undefined;
		}
		if (typeof this.tokenOpt === 'string' && this.tokenOpt) return this.tokenOpt;
		if (this.auth) {
			const t = await this.auth.getAccessToken();
			return t ?? undefined;
		}
		return undefined;
	}

	private async baseHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
		const token = await this.resolveBearerToken();
		return {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...(this.contract !== undefined ? { 'sharable-contract': String(this.contract) } : {}),
			...extra,
		};
	}

	private async requestRaw(
		method: string,
		path: string,
		opts: { body?: unknown; rawBody?: BodyInit; headers?: Record<string, string> } = {},
	): Promise<Response> {
		const hasJsonBody = opts.body !== undefined;
		const headers = await this.baseHeaders({
			...(hasJsonBody ? { 'content-type': 'application/json' } : {}),
			...opts.headers,
		});
		const res = await this.fetchImpl(`${this.apiPrefix}${path}`, {
			method,
			headers,
			body: hasJsonBody ? JSON.stringify(opts.body) : opts.rawBody,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			let problem: SharableProblem = {
				type: 'about:blank',
				title: res.statusText || `HTTP ${res.status}`,
				status: res.status,
			};
			if (text) {
				try {
					const parsed = JSON.parse(text) as Partial<SharableProblem> & { error?: string };
					problem = {
						type: parsed.type ?? 'about:blank',
						title: parsed.title ?? parsed.error ?? problem.title,
						status: parsed.status ?? res.status,
						...(parsed.detail ? { detail: parsed.detail } : {}),
						...(Array.isArray(parsed.errors) ? { errors: parsed.errors } : {}),
					};
				} catch {
					problem.detail = text;
				}
			}
			throw new SharableError(problem);
		}
		return res;
	}

	private async requestJson<T>(
		method: string,
		path: string,
		opts: { body?: unknown; rawBody?: BodyInit; headers?: Record<string, string> } = {},
	): Promise<T> {
		const res = await this.requestRaw(method, path, opts);
		if (res.status === 204) return undefined as T;
		const text = await res.text();
		return (text ? JSON.parse(text) : undefined) as T;
	}

	/**
	 * Canonical Sharable record URL (`/w/:ws/a/:app/r/:type/:id`).
	 * Pasting this URL into Slack triggers native Sharable Work Object unfurls.
	 */
	recordUrl(type: RecordNameOf<S> | (string & {}), id: string): string {
		return `${this.webUrl}/w/${encodeURIComponent(this.workspace)}/a/${encodeURIComponent(this.app)}/r/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
	}

	/** Typed CRUD, comments, history, and approval requests for one record type. */
	records<K extends RecordNameOf<S>>(type: K) {
		const encodedType = encodeURIComponent(type);
		return {
			list: (opts: ListRecordsOptions = {}): Promise<ListRecordsResult<RecordOf<S, K>>> => {
				const qs = new URLSearchParams();
				if (opts.filter) qs.set('filter', JSON.stringify(opts.filter));
				if (opts.sort) qs.set('sort', Array.isArray(opts.sort) ? opts.sort.join(',') : opts.sort);
				if (opts.q) qs.set('q', opts.q);
				if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
				if (opts.cursor) qs.set('cursor', opts.cursor);
				if (opts.params) qs.set('params', JSON.stringify(opts.params));
				if (opts.archived) qs.set('archived', 'true');
				if (opts.count) qs.set('count', 'true');
				if (opts.totals) qs.set('totals', Array.isArray(opts.totals) ? opts.totals.join(',') : opts.totals);
				const suffix = qs.toString() ? `?${qs.toString()}` : '';
				return this.requestJson<ListRecordsResult<RecordOf<S, K>>>('GET', `/${encodedType}${suffix}`);
			},
			get: (id: string, opts: { archived?: boolean } = {}): Promise<RecordOf<S, K>> => {
				const suffix = opts.archived ? '?archived=true' : '';
				return this.requestJson<RecordOf<S, K>>('GET', `/${encodedType}/${encodeURIComponent(id)}${suffix}`);
			},
			getWithEtag: async (
				id: string,
				opts: { archived?: boolean } = {},
			): Promise<{ data: RecordOf<S, K>; etag: string | null }> => {
				const suffix = opts.archived ? '?archived=true' : '';
				const res = await this.requestRaw('GET', `/${encodedType}/${encodeURIComponent(id)}${suffix}`);
				const data = (await res.json()) as RecordOf<S, K>;
				return { data, etag: res.headers.get('etag') };
			},
			create: (values: CreateOf<S, K>): Promise<RecordOf<S, K>> => {
				return this.requestJson<RecordOf<S, K>>('POST', `/${encodedType}`, { body: values });
			},
			update: (
				id: string,
				values: UpdateOf<S, K>,
				opts: { ifMatch?: string | number } = {},
			): Promise<RecordOf<S, K>> => {
				const ifMatch = formatIfMatch(opts.ifMatch);
				return this.requestJson<RecordOf<S, K>>('PATCH', `/${encodedType}/${encodeURIComponent(id)}`, {
					body: values,
					...(ifMatch ? { headers: { 'if-match': ifMatch } } : {}),
				});
			},
			delete: async (id: string): Promise<void> => {
				await this.requestRaw('DELETE', `/${encodedType}/${encodeURIComponent(id)}`);
			},
			restore: (id: string): Promise<RecordOf<S, K>> => {
				return this.requestJson<RecordOf<S, K>>('POST', `/${encodedType}/${encodeURIComponent(id)}/restore`);
			},
			history: (id: string): Promise<{ items: Record<string, unknown>[] }> => {
				return this.requestJson<{ items: Record<string, unknown>[] }>(
					'GET',
					`/${encodedType}/${encodeURIComponent(id)}/history`,
				);
			},
			comments: (id: string) => {
				const base = `/${encodedType}/${encodeURIComponent(id)}/_comments`;
				return {
					list: (): Promise<{ items: RecordComment[] }> => this.requestJson('GET', base),
					create: (body: string, mentions?: string[]): Promise<RecordComment> =>
						this.requestJson('POST', base, { body: { body, ...(mentions ? { mentions } : {}) } }),
					delete: async (commentId: string): Promise<void> => {
						await this.requestRaw('DELETE', `${base}/${encodeURIComponent(commentId)}`);
					},
				};
			},
			requestApproval: (id: string, input: { to: string; note?: string }): Promise<ApprovalRecord> => {
				return this.requestJson<ApprovalRecord>('POST', `/${encodedType}/${encodeURIComponent(id)}/_approvals`, {
					body: input,
				});
			},
		};
	}

	/** Run named aggregate queries (`/_queries/:query`). */
	queries<K extends QueryNameOf<S>>(name: K) {
		const encoded = encodeURIComponent(name);
		return {
			run: (
				opts: { params?: QueryParamsOf<S, K>; pageFilter?: { field: string; op: string; value?: unknown }[] } = {},
			): Promise<QueryResult<QueryRowOf<S, K>>> => {
				const qs = new URLSearchParams();
				if (opts.params) qs.set('params', JSON.stringify(opts.params));
				if (opts.pageFilter) qs.set('pageFilter', JSON.stringify(opts.pageFilter));
				const suffix = qs.toString() ? `?${qs.toString()}` : '';
				return this.requestJson<QueryResult<QueryRowOf<S, K>>>('GET', `/_queries/${encoded}${suffix}`);
			},
		};
	}

	/** Run named governed actions (`/_actions/:name`). */
	actions<K extends ActionNameOf<S>>(name: K) {
		const encoded = encodeURIComponent(name);
		return {
			run: (opts: ActionRunOptions<ActionInputOf<S, K>> = {}): Promise<ActionRunResult<ActionOutputOf<S, K>>> => {
				return this.requestJson<ActionRunResult<ActionOutputOf<S, K>>>('POST', `/_actions/${encoded}`, {
					body: opts,
				});
			},
		};
	}

	/** Governed lifecycle approvals (`/_approvals`). */
	readonly approvals = {
		list: (
			opts: { status?: string; recordType?: string; recordId?: string } = {},
		): Promise<{ items: ApprovalRecord[] }> => {
			const qs = new URLSearchParams();
			if (opts.status) qs.set('status', opts.status);
			if (opts.recordType) qs.set('recordType', opts.recordType);
			if (opts.recordId) qs.set('recordId', opts.recordId);
			const suffix = qs.toString() ? `?${qs.toString()}` : '';
			return this.requestJson<{ items: ApprovalRecord[] }>('GET', `/_approvals${suffix}`);
		},
		request: (recordType: string, recordId: string, input: { to: string; note?: string }): Promise<ApprovalRecord> => {
			return this.requestJson<ApprovalRecord>(
				'POST',
				`/${encodeURIComponent(recordType)}/${encodeURIComponent(recordId)}/_approvals`,
				{ body: input },
			);
		},
		approve: (id: string, note?: string): Promise<ApprovalRecord> => {
			return this.requestJson<ApprovalRecord>('POST', `/_approvals/${encodeURIComponent(id)}/approve`, {
				body: note ? { note } : {},
			});
		},
		reject: (id: string, note?: string): Promise<ApprovalRecord> => {
			return this.requestJson<ApprovalRecord>('POST', `/_approvals/${encodeURIComponent(id)}/reject`, {
				body: note ? { note } : {},
			});
		},
		cancel: (id: string): Promise<ApprovalRecord> => {
			return this.requestJson<ApprovalRecord>('POST', `/_approvals/${encodeURIComponent(id)}/cancel`);
		},
	};

	/** Governed file attachments (`/_files`). */
	readonly files = {
		upload: async (
			file: File | Blob | Uint8Array,
			opts: { name?: string; mime?: string } = {},
		): Promise<RecordFileRef> => {
			if (
				typeof FormData !== 'undefined' &&
				(file instanceof Blob || (typeof File !== 'undefined' && file instanceof File))
			) {
				const form = new FormData();
				const fileName = opts.name ?? (typeof File !== 'undefined' && file instanceof File ? file.name : 'file');
				form.append('file', file, fileName);
				return this.requestJson<RecordFileRef>('POST', '/_files', { rawBody: form });
			}
			const qs = new URLSearchParams();
			if (opts.name) qs.set('name', opts.name);
			const suffix = qs.toString() ? `?${qs.toString()}` : '';
			const bytes = file instanceof Uint8Array ? file : new Uint8Array(await (file as Blob).arrayBuffer());
			return this.requestJson<RecordFileRef>('POST', `/_files${suffix}`, {
				rawBody: bytes as unknown as BodyInit,
				headers: { 'content-type': opts.mime ?? 'application/octet-stream' },
			});
		},
		url: (id: string, opts: { download?: boolean } = {}): string => {
			const suffix = opts.download ? '?download=1' : '';
			return `${this.apiPrefix}/_files/${encodeURIComponent(id)}${suffix}`;
		},
		download: (id: string, opts: { download?: boolean } = {}): Promise<Response> => {
			const suffix = opts.download ? '?download=1' : '';
			return this.requestRaw('GET', `/_files/${encodeURIComponent(id)}${suffix}`);
		},
	};

	/** Call governed HTTP endpoint functions (`/fn/:name`). */
	fn<K extends FunctionNameOf<S>>(name: K) {
		const encoded = encodeURIComponent(name);
		return {
			call: async <T = FunctionResponseOf<S, K>>(
				body?: FunctionBodyOf<S, K>,
				opts: { method?: 'GET' | 'POST'; query?: Record<string, string>; headers?: Record<string, string> } = {},
			): Promise<T> => {
				const method = opts.method ?? (body !== undefined ? 'POST' : 'GET');
				const qs = opts.query ? new URLSearchParams(opts.query).toString() : '';
				const suffix = qs ? `?${qs}` : '';
				const res = await this.requestRaw(method, `/fn/${encoded}${suffix}`, {
					...(method === 'POST' && body !== undefined ? { body } : {}),
					...(opts.headers ? { headers: opts.headers } : {}),
				});
				const ct = (res.headers.get('content-type') ?? '').toLowerCase();
				if (ct.includes('application/json')) return (await res.json()) as T;
				return (await res.text()) as unknown as T;
			},
		};
	}

	/** Live app invalidation SSE stream (`/_events`) using `fetch` streaming so Bearer JWTs work in browsers. */
	readonly events = {
		subscribe: (onEvent: (event: SharableRealtimeEvent) => void, opts?: SubscribeEventsOptions): EventSubscription => {
			return subscribeEvents(`${this.apiPrefix}/_events`, () => this.baseHeaders(), this.fetchImpl, onEvent, opts);
		},
	};
}

export function createClient<S extends SharableSchemaMap = SharableSchemaMap>(
	options: SharableClientOptions,
): SharableClient<S> {
	return new SharableClient<S>(options);
}
