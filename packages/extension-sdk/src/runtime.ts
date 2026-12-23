/**
 * The dispatcher shim (spec §9.7 `extension-runtime`): the entry of every function bundle, the same in Lambda and in
 * the local child process. It builds the context from the invocation (data API address and token, environment),
 * runs the function or its tests, and answers with the output and the logs. The data token never reaches the logs.
 */
import { dataClientFrom, type FunctionEnv, type FunctionSpec, type Logger, type RecordClient } from './index.ts';
import { runRegisteredTests, type TestResult } from './vitest.ts';

export interface Invocation {
	mode: 'run' | 'test';
	/** The data API and the per-invocation token (run mode). */
	api?: { url: string; token: string };
	env: Omit<FunctionEnv, 'now'> & { now: string };
	/** Actions: the person's input, and the record(s) it acts on. */
	input?: Record<string, unknown>;
	record?: Record<string, unknown>;
	records?: Record<string, unknown>[];
	/** The secrets the function declares. */
	secrets?: Record<string, string>;
	/** Hooks: what is happening to which record. */
	hook?: Record<string, unknown>;
	/** Web endpoints: the request. */
	request?: Record<string, unknown>;
	/** Pipeline steps: the batch of rows. */
	rows?: Record<string, unknown>[];
	/** `event` automations: what happened. */
	event?: Record<string, unknown>;
}

