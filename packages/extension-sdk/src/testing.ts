/**
 * The test host (spec §9.8 step 7): run a function against data in memory, with the same context it gets in
 * production.
 *
 * ```ts
 * import { describe, expect, it } from 'vitest';
 * import { createTestHost } from '@sharablework/extension-sdk/testing';
 * import fn from './flag-at-risk';
 *
 * it('flags late deals', async () => {
 *   const host = createTestHost({ data: { opportunity: [{ id: 'o1', name: 'Pilot', close_date: '2026-01-01' }] } });
 *   const out = await host.run(fn);
 *   expect(host.records('at_risk_deal')).toHaveLength(1);
 * });
 * ```
 */
import {
	type AiRequest,
	type AiResponse,
	type AppEvent,
	type AppFile,
	dataClientFrom,
	type Filter,
	type FunctionEnv,
	type FunctionSpec,
	type HookContext,
	type HttpRequest,
	type ListOptions,
	type RecordClient,
	type SystemFields,
} from './index.ts';
import type { LogLine } from './runtime.ts';

type Row = Record<string, unknown> & SystemFields;

export interface TestHost {
	/** Run the function: returns what it returned, throws what it threw. Actions get the person's `input` and the `record` (or `records`) they chose. */
	run<O>(
		fn: FunctionSpec<never, O>,
		ctx?: {
			input?: Record<string, unknown>;
			record?: Record<string, unknown>;
			records?: Record<string, unknown>[];
			/** Hooks: the event and its values, previous record or change. */
			hook?: HookContext;
			/** Web endpoints: the request (method, query, body…). */
			request?: Partial<HttpRequest>;
			/** Pipeline steps: the rows. */
			rows?: Record<string, unknown>[];
			/** `event` automations: what happened. */
			event?: AppEvent;
		},
	): Promise<O>;
	/** The records of a data type now, by its name (`at_risk_deal`) or client key (`atRiskDeal`). */
	records(dataType: string): Row[];
	logs: LogLine[];
}

function value(v: unknown): unknown {
	return v && typeof v === 'object' && 'id' in (v as object) ? (v as { id: unknown }).id : v;
}

function empty(v: unknown): boolean {
	return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
}

/** The data API's filter operators, in memory. */
export function matches(row: Record<string, unknown>, f: Filter | undefined): boolean {
	if (!f) return true;
	if ('and' in f) return f.and.every((x) => matches(row, x));
	if ('or' in f) return f.or.some((x) => matches(row, x));
	if ('not' in f) return !matches(row, f.not);
	const v = value(row[f.field]);
	const w = f.value;
	const cmp = (a: unknown, b: unknown) =>
		typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
	switch (f.op) {
		case 'eq':
			return v === w || (empty(v) && w === null);
		case 'neq':
			return v !== w;
		case 'gt':
			return !empty(v) && cmp(v, w) > 0;
		case 'gte':
			return !empty(v) && cmp(v, w) >= 0;
		case 'lt':
			return !empty(v) && cmp(v, w) < 0;
		case 'lte':
			return !empty(v) && cmp(v, w) <= 0;
		case 'in':
			return Array.isArray(w) && w.includes(v);
		case 'notIn':
			return Array.isArray(w) && !w.includes(v);
		case 'contains':
			return Array.isArray(v)
				? v.includes(w)
				: String(v ?? '')
						.toLowerCase()
						.includes(String(w).toLowerCase());
		case 'startsWith':
			return String(v ?? '')
				.toLowerCase()
				.startsWith(String(w).toLowerCase());
		case 'isEmpty':
			return empty(v);
		case 'isNotEmpty':
			return !empty(v);
	}
}

