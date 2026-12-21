/** The local single-process host (spec §3.1, §15.7). */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
	BlobsPort,
	DomainsPort,
	EncryptionContext,
	EventsPort,
	FunctionsPort,
	Host,
	JobsPort,
	LongRunsPort,
	ModelsPort,
	OutboundEvent,
	Outbox,
	RealtimeEvent,
	RealtimePort,
	SecretsPort,
	TelemetryPort,
} from '@sharablework/platform';
import { systemClock } from '@sharablework/platform';
import { createLocalFunctions } from './functions.ts';
import { createAnthropicModels } from './models-anthropic.ts';
import { createNoopTelemetry } from './telemetry.ts';

export { createPgBossJobs, installJobs, JOBS_SCHEMA, type PgBossJobsOptions } from './jobs-pgboss.ts';
export {
	type AnthropicModelsOptions,
	createAnthropicModels,
	DEFAULT_MODEL,
	ModelRefusedError,
} from './models-anthropic.ts';
export {
	createNoopTelemetry,
	createOtlpMetricsExporter,
	createRecordingTelemetry,
	formatOtlpMetricsPayload,
	type OtlpMetricsExporter,
	type OtlpMetricsOptions,
	parseOtlpHeaders,
	type RecordingTelemetry,
	resolveTelemetryModeFromEnv,
	withOtlpMetrics,
} from './telemetry.ts';

export interface InProcessJobs extends JobsPort {
	/** Run every queued job now, including delayed ones, and wait until none is left (tests). */
	drain(): Promise<void>;
}

/**
 * In-process jobs, with the queue's rules: one job runs per `singletonKey` at a time and at most one waits.
 * Schedules are accepted and never fire.
 */
export function createInProcessJobs(): InProcessJobs {
	const handlers = new Map<string, (p: unknown) => Promise<void>>();
	const waiting = new Map<string, { timer?: ReturnType<typeof setTimeout>; release: () => void }>();
	const active = new Map<string, Promise<void>>();
	const pending = new Set<Promise<void>>();
	let seq = 0;
	let stopped = false;
	return {
		async dispatch(name, payload, o) {
			if (stopped) throw new Error('The job queue has stopped.');
			const id = `job_${++seq}`;
			const key = `${name}:${o?.singletonKey ?? id}`;
			if (waiting.has(key)) return null;
			const delay = (o?.startAfterSeconds ?? 0) * 1000;
			let release!: () => void;
			const due = new Promise<void>((r) => {
				release = r;
			});
			const entry: { timer?: ReturnType<typeof setTimeout>; release: () => void } = { release };
			entry.timer = setTimeout(release, delay);
			waiting.set(key, entry);
			const p = (async () => {
				await due;
				await active.get(key);
				waiting.delete(key);
				if (stopped) return;
				const h = handlers.get(name);
				if (!h) throw new Error(`No handler for job '${name}'`);
				const run = h(payload);
				active.set(
					key,
					run.catch(() => {}),
				);
				try {
					await run;
				} finally {
					active.delete(key);
				}
			})()
				.catch((e) => console.error(`[jobs] ${name} failed:`, e))
				.finally(() => pending.delete(p));
			pending.add(p);
			return id;
		},
		handle(name, handler) {
			handlers.set(name, handler);
		},
		async schedule() {},
		async stop() {
			stopped = true;
			for (const w of waiting.values()) {
				clearTimeout(w.timer);
				w.release();
			}
			await Promise.allSettled([...pending]);
		},
		async drain() {
			while (pending.size) {
				for (const w of waiting.values()) {
					clearTimeout(w.timer);
					w.release();
				}
				await Promise.allSettled([...pending]);
			}
		},
	};
}

/** Content-addressed blobs in a local folder, or in memory when no folder is given. */
export function createLocalBlobs(dir?: string): BlobsPort {
	const memory = new Map<string, Uint8Array>();
	return {
		async put(bytes) {
			const hash = createHash('sha256').update(bytes).digest('hex');
			if (dir) {
				await mkdir(dir, { recursive: true });
				await writeFile(join(dir, hash), bytes);
			} else memory.set(hash, bytes);
			return hash;
		},
		async get(hash) {
			if (!/^[a-f0-9]{64}$/.test(hash)) return null;
			if (!dir) return memory.get(hash) ?? null;
			try {
				return new Uint8Array(await readFile(join(dir, hash)));
			} catch {
				return null;
			}
		},
	};
}

/** AES-256-GCM with a local key; the encryption context is bound as additional authenticated data. */
export function createLocalSecrets(key: Uint8Array): SecretsPort {
	if (key.length !== 32) throw new Error('The local secrets key must be 32 bytes.');
	const aad = (c: EncryptionContext) =>
		Buffer.from(JSON.stringify([c.workspaceId, c.environment, c.connectionId, c.field]));
	return {
		async encrypt(plaintext, context) {
			const iv = randomBytes(12);
			const cipher = createCipheriv('aes-256-gcm', key, iv);
			cipher.setAAD(aad(context));
			const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
			return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
		},
		async decrypt(ciphertext, context) {
			if (!ciphertext.startsWith('v1.')) throw new Error('Unrecognised ciphertext.');
			const raw = Buffer.from(ciphertext.slice(3), 'base64');
			const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
			decipher.setAAD(aad(context));
			decipher.setAuthTag(raw.subarray(12, 28));
			return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
		},
	};
}

