/**
 * `@sharablework/extension-sdk` (spec §9.3): what a function's code imports.
 *
 * ```ts
 * import { defineFunction } from '@sharablework/extension-sdk';
 * import type { AppData } from '@generated/app';
 *
 * export default defineFunction<AppData>({
 *   async run({ data, log }) {
 *     const open = await data.opportunity.list({ filter: { field: 'is_closed', op: 'eq', value: false } });
 *     log.info('checked', { count: open.length });
 *     return { checked: open.length };
 *   },
 * });
 * ```
 *
 * The data client reaches only the data the function declares in its capabilities. `fetch` reaches only the hosts it
 * declares (`capabilities.network`), through the platform; `secrets` holds only the ones it declares. There is no
 * `process.env`.
 */
export { z } from 'zod';

/** A filter, as in the data API: `{ field, op, value }`, or `{ and: [...] }` / `{ or: [...] }` / `{ not: ... }`. */
export type Filter =
	| { field: string; op: FilterOp; value?: unknown }
	| { and: Filter[] }
	| { or: Filter[] }
	| { not: Filter };

export type FilterOp =
	| 'eq'
	| 'neq'
	| 'gt'
	| 'gte'
	| 'lt'
	| 'lte'
	| 'in'
	| 'notIn'
	| 'contains'
	| 'startsWith'
	| 'isEmpty'
	| 'isNotEmpty';

/** Fields every record has. */
export interface SystemFields {
	id: string;
	version: number;
	created_at: string;
	updated_at: string;
}

/** A link to another record, as read: its id and title. Write a link as the id. */
export interface Link {
	id: string;
	display: string | null;
}

export interface ListOptions {
	filter?: Filter;
	sort?: { field: string; direction?: 'asc' | 'desc' }[];
	search?: string;
	/** At most this many records (default 1000, at most 10,000). */
	limit?: number;
}

/** Values for a create or update: links may be given as ids. */
export type WriteValues<R> = { [K in keyof R]?: R[K] extends Link | null ? string | null : R[K] };

/** One data type, through the data API. */
export interface RecordClient<R = Record<string, unknown>> {
	list(opts?: ListOptions): Promise<(R & SystemFields)[]>;
	get(id: string): Promise<R & SystemFields>;
	create(values: WriteValues<R>): Promise<R & SystemFields>;
	update(id: string, values: WriteValues<R>): Promise<R & SystemFields>;
	delete(id: string): Promise<void>;
}

/** The data a function may use, by data type in camelCase (`support_case` → `supportCase`). */
export type DataClient<D = Record<string, Record<string, unknown>>> = { [K in keyof D]: RecordClient<D[K]> };

export interface Logger {
	info(message: string, data?: Record<string, unknown>): void;
	warn(message: string, data?: Record<string, unknown>): void;
	error(message: string, data?: Record<string, unknown>): void;
}

export interface FunctionEnv {
	/** The environment, e.g. `production`. */
	environment: string;
	app: string;
	/** How this run started. */
	trigger: 'schedule' | 'manual' | 'test' | 'action' | 'hook' | 'http' | 'pipelineStep' | 'event';
	/** The time the run started. */
	now: Date;
	/** The workspace's time zone. */
	timeZone: string;
}

export interface FunctionContext<D = Record<string, Record<string, unknown>>> {
	data: DataClient<D>;
	log: Logger;
	env: FunctionEnv;
	/** Actions: what the person filled in (the action's `inputs`). */
	input: Record<string, unknown>;
	/** Actions on a record: the record, as the person who used it sees it. */
	record?: Record<string, unknown> & SystemFields;
	/** Bulk actions: the records chosen. */
	records?: (Record<string, unknown> & SystemFields)[];
	/** The secrets it declares (`capabilities.secrets`), by name. */
	secrets: Record<string, string>;
	/** `fetch`, to the hosts it declares (`capabilities.network`) only, over https, through the platform. */
	fetch: typeof fetch;
	/** Hooks: what is happening to which record. */
	hook?: HookContext;
	/** Web endpoints (`http`): the request. Return a value (sent as JSON) or `respond(...)`. */
	request?: HttpRequest;
	/** Pipeline steps: a batch of rows (values by column). Return the rows to keep. */
	rows?: Record<string, unknown>[];
	/** `event` automations: what happened. Runs at least once per event: use `id` to do things only once. */
	event?: AppEvent;
	/**
	 * AI (`capabilities.ai`): a model, through the platform. What the code reads follows the workspace's rules for AI,
	 * so data kept from AI never reaches a prompt.
	 */
	ai: { generate(req: AiRequest): Promise<AiResponse> };
	/** Governed files uploaded to this app's `file` fields, strictly scoped to this workspace and app. */
	files: { read(id: string | { id: string }): Promise<AppFile> };
}

