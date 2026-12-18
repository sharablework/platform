/**
 * `@sharablework/extension-sdk/connector` (spec §9.6): a connector in code, for a system a `rest` description can't
 * capture (signed requests, odd paging, several calls per record). It declares its objects and fields, and handlers
 * that read and write them through `ctx.fetch`, which reaches only the hosts the connector declares. It runs in the
 * same sandbox as functions; Sharable does the filtering, sorting and paging people ask for on what `list` returns.
 *
 * ```ts
 * import { defineConnector } from '@sharablework/extension-sdk/connector';
 *
 * export default defineConnector({
 *   objects: [{ name: 'ticket', label: 'Ticket', fields: [
 *     { name: 'id', label: 'Id', type: 'text', key: true },
 *     { name: 'subject', label: 'Subject', type: 'text', title: true },
 *   ] }],
 *   async list(ctx, { object, cursor }) {
 *     const res = await ctx.fetch(`https://api.example.com/${object}s?page=${cursor ?? 1}`, {
 *       headers: { authorization: `Bearer ${ctx.credential.apiKey}` },
 *     });
 *     const body = await res.json();
 *     return { records: body.items.map((t) => ({ id: t.id, values: t })), cursor: body.next ?? undefined };
 *   },
 * });
 * ```
 */
import { runRegisteredTests, type TestResult } from './vitest.ts';

export type ConnectorFieldType =
	| 'text'
	| 'longText'
	| 'email'
	| 'phone'
	| 'url'
	| 'number'
	| 'currency'
	| 'percent'
	| 'date'
	| 'datetime'
	| 'boolean'
	| 'select'
	| 'multiSelect'
	| 'json';

export interface ConnectorField {
	/** The system's name for it: its key in `values`. */
	name: string;
	label: string;
	type: ConnectorFieldType;
	options?: string[];
	readOnly?: boolean;
	required?: boolean;
	/** The record's id. */
	key?: boolean;
	/** The field people know a record by. */
	title?: boolean;
}

export interface ConnectorObject {
	name: string;
	label: string;
	pluralLabel?: string;
	fields: ConnectorField[];
}

export interface ConnectorContext {
	/** What the person gave when connecting: `apiKey` for API-key connectors. */
	credential: { apiKey?: string; [key: string]: unknown };
	/** `fetch` to the connector's declared hosts, https only. */
	fetch: typeof fetch;
}

/** A record: the system's id, and values by field name (dates as ISO strings, numbers as numbers). */
export interface ConnectorRecord {
	id: string;
	values: Record<string, unknown>;
}

export interface ConnectorSpec {
	objects: ConnectorObject[];
	/** One page of an object's records, from `cursor` (none for the first page). No `cursor` back: the last page. */
	list(
		ctx: ConnectorContext,
		req: { object: string; cursor?: string; pageSize: number },
	): Promise<{ records: ConnectorRecord[]; cursor?: string }>;
	/** One record by id (otherwise found by listing). */
	get?(ctx: ConnectorContext, req: { object: string; id: string }): Promise<ConnectorRecord | null>;
	create?(ctx: ConnectorContext, req: { object: string; values: Record<string, unknown> }): Promise<ConnectorRecord>;
	update?(
		ctx: ConnectorContext,
		req: { object: string; id: string; values: Record<string, unknown> },
	): Promise<ConnectorRecord>;
	delete?(ctx: ConnectorContext, req: { object: string; id: string }): Promise<void>;
	/** What changed since `since` (an ISO time), for synced tables; otherwise syncs read everything. */
	changedSince?(
		ctx: ConnectorContext,
		req: { object: string; since: string; cursor?: string; pageSize: number },
	): Promise<{ records: ConnectorRecord[]; deletedIds?: string[]; cursor?: string }>;
	/** Whether the credential works, and whose it is, in words. Throw when it doesn't. */
	check?(ctx: ConnectorContext): Promise<{ account?: string }>;
}

/** Thrown by a handler to say what went wrong in terms Sharable acts on. */
export class ConnectorError extends Error {
	constructor(
		readonly problem:
			| 'credentials_expired'
			| 'scope_required'
			| 'bad_request'
			| 'not_found'
			| 'rate_limited'
			| 'vendor_error',
		message: string,
	) {
		super(message);
		this.name = 'ConnectorError';
	}
}