export function createTestHost(
	opts: {
		data?: Record<string, Record<string, unknown>[]>;
		now?: Date | string;
		timeZone?: string;
		/** The secrets the function gets. */
		secrets?: Record<string, string>;
		/** What other services answer: tests have no network. */
		fetch?: typeof fetch;
		/** What the model answers: tests call no model. */
		ai?: (req: AiRequest) => string | AiResponse | Promise<string | AiResponse>;
		/** App files available to `files.read(id)` in tests. */
		files?: Record<string, { name?: string; mime?: string; bytes: Uint8Array | string }>;
	} = {},
): TestHost {
	const now = new Date(opts.now ?? Date.now());
	const store = new Map<string, Row[]>();
	let seq = 0;
	const stamp = () => new Date(now.getTime() + seq).toISOString();
	const norm = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
	const table = (name: string) => {
		const key = norm(name);
		if (!store.has(key)) store.set(key, []);
		return store.get(key) as Row[];
	};
	for (const [name, rows] of Object.entries(opts.data ?? {}))
		table(name).push(
			...rows.map(
				(r) => ({ version: 1, created_at: stamp(), updated_at: stamp(), ...r, id: String(r.id ?? `r${++seq}`) }) as Row,
			),
		);
	const client = (name: string): RecordClient => {
		const rows = () => table(name);
		const find = (id: string) => {
			const r = rows().find((x) => x.id === id);
			if (!r) throw new Error(`${name}: there is no record '${id}'.`);
			return r;
		};
		return {
			async list(o: ListOptions = {}) {
				let out = rows().filter((r) => matches(r, o.filter));
				for (const s of [...(o.sort ?? [])].reverse()) {
					const dir = s.direction === 'desc' ? -1 : 1;
					out = [...out].sort((a, b) => {
						const x = value(a[s.field]);
						const y = value(b[s.field]);
						if (empty(x)) return 1;
						if (empty(y)) return -1;
						return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
					});
				}
				return structuredClone(out.slice(0, o.limit ?? 1000)) as never;
			},
			get: async (id) => structuredClone(find(id)) as never,
			async create(values) {
				const r = { ...values, id: `r${++seq}`, version: 1, created_at: stamp(), updated_at: stamp() } as Row;
				rows().push(r);
				return structuredClone(r) as never;
			},
			async update(id, values) {
				const r = find(id);
				Object.assign(r, values, { version: r.version + 1, updated_at: stamp() });
				return structuredClone(r) as never;
			},
			async delete(id) {
				const list = rows();
				list.splice(list.indexOf(find(id)), 1);
			},
		};
	};
	const logs: LogLine[] = [];
	const push = (level: LogLine['level']) => (message: string, data?: Record<string, unknown>) =>
		logs.push({ level, message, ...(data ? { data } : {}), at: new Date().toISOString() });
	const env: FunctionEnv = { environment: 'test', app: 'test', trigger: 'test', now, timeZone: opts.timeZone ?? 'UTC' };
	return {
		logs,
		records: (name) => structuredClone(table(name)),
		run: async (fn, ctx = {}) =>
			(await fn.run({
				data: dataClientFrom(client) as never,
				log: { info: push('info'), warn: push('warn'), error: push('error') },
				env: ctx.event
					? { ...env, trigger: 'event' }
					: ctx.hook
						? { ...env, trigger: 'hook' }
						: ctx.record || ctx.records || ctx.input
							? { ...env, trigger: 'action' }
							: env,
				input: ctx.input ?? {},
				secrets: { ...(opts.secrets ?? {}) },
				ai: {
					generate: async (req: AiRequest): Promise<AiResponse> => {
						if (!opts.ai) throw new Error('Tests call no model: give createTestHost an ai that answers.');
						const ans = await opts.ai(req);
						return typeof ans === 'string' ? { text: ans } : ans;
					},
				},
				files: {
					read: async (idOrFile: string | { id: string }): Promise<AppFile> => {
						const id = typeof idOrFile === 'string' ? idOrFile : idOrFile?.id;
						const entry = id ? opts.files?.[id] : undefined;
						if (!id || !entry) throw new Error(`Tests have no file '${String(id)}': pass files to createTestHost.`);
						const bytes = typeof entry.bytes === 'string' ? new TextEncoder().encode(entry.bytes) : entry.bytes;
						const base64 =
							typeof Buffer !== 'undefined'
								? Buffer.from(bytes).toString('base64')
								: btoa(String.fromCharCode(...bytes));
						return {
							id,
							name: entry.name ?? `${id}.bin`,
							size: bytes.byteLength,
							mime: entry.mime ?? 'application/octet-stream',
							bytes,
							base64,
						};
					},
				},
				fetch:
					opts.fetch ??
					((async (input: RequestInfo | URL) => {
						throw new Error(`Tests have no network: give createTestHost a fetch that answers ${String(input)}.`);
					}) as typeof fetch),
				...(ctx.record ? { record: ctx.record as never } : {}),
				...(ctx.records ? { records: ctx.records as never } : {}),
				...(ctx.hook ? { hook: ctx.hook } : {}),
				...(ctx.event ? { event: ctx.event } : {}),
				...(ctx.request
					? {
							request: {
								method: 'GET',
								query: {},
								headers: {},
								body: '',
								caller: null,
								...ctx.request,
							} as HttpRequest,
						}
					: {}),
				...(ctx.rows ? { rows: ctx.rows } : {}),
			})) as never,
	};
}
