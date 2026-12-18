/**
 * Record trails (§12.9): the data plane's own account of one call. A trail is collected in memory while the call runs
 * (through async context, so every layer of the data plane can add to it without passing it around) and handed to a
 * sink when the call ends, whatever the outcome. A call made inside another (a hook writing a record) adds its steps
 * to the outer trail.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
/** The machine's layers (§7.11.1), bottom to top. */
import {
	type Channel,
	isProblemError,
	LAYERS,
	newId,
	type Principal,
	principalRef,
	type TrailLayer,
} from '@sharablework/metadata';

export { LAYERS, type TrailLayer };

export type StepKind =
	| 'surface'
	| 'view'
	| 'access'
	| 'input'
	| 'default'
	| 'hook'
	| 'formula'
	| 'required'
	| 'rule'
	| 'scope'
	| 'unique'
	| 'reference'
	| 'data_rule'
	| 'connector'
	| 'table'
	| 'storage'
	| 'after'
	| 'read'
	| 'action';

export type StepOutcome = 'ok' | 'stopped' | 'info';
export type TrailOutcome = 'ok' | 'refused' | 'conflict' | 'error';

export interface TrailStep {
	seq: number;
	at: Date;
	ms?: number;
	/** The block it happened in, as the machine names it: `recordType:booking`, `function:confirm`, `surface:web`. */
	block: string;
	layer: TrailLayer;
	kind: StepKind;
	outcome: StepOutcome;
	/** What happened, in words. */
	title: string;
	/** Field names, rule references, results and the values a step used. Record data (§12.9). */
	detail?: Record<string, unknown>;
}

export interface TrailInit {
	workspaceId: string;
	environment: string;
	app?: string;
	surface: string;
	channel: Channel;
	principal: string;
	principalKind: string;
	recordType?: string;
	recordId?: string;
	operation: 'create' | 'update' | 'delete' | 'restore' | 'list' | 'get' | 'action';
	/** Chosen by the caller when it tells the client which trail a change made (the `sharable-trail` header). */
	id?: string;
}

export class Trail {
	readonly id: string;
	readonly startedAt = new Date();
	readonly steps: TrailStep[] = [];
	outcome: TrailOutcome = 'ok';
	stoppedAt?: string;
	recordId?: string;
	recordTitle?: string;
	recordCount?: number;
	summary = '';
	durationMs = 0;
	private readonly t0 = performance.now();

	constructor(readonly init: TrailInit) {
		this.id = init.id ?? newId('trl');
		this.recordId = init.recordId;
	}

	step(s: Omit<TrailStep, 'seq' | 'at'> & { at?: Date }): TrailStep {
		const full: TrailStep = { ...s, seq: this.steps.length, at: s.at ?? new Date() };
		this.steps.push(full);
		if (s.outcome === 'stopped' && !this.stoppedAt) this.stoppedAt = s.block;
		return full;
	}

	/** Run `fn` as one step, timed; a throw marks the step stopped and goes on up. */
	async timed<T>(s: Omit<TrailStep, 'seq' | 'at' | 'outcome' | 'ms'>, fn: () => Promise<T>): Promise<T> {
		const t = performance.now();
		const at = new Date();
		try {
			const r = await fn();
			this.step({ ...s, at, ms: performance.now() - t, outcome: 'ok' });
			return r;
		} catch (e) {
			this.step({
				...s,
				at,
				ms: performance.now() - t,
				outcome: 'stopped',
				detail: { ...(s.detail ?? {}), message: messageOf(e) },
			});
			throw e;
		}
	}

	end(): void {
		this.durationMs = performance.now() - this.t0;
	}

	/** The call failed: say how, and make sure some step shows where it stopped. */
	fail(e: unknown): void {
		const status = isProblemError(e) ? e.status : 500;
		this.outcome =
			status === 409 ? 'conflict' : status === 422 || status === 403 || status === 400 ? 'refused' : 'error';
		if (!this.stoppedAt) {
			const last = this.steps.at(-1);
			this.step({
				block: last?.block ?? this.init.surface,
				layer: last?.layer ?? 'surfaces',
				kind: last?.kind ?? 'access',
				outcome: 'stopped',
				title: this.outcome === 'error' ? 'Something went wrong' : 'Stopped',
				detail: { message: messageOf(e) },
			});
		}
		if (!this.summary) this.summary = messageOf(e);
	}
}

export function messageOf(e: unknown): string {
	if (isProblemError(e)) {
		const fields = e.problem.errors?.map((x) => x.message).join(' ');
		return fields || e.message;
	}
	return e instanceof Error ? e.message : String(e);
}

const als = new AsyncLocalStorage<Trail>();

/** The trail of the call in progress, if any. */
export function currentTrail(): Trail | undefined {
	return als.getStore();
}

/** Where finished trails go (the store writes them after the response, in batches). */
export interface TrailSink {
	add(trail: Trail): void;
}

/**
 * Run a data plane call with a trail. Inside another call's trail, it only runs: its steps join that trail.
 */
export async function traced<T>(
	sink: TrailSink | undefined,
	init: () => TrailInit,
	fn: (trail: Trail) => Promise<T>,
	after?: (trail: Trail, result: T) => void,
): Promise<T> {
	const outer = als.getStore();
	if (outer || !sink) return fn(outer as Trail);
	const trail = new Trail(init());
	try {
		const result = await als.run(trail, () => fn(trail));
		after?.(trail, result);
		return result;
	} catch (e) {
		trail.fail(e);
		throw e;
	} finally {
		trail.end();
		try {
			sink.add(trail);
		} catch {
			/* a trail is never worth failing a call */
		}
	}
}

/** The machine's name for who a call came from, and the kind of principal. */
export function principalOf(p: Principal): { principal: string; principalKind: string } {
	const ref = principalRef(p);
	return { principal: ref, principalKind: ref.split(':')[0] ?? 'system' };
}

/** The surface block a call came through (§7.11.1), from its channel and principal. */
export function trailSurfaceOf(p: Principal, channel: Channel, opts: { app?: string; surface?: string }): string {
	if (opts.surface) return `surface:${opts.surface}`;
	if (p.functionId) return `function:${p.functionId.split('/').at(-1)}`;
	if (!opts.app) return 'surface:studio';
	switch (channel) {
		case 'ui':
			return 'surface:web';
		case 'mcp':
		case 'ai':
			return 'surface:mcp';
		case 'pipeline':
			return 'surface:pipeline';
		case 'export':
			return 'surface:export';
		case 'share':
			return 'surface:share';
		default:
			return p.apiKey ? 'surface:api' : channel === 'api' ? 'surface:api' : 'surface:web';
	}
}