/** Declare a connector. Its name, label, hosts and how people connect are set beside the code. */
export function defineConnector(spec: ConnectorSpec): ConnectorSpec {
	if (!spec || !Array.isArray(spec.objects) || typeof spec.list !== 'function')
		throw new Error('defineConnector needs objects and a list handler.');
	return spec;
}

/** In tests: a context with a credential and a stand-in for the system's API. */
export function testContext(opts: {
	credential?: ConnectorContext['credential'];
	fetch: typeof fetch;
}): ConnectorContext {
	return { credential: opts.credential ?? {}, fetch: opts.fetch };
}

// -------------------------------------------------------------------------------------------------
// The sandbox side: what the platform invokes
// -------------------------------------------------------------------------------------------------

export interface ConnectorInvocation {
	mode: 'describe' | 'call' | 'test';
	method?: 'list' | 'get' | 'create' | 'update' | 'delete' | 'changedSince' | 'check';
	req?: Record<string, unknown>;
	credential?: ConnectorContext['credential'];
	/** The egress proxy and the call's token. */
	api?: { url: string; token: string };
}

export type ConnectorInvocationResult =
	| { ok: true; output?: unknown; tests?: TestResult[] }
	| { ok: false; error: string; problem?: string; tests?: TestResult[] };

const METHODS = ['list', 'get', 'create', 'update', 'delete', 'changedSince', 'check'] as const;

/** `fetch` through the platform's egress proxy, which allows only the declared hosts. */
function proxied(api: { url: string; token: string }, send: typeof fetch): typeof fetch {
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

/** Answer one invocation. Never throws. The credential never appears in errors. */
export async function serveConnector(
	specOrLoad: ConnectorSpec | (() => ConnectorSpec),
	inv: ConnectorInvocation,
	loadTests?: () => Promise<unknown>,
): Promise<ConnectorInvocationResult> {
	const secret = typeof inv.credential?.apiKey === 'string' ? inv.credential.apiKey : undefined;
	const scrub = (s: string) => (secret && secret.length >= 4 ? s.split(secret).join('[secret]') : s);
	const originalFetch = globalThis.fetch;
	try {
		if (inv.mode === 'describe') {
			// Replace fetch with a refusing stub before loading top-level code for describe.
			globalThis.fetch = (() => {
				throw new Error('Network calls are not allowed while loading a connector.');
			}) as unknown as typeof fetch;
			const spec = typeof specOrLoad === 'function' ? specOrLoad() : specOrLoad;
			return {
				ok: true,
				output: { objects: spec.objects, handlers: METHODS.filter((m) => typeof spec[m] === 'function') },
			};
		}
		if (inv.mode === 'test') {
			if (!loadTests) return { ok: true, tests: [] };
			await loadTests();
			const tests = await runRegisteredTests();
			return tests.every((t) => t.ok) ? { ok: true, tests } : { ok: false, error: 'Some tests fail.', tests };
		}
		if (!inv.api || !inv.method) return { ok: false, error: 'This call has no egress.' };
		const viaProxy = proxied(inv.api, originalFetch.bind(globalThis));
		// Replace globalThis.fetch BEFORE evaluating customer top-level code.
		globalThis.fetch = viaProxy;
		const spec = typeof specOrLoad === 'function' ? specOrLoad() : specOrLoad;
		const handler = spec[inv.method] as ((ctx: ConnectorContext, req?: unknown) => Promise<unknown>) | undefined;
		if (typeof handler !== 'function') return { ok: false, error: `This connector has no ${inv.method} handler.` };
		const output = await handler.call(spec, { credential: inv.credential ?? {}, fetch: viaProxy }, inv.req);
		return { ok: true, output: output ?? null };
	} catch (e) {
		const err = e as { message?: string; problem?: string };
		return {
			ok: false,
			error: scrub(String(err?.message ?? e)).slice(0, 2000),
			...(typeof err?.problem === 'string' ? { problem: err.problem } : {}),
		};
	} finally {
		globalThis.fetch = originalFetch;
	}
}