export function createRecordingEvents(): EventsPort & { events: OutboundEvent[] } {
	const events: OutboundEvent[] = [];
	return {
		events,
		async publish(e) {
			events.push(e);
		},
	};
}

/** Mail locally and in tests (§11.6.4): kept in memory, newest last, at most 200. */
export function createOutbox(opts: { log?: boolean } = {}): Outbox {
	const messages: Outbox['messages'] = [];
	let n = 0;
	return {
		messages,
		async send(m) {
			const id = `mail_${++n}`;
			messages.push({ ...m, id, sentAt: new Date() });
			if (messages.length > 200) messages.shift();
			if (opts.log) console.log(`[outbox] ${m.tag} to ${m.to}: ${m.subject}`);
			return { id };
		},
	};
}

/** In-process pub/sub for SSE/WebSocket push (local, tests, single-task deployments). */
export function createInProcessRealtime(): RealtimePort {
	const topics = new Map<string, Set<(event: RealtimeEvent) => void>>();
	return {
		async publish(event) {
			const listeners = topics.get(event.topic);
			if (!listeners) return;
			for (const fn of [...listeners]) {
				try {
					fn(event);
				} catch {
					// Never let one broken subscriber block others.
				}
			}
		},
		subscribe(topic, listener) {
			let set = topics.get(topic);
			if (!set) {
				set = new Set();
				topics.set(topic, set);
			}
			set.add(listener);
			return () => {
				set?.delete(listener);
				if (set && set.size === 0) topics.delete(topic);
			};
		},
	};
}

export interface LocalHostOptions {
	dataDir?: string;
	secretsKey?: Uint8Array;
	/** Defaults to the Anthropic API when ANTHROPIC_API_KEY is set; otherwise the port is absent. */
	models?: ModelsPort | null;
	/** The Postgres queue (`createPgBossJobs`) for `pnpm dev`; in-process jobs otherwise. */
	jobs?: JobsPort;
	/** Defaults to `createNoopTelemetry()` (`mode: 'off'`, zero outbound calls). */
	telemetry?: TelemetryPort;
}

export function createLocalHost(opts: LocalHostOptions = {}): Host {
	const models =
		opts.models === null
			? undefined
			: (opts.models ?? (process.env.ANTHROPIC_API_KEY ? createAnthropicModels() : undefined));
	const functions = createLocalFunctions(opts.dataDir ? { dir: join(opts.dataDir, 'functions') } : {});
	return {
		name: 'local',
		clock: systemClock,
		jobs: opts.jobs ?? createInProcessJobs(),
		blobs: createLocalBlobs(opts.dataDir ? join(opts.dataDir, 'blobs') : undefined),
		secrets: createLocalSecrets(opts.secretsKey ?? createHash('sha256').update('sharable-local-dev-key').digest()),
		events: createRecordingEvents(),
		realtime: createInProcessRealtime(),
		telemetry: opts.telemetry ?? createNoopTelemetry(),
		functions,
		longRuns: createLocalLongRuns(functions),
		domains: createLocalDomains(),
		mail: createOutbox({ log: process.env.NODE_ENV !== 'test' && !process.env.VITEST }),
		...(models ? { models } : {}),
	};
}

/**
 * Site domains locally (§15.2): no edge, so a domain serves as soon as it is added (point it at this machine, e.g.
 * in /etc/hosts, to try it). `pending` makes chosen domains wait, for tests.
 */
export function createLocalDomains(opts: { pending?: Set<string> } = {}): DomainsPort & { attached: Set<string> } {
	const attached = new Set<string>();
	return {
		attached,
		async attach(domain) {
			attached.add(domain);
			return { ref: `local:${domain}`, target: 'sites.localhost' };
		},
		async status(ref) {
			const domain = ref.replace(/^local:/, '');
			return opts.pending?.has(domain) ? { state: 'pending', detail: 'Waiting for the CNAME.' } : { state: 'active' };
		},
		async detach(ref) {
			attached.delete(ref.replace(/^local:/, ''));
		},
	};
}

/**
 * Long runs locally (§9.7): the bundle in a child process, like any function, without waiting for it. Only the
 * timeout differs.
 */
export function createLocalLongRuns(functions: FunctionsPort): LongRunsPort {
	const runs = new Map<
		string,
		{ state: 'running' } | { state: 'done'; result: unknown } | { state: 'failed'; error: string }
	>();
	return {
		async start(job) {
			const ref = `long:${job.runId}`;
			runs.set(ref, { state: 'running' });
			const deployed = await functions.deploy({
				name: `long-${job.runId}`,
				hash: job.hash,
				code: job.code,
				memoryMb: job.memoryMb,
				timeoutSeconds: job.timeoutMinutes * 60,
			});
			functions
				.invoke(deployed, job.payload, { timeoutMs: job.timeoutMinutes * 60_000 })
				.then((result) => runs.set(ref, { state: 'done', result }))
				.catch((e) => runs.set(ref, { state: 'failed', error: e instanceof Error ? e.message : String(e) }));
			return ref;
		},
		async poll(ref) {
			return runs.get(ref) ?? { state: 'failed', error: 'This run is unknown here (the server restarted).' };
		},
		async stop(ref) {
			runs.set(ref, { state: 'failed', error: 'Stopped.' });
		},
	};
}

/** The in-memory test host: same ports, nothing touches disk or the network. Delayed jobs run when drained. */
export function createTestHost(overrides: Partial<Host> = {}): Host {
	return { ...createLocalHost({ models: null }), name: 'test', ...overrides };
}

export { createLocalFunctions } from './functions.ts';