export interface AppFile {
	id: string;
	name: string;
	size: number;
	mime: string;
	bytes: Uint8Array;
	base64: string;
}

export interface AiRequest {
	/** A single question; or `messages` for a conversation. */
	prompt?: string;
	messages?: { role: 'user' | 'assistant'; content: string }[];
	system?: string;
	/** Up to 4 file ids (`fil_…`) or `file` field values from this app for vision/PDF extraction. */
	attachments?: (string | { id: string })[];
	/** Optional JSON Schema for structured extraction; populates `response.object`. */
	jsonSchema?: Record<string, unknown>;
	/** At most 4096. */
	maxTokens?: number;
}

export interface AiResponse {
	text: string;
	/** Parsed JSON object when `jsonSchema` was provided. */
	object?: Record<string, unknown>;
}

export interface HttpRequest {
	method: 'GET' | 'POST';
	/** Query parameters. */
	query: Record<string, string>;
	/** Request headers (lower case; no cookies or credentials). */
	headers: Record<string, string>;
	/** The body as text (POST). */
	body: string;
	/** The body as JSON, or undefined when it isn't JSON. */
	json?: unknown;
	/** Who is calling: their name or email when signed in, else null. */
	caller: string | null;
}

/** An endpoint's answer with its own status or headers (only `content-type` and `cache-control` are kept). */
export function respond(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
	return { __sharableResponse: true as const, body, status: init.status ?? 200, headers: init.headers ?? {} };
}

export interface AppEvent {
	id: string;
	type: 'record.created' | 'record.updated' | 'record.deleted' | 'run.completed' | 'version.published';
	/** ISO time it happened. */
	timestamp: string;
	/**
	 * Records: `{ app, recordType, id, origin, changed? }` (read the record with `data` when you need it); runs:
	 * `{ app, id, function, trigger, status, startedAt, finishedAt }`; versions: `{ app, version, note }`.
	 */
	data: Record<string, unknown>;
}

export type HookEvent =
	| 'beforeCreate'
	| 'beforeUpdate'
	| 'beforeDelete'
	| 'afterCreate'
	| 'afterUpdate'
	| 'afterDelete';

export interface HookContext {
	event: HookEvent;
	/** The data type the hook is bound on. */
	recordType: string;
	/**
	 * `before*`: the values about to be saved (by field name); return the ones to change, as an object, or throw a
	 * `ValidationError` to refuse the write.
	 */
	values?: Record<string, unknown>;
	/** `beforeUpdate`, `beforeDelete`: the record as it is now. */
	previous?: Record<string, unknown> | null;
	/** `after*`: the change that was saved. Runs at least once for it: use `id` to do things only once. */
	change?: {
		id: string;
		recordId: string;
		before: Record<string, unknown> | null;
		after: Record<string, unknown> | null;
		/** Who made it: `studio`, `assistant`, `sync`, … (null for people in the app). */
		origin: string | null;
	};
}

/** Refuse a write from a `before*` hook, in words the person sees (on `field`, when given). */
export class ValidationError extends Error {
	constructor(
		message: string,
		readonly field?: string,
	) {
		super(message);
		this.name = 'ValidationError';
	}
}

export interface FunctionSpec<D = Record<string, Record<string, unknown>>, O = unknown> {
	run(ctx: FunctionContext<D>): O | Promise<O>;
}

/** Declare a function. Its trigger and capabilities are set beside the code, not in it. */
export function defineFunction<D = Record<string, Record<string, unknown>>, O = unknown>(
	spec: FunctionSpec<D, O>,
): FunctionSpec<D, O> {
	if (!spec || typeof spec.run !== 'function') throw new Error('defineFunction needs a run function.');
	return spec;
}

/** `supportCase` → `support_case`: the data type behind a data client key. */
export function dataTypeName(key: string): string {
	return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/** `support_case` → `supportCase`. */
export function dataClientKey(name: string): string {
	return name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** Build a data client whose keys are resolved lazily, by name. */
export function dataClientFrom<D>(make: (dataType: string) => RecordClient): DataClient<D> {
	const cache = new Map<string, RecordClient>();
	return new Proxy({} as DataClient<D>, {
		get(_t, key) {
			if (typeof key !== 'string' || key === 'then') return undefined;
			const name = dataTypeName(key);
			let c = cache.get(name);
			if (!c) {
				c = make(name);
				cache.set(name, c);
			}
			return c;
		},
	});
}