/** `fetch` through the platform's egress proxy: the declared hosts only (checked there, not here). */
export function proxiedFetch(api: { url: string; token: string }, send: typeof fetch): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const req = input instanceof Request ? input : undefined;
		const url = req ? req.url : String(input);
		const headers = Object.fromEntries(new Headers(init?.headers ?? req?.headers).entries());
		const body =
			init?.body !== undefined && init?.body !== null ? String(init.body) : req ? await req.text() : undefined;
		const res = await send(`${api.url.replace(/\/$/, '')}/api/fn/v1/fetch`, {
			method: 'POST',
			headers: { authorization: `Bearer ${api.token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ url, method: init?.method ?? req?.method ?? 'GET', headers, ...(body ? { body } : {}) }),
		});
		const json = (await res.json()) as {
			status?: number;
			headers?: Record<string, string>;
			body?: string;
			detail?: string;
		};
		if (!res.ok) throw new Error(json.detail ?? `The call to ${url} was refused.`);
		return new Response(json.body ?? '', { status: json.status ?? 200, headers: json.headers ?? {} });
	}) as typeof fetch;
}

export interface LogLine {
	level: 'info' | 'warn' | 'error';
	message: string;
	data?: Record<string, unknown>;
	at: string;
}

export interface InvocationResult {
	ok: boolean;
	output?: unknown;
	error?: string;
	/** A `ValidationError` from a hook: the message is the error, on this field. */
	validation?: { field?: string };
	logs: LogLine[];
	tests?: TestResult[];
}

const MAX_LOGS = 500;

/** The data API over HTTP, with the invocation's token. */
export function httpRecordClient(
	api: { url: string; token: string },
	dataType: string,
	send: typeof fetch = globalThis.fetch,
): RecordClient {
	const base = `${api.url.replace(/\/$/, '')}/api/fn/v1/records/${encodeURIComponent(dataType)}`;
	const call = async (method: string, path: string, body?: unknown) => {
		const res = await send(`${base}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${api.token}`,
				...(body !== undefined ? { 'content-type': 'application/json' } : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		if (res.status === 204) return undefined;
		const text = await res.text();
		const json = text ? JSON.parse(text) : undefined;
		if (!res.ok) {
			const detail = json?.detail ?? json?.title ?? `HTTP ${res.status}`;
			const errors = Array.isArray(json?.errors)
				? ` ${json.errors.map((e: { message: string }) => e.message).join(' ')}`
				: '';
			throw new Error(`${dataType}: ${detail}${errors}`);
		}
		return json;
	};
	return {
		async list(opts = {}) {
			const limit = Math.min(opts.limit ?? 1000, 10_000);
			const out: never[] = [];
			let cursor: string | null = null;
			do {
				const q = new URLSearchParams({ limit: String(Math.min(500, limit - out.length)) });
				if (opts.filter) q.set('filter', JSON.stringify(opts.filter));
				if (opts.sort?.length)
					q.set('sort', opts.sort.map((s) => `${s.direction === 'desc' ? '-' : ''}${s.field}`).join(','));
				if (opts.search) q.set('search', opts.search);
				if (cursor) q.set('cursor', cursor);
				const page = (await call('GET', `?${q}`)) as { items: never[]; nextCursor: string | null };
				out.push(...page.items);
				cursor = page.nextCursor;
			} while (cursor && out.length < limit);
			return out;
		},
		get: (id) => call('GET', `/${encodeURIComponent(id)}`),
		create: (values) => call('POST', '', values),
		update: (id, values) => call('PATCH', `/${encodeURIComponent(id)}`, values),
		delete: async (id) => {
			await call('DELETE', `/${encodeURIComponent(id)}`);
		},
	};
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** Run one invocation. Never throws: failures come back as `{ ok: false, error }`. */
export async function dispatch(
	fnOrLoad: FunctionSpec<never> | (() => FunctionSpec<never>),
	inv: Invocation,
	loadTests?: () => Promise<unknown>,
): Promise<InvocationResult> {
	const logs: LogLine[] = [];
	// The data token and secret values never reach the logs or the output.
	const hidden = [inv.api?.token, ...Object.values(inv.secrets ?? {})].filter(
		(x): x is string => Boolean(x) && (x as string).length >= 4,
	);
	const scrub = (s: string) => hidden.reduce((acc, h) => acc.split(h).join('[secret]'), s);
	const push = (level: LogLine['level'], message: unknown, data?: Record<string, unknown>) => {
		if (logs.length >= MAX_LOGS) return;
		let d = data;
		if (d) {
			try {
				d = JSON.parse(scrub(JSON.stringify(d)));
			} catch {
				d = { value: '[unserialisable]' };
			}
		}
		logs.push({
			level,
			message: scrub(String(message)).slice(0, 2000),
			...(d ? { data: d } : {}),
			at: new Date().toISOString(),
		});
	};
	const log: Logger = {
		info: (m, d) => push('info', m, d),
		warn: (m, d) => push('warn', m, d),
		error: (m, d) => push('error', m, d),
	};
	// console.* lands in the same logs, scrubbed.
	const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
	const originalFetch = globalThis.fetch;
	const line = (...a: unknown[]) => a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
	console.log = console.info = (...a: unknown[]) => push('info', line(...a));
	console.warn = (...a: unknown[]) => push('warn', line(...a));
	console.error = (...a: unknown[]) => push('error', line(...a));
	try {
		if (inv.mode === 'test') {
			if (!loadTests) return { ok: true, logs, tests: [] };
			await loadTests();
			const tests = await runRegisteredTests();
			return { ok: tests.every((t) => t.ok), logs, tests };
		}
		if (!inv.api) return { ok: false, error: 'This run has no data access.', logs };
		const api = inv.api;
		const env: FunctionEnv = { ...inv.env, now: new Date(inv.env.now) };
		// The platform's own calls keep the real fetch; replace globalThis.fetch BEFORE loading customer code so
		// top-level statements cannot capture the unproxied fetch.
		const send = globalThis.fetch.bind(globalThis);
		const viaProxy = proxiedFetch(api, send);
		globalThis.fetch = viaProxy;
		const fn = typeof fnOrLoad === 'function' ? fnOrLoad() : fnOrLoad;
		const ai = {
			async generate(req: {
				prompt?: string;
				messages?: unknown[];
				system?: string;
				attachments?: (string | { id: string })[];
				jsonSchema?: Record<string, unknown>;
				maxTokens?: number;
			}) {
				const res = await send(`${api.url.replace(/\/$/, '')}/api/fn/v1/ai`, {
					method: 'POST',
					headers: { authorization: `Bearer ${api.token}`, 'content-type': 'application/json' },
					body: JSON.stringify(req),
				});
				const j = (await res.json()) as { text?: string; object?: Record<string, unknown>; detail?: string };
				if (!res.ok) throw new Error(j.detail ?? 'The AI call was refused.');
				return { text: j.text ?? '', ...(j.object ? { object: j.object } : {}) };
			},
		};
		const files = {
			async read(idOrFile: string | { id: string }) {
				const id = typeof idOrFile === 'string' ? idOrFile : idOrFile?.id;
				if (!id || typeof id !== 'string') throw new Error('Give a file id (fil_…) or file value to read.');
				const res = await send(`${api.url.replace(/\/$/, '')}/api/fn/v1/files/${encodeURIComponent(id)}`, {
					method: 'GET',
					headers: { authorization: `Bearer ${api.token}` },
				});
				const j = (await res.json()) as {
					id?: string;
					name?: string;
					size?: number;
					mime?: string;
					base64?: string;
					detail?: string;
				};
				if (!res.ok) throw new Error(j.detail ?? 'Could not read that file.');
				const base64 = j.base64 ?? '';
				const bytes =
					typeof Buffer !== 'undefined'
						? new Uint8Array(Buffer.from(base64, 'base64'))
						: Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
				return {
					id: j.id ?? id,
					name: j.name ?? 'file',
					size: j.size ?? bytes.byteLength,
					mime: j.mime ?? 'application/octet-stream',
					bytes,
					base64,
				};
			},
		};
		const output = await fn.run({
			ai,
			files,
			data: dataClientFrom((t) => httpRecordClient(api, t, send)),
			secrets: { ...(inv.secrets ?? {}) },
			fetch: viaProxy,
			log,
			env,
			input: inv.input ?? {},
			...(inv.record ? { record: inv.record } : {}),
			...(inv.records ? { records: inv.records } : {}),
			...(inv.hook ? { hook: inv.hook } : {}),
			...(inv.request ? { request: inv.request } : {}),
			...(inv.rows ? { rows: inv.rows } : {}),
			...(inv.event ? { event: inv.event } : {}),
		} as never);
		// Outputs are data: anything that isn't JSON is dropped.
		const json = output === undefined ? undefined : JSON.parse(scrub(JSON.stringify(output)));
		return { ok: true, output: json, logs };
	} catch (e) {
		const validation =
			e instanceof Error && e.name === 'ValidationError'
				? { validation: { ...((e as { field?: string }).field ? { field: (e as { field?: string }).field } : {}) } }
				: {};
		return { ok: false, error: scrub(errorText(e)).slice(0, 4000), logs, ...validation };
	} finally {
		Object.assign(console, original);
		globalThis.fetch = originalFetch;
	}
}
