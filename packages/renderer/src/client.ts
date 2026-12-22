/** A small fetch client for the Sharable API. Errors arrive as problem+json and are thrown as `ApiError`. */
import type { PathError, Problem } from '@sharablework/metadata';

export class ApiError extends Error {
	constructor(
		readonly problem: Problem,
		/** The record trail a builder's refused change made (§7.11.3), for "See why". */
		readonly trail?: string,
	) {
		super(problem.detail ?? problem.title);
		this.name = 'ApiError';
	}
	get status(): number {
		return this.problem.status;
	}
	get errors(): PathError[] {
		return this.problem.errors ?? [];
	}
}

export interface RequestOptions {
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

export interface ApiResponse<T> {
	body: T;
	headers: Headers;
}

/** Emitted whenever a data-plane response carries a record trail id (`sharable-trail`). */
export interface TrailEvent {
	id: string;
	ok: boolean;
	method: string;
	path: string;
	message?: string;
}

export class ApiClient {
	private readonly trailListeners = new Set<(e: TrailEvent) => void>();
	constructor(private readonly base = '') {}

	/** Subscribe to record trail ids returned by the data plane (for live Inspect sparks). */
	onTrail(fn: (e: TrailEvent) => void): () => void {
		this.trailListeners.add(fn);
		return () => {
			this.trailListeners.delete(fn);
		};
	}

	private emitTrail(e: TrailEvent) {
		for (const fn of this.trailListeners) fn(e);
	}

	async send<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
		const res = await fetch(`${this.base}${path}`, {
			method,
			credentials: 'include',
			// Send only the origin in Referer so long user-entered query strings (such as `?prompt=…`) never leak into
			// API request headers or trigger edge WAF rules while preserving same-origin CSRF checks.
			referrerPolicy: 'origin',
			headers: {
				accept: 'application/json',
				'sharable-channel': 'ui',
				...(body !== undefined ? { 'content-type': 'application/json' } : {}),
				...opts.headers,
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
			signal: opts.signal,
		});
		const text = await res.text();
		let parsed: unknown = null;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = null;
			}
		}
		const trail = res.headers.get('sharable-trail') ?? undefined;
		if (!res.ok) {
			const problem: Problem =
				parsed && typeof parsed === 'object' && 'title' in parsed
					? (parsed as Problem)
					: { type: 'about:blank', title: res.statusText || 'Request failed', status: res.status };
			if (trail) this.emitTrail({ id: trail, ok: false, method, path, message: problem.detail ?? problem.title });
			throw new ApiError(problem, trail);
		}
		if (trail) this.emitTrail({ id: trail, ok: true, method, path });
		return { body: parsed as T, headers: res.headers };
	}

	async get<T>(path: string, opts?: RequestOptions): Promise<T> {
		return (await this.send<T>('GET', path, undefined, opts)).body;
	}
	async post<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
		return (await this.send<T>('POST', path, body ?? {}, opts)).body;
	}
	async put<T>(path: string, body: unknown, opts?: RequestOptions): Promise<T> {
		return (await this.send<T>('PUT', path, body, opts)).body;
	}
	async patch<T>(path: string, body: unknown, opts?: RequestOptions): Promise<T> {
		return (await this.send<T>('PATCH', path, body, opts)).body;
	}
	async delete(path: string, opts?: RequestOptions): Promise<void> {
		await this.send('DELETE', path, undefined, opts);
	}
}

export const api = new ApiClient();
