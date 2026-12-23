/**
 * Ports (spec §3.1). `core` imports no infrastructure: it reaches the outside world only through these interfaces.
 * Ports ask for outcomes, the core validates every answer, and optional ports degrade with named errors.
 *
 * Hosts: `platform-local` (one process, local Postgres) and the test host; `platform-cloud` (AWS) follows.
 */
import type { Connector } from '@sharablework/connector-sdk';
import type { TelemetryEnvelope, TelemetryMetric, TelemetryMode } from '@sharablework/metadata';

/** A named error for an optional port that this host does not provide. */
export class PortUnavailableError extends Error {
	constructor(
		readonly port: keyof Host,
		detail?: string,
	) {
		super(`The '${port}' port is not available on this host${detail ? `: ${detail}` : ''}.`);
		this.name = 'PortUnavailableError';
	}
}

// ---------------------------------------------------------------------------------------------

export interface JobsPort {
	/**
	 * Queue a job. Jobs with the same `singletonKey` run one at a time, and at most one waits: a dispatch while one
	 * is already waiting folds into it and returns null. A handler should read current state when it runs, not
	 * trust its payload to be the latest, so that the waiting job covers every dispatch folded into it.
	 */
	dispatch(
		name: string,
		payload: Record<string, unknown>,
		opts?: { singletonKey?: string; startAfterSeconds?: number },
	): Promise<string | null>;
	/** Register the handler for a job name. */
	handle(name: string, handler: (payload: unknown) => Promise<void>): void;
	/** Run on a cron schedule, once per schedule across every API task. */
	schedule(name: string, cron: string, payload?: Record<string, unknown>): Promise<void>;
	stop(): Promise<void>;
}

export interface BlobsPort {
	/** Store bytes; returns their content hash (sha256 hex). Content-addressed: the same bytes give the same key. */
	put(bytes: Uint8Array, opts?: { contentType?: string }): Promise<string>;
	get(hash: string): Promise<Uint8Array | null>;
	/** A short-lived URL for direct upload or download, when the host supports it. */
	presign?(hash: string, opts: { method: 'GET' | 'PUT'; expiresSeconds: number }): Promise<string>;
}

export interface EncryptionContext {
	workspaceId: string;
	environment: string;
	connectionId: string;
	field: string;
}

export interface SecretsPort {
	encrypt(plaintext: string, context: EncryptionContext): Promise<string>;
	decrypt(ciphertext: string, context: EncryptionContext): Promise<string>;
}

export type ModelContentPart =
	| { type: 'text'; text: string }
	| { type: 'image'; mime: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; bytes: Uint8Array }
	| { type: 'document'; mime: 'application/pdf'; name: string; bytes: Uint8Array };

export interface ModelMessage {
	role: 'user' | 'assistant';
	content: string | ModelContentPart[];
}

export interface ModelRequest {
	system?: string;
	messages: ModelMessage[];
	maxTokens?: number;
	/** Optional JSON Schema for structured extraction; adapter enforces tool/JSON output and populates `response.object`. */
	jsonSchema?: Record<string, unknown>;
	/** The workspace whose region the call must stay in (cloud host). */
	workspaceId: string;
	/** For audit and metering. */
	purpose: string;
}

export interface ModelResponse {
	text: string;
	/** Parsed JSON object when `request.jsonSchema` was provided. */
	object?: Record<string, unknown>;
	model: string;
	usage: { inputTokens: number; outputTokens: number };
}

/** A tool the model may call in a conversation (JSON Schema input, Messages API shape). */
export interface ModelTool {
	name: string;
	description: string;
	input_schema: Record<string, unknown>;
}

/**
 * One streamed model turn with tools (the Studio assistant, §10.5). Messages and content use the Messages API
 * shapes: the Anthropic adapters pass them through, and the Bedrock Converse adapter translates them. Callers keep
 * content exactly as returned (thinking blocks included) and append to it, never edit it.
 */
export interface ConverseRequest {
	system: string;
	messages: { role: 'user' | 'assistant'; content: unknown }[];
	tools: ModelTool[];
	maxTokens?: number;
	effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
	workspaceId: string;
	purpose: string;
	/** Called with each piece of visible text as it streams. */
	onText?: (delta: string) => void;
	signal?: AbortSignal;
}

export interface ConverseResult {
	content: unknown[];
	stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause_turn' | string;
	model: string;
	usage: { inputTokens: number; outputTokens: number };
}

export interface ModelsPort {
	/** Streamed turn with tools; absent on hosts whose models can't call tools. */
	converse?(request: ConverseRequest): Promise<ConverseResult>;
	generate(request: ModelRequest): Promise<ModelResponse>;
	/** The model id used by default, for provenance in the change log. */
	readonly defaultModel: string;
}

export interface OutboundEvent {
	type: string;
	workspaceId: string;
	at: string;
	data: unknown;
}

export interface EventsPort {
	publish(event: OutboundEvent): Promise<void>;
}

/** A connector the host offers, in process (§4), with the `fetch` its calls go through. */
export interface ConnectorHandle {
	connector: Connector;
	fetch: typeof fetch;
}

export interface ConnectorsPort {
	/** The connectors this host offers, by name. */
	names(): string[];
	get(name: string): ConnectorHandle | undefined;
}

/** The ref no longer points at deployed code (a cleared folder, a deleted Lambda): deploy again. */
export class FunctionNotDeployedError extends Error {
	constructor(readonly ref: string) {
		super(`The function '${ref}' is not deployed.`);
		this.name = 'FunctionNotDeployedError';
	}
}

/** A built function, ready to deploy: one CommonJS file whose `handler` is the dispatcher shim. */
export interface FunctionBundle {
	/** Stable per function and environment, e.g. `sw-dev-3f2a…-flag-at-risk`; at most 64 characters. */
	name: string;
	/** sha256 of `code`: the same code deploys once. */
	hash: string;
	code: string;
	memoryMb: number;
	timeoutSeconds: number;
}

/**
 * Runs customer code in isolation (§9.7): Lambda in the cloud, a child Node process locally. The code gets no
 * credentials and no environment; everything it needs arrives in the payload.
 */
export interface FunctionsPort {
	/** Deploy the bundle (a no-op when this hash is already deployed under the name). Returns the ref to invoke. */
	deploy(bundle: FunctionBundle): Promise<string>;
	/** Invoke a deployed ref with a JSON payload; returns the handler's JSON result. */
	invoke(ref: string, payload: unknown, opts: { timeoutMs: number }): Promise<unknown>;
	/** Remove a previously deployed function artifact (best-effort cleanup when an app is deleted). */
	remove?(ref: string, name?: string): Promise<void>;
}

/** One piece of customer code to build (§9.8): checked with `tsc` and bundled. */
export interface BuildUnit {
	/** The caller's name for the result. */
	key: string;
	kind: 'function' | 'connector' | 'renderer' | 'component';
	name: string;
	source: string;
	test?: string;
	/** The app's generated data types (`@generated/app`), for functions. */
	types?: string;
}

export interface BuildUnitResult {
	key: string;
	/** Type and build errors, by `source:line:column` or `test:line:column`. */
	errors: { path: string; code: string; message: string }[];
	/** The bundle, when it built. */
	code?: string;
	/** Its sha-256: the same code always gives the same hash. */
	hash?: string;
}

/**
 * Builds customer code away from the platform's hosts (§9.8): AWS CodeBuild in the cloud. Without it, the API
 * builds in its own process (the build never runs the code; tests run in the functions' sandbox).
 */
export interface BuildsPort {
	build(units: BuildUnit[]): Promise<{ buildId: string; units: BuildUnitResult[] }>;
}

export interface VcsExportPort {
	/** Optional customer GitHub sync (§8.6). Phase 3. */
	push(
		target: { repo: string; branch: string; path: string },
		files: Record<string, string>,
		message: string,
	): Promise<{ commit: string }>;
}

export interface Clock {
	now(): Date;
}

/** Everything `createCore(host)` needs. Optional ports may be absent; using them throws PortUnavailableError. */
/**
 * Customers' own domains for public apps (§15.2): the edge (a CloudFront distribution tenant per domain, with a
 * certificate the edge gets once the domain points at it).
 */
export interface DomainsPort {
	/** Start serving a domain; returns the edge's reference and where its CNAME must point. */
	attach(domain: string): Promise<{ ref: string; target: string }>;
	/** Whether it serves yet: the certificate and the routing. */
	status(ref: string): Promise<{ state: 'pending' | 'active' | 'failed'; detail?: string }>;
	/** Stop serving it. */
	detach(ref: string): Promise<void>;
}

/**
 * Long-running automations (§9.7, over 15 minutes): the same bundle and payload as a function, run as its own task
 * (ECS Fargate in the cloud) with the same isolation, started now and asked about later.
 */
export interface LongRunsPort {
	start(job: {
		runId: string;
		code: string;
		hash: string;
		payload: unknown;
		timeoutMinutes: number;
		memoryMb: number;
	}): Promise<string>;
	poll(
		ref: string,
	): Promise<{ state: 'running' } | { state: 'done'; result: unknown } | { state: 'failed'; error: string }>;
	stop(ref: string): Promise<void>;
}

/**
 * Email (§11.6.4): invitations, sign-in links and codes, access requests. SES in the cloud; an outbox locally and in
 * tests, which keeps every message so it can be read back (`/dev/outbox`, test helpers).
 */
export interface MailMessage {
	to: string;
	subject: string;
	/** Plain text, always; most clients show the HTML. */
	text: string;
	html: string;
	/** What kind of message, for logs and tests: `invite`, `sign-in-link`, `sign-in-code`, `access-request`… */
	tag: string;
	/** Shown as the sender's name, e.g. "Alex Rivera via Sharable". The address is the platform's. */
	fromName?: string;
	replyTo?: string;
}

export interface MailPort {
	send(message: MailMessage): Promise<{ id: string }>;
}

/** A mail port that keeps messages instead of sending them. */
export interface Outbox extends MailPort {
	messages: (MailMessage & { id: string; sentAt: Date })[];
}

/**
 * Live server-push events (Phase 11b): invalidation signals and instant notifications pushed to connected SSE/WS
 * clients. Always carries lightweight metadata (`recordType`, `id`, `operation`), never raw governed record values,
 * so every client still fetches data through the One Data Plane with its own roles and masks.
 */
export interface RealtimeEvent {
	/** Channel topic, e.g. `ws:<wsId>:app:<appSlug>` or `ws:<wsId>:user:<userId>`. */
	topic: string;
	/** Event name, e.g. `record.changed`, `comment.created`, `notification`. */
	type: string;
	data: Record<string, unknown>;
	at: string;
}

export interface RealtimePort {
	publish(event: RealtimeEvent): Promise<void>;
	subscribe(topic: string, listener: (event: RealtimeEvent) => void): () => void;
}

/**
 * Privacy-preserving platform telemetry (ADR 0002, TELEMETRY.md): receives strictly schema-validated structural
 * rollups (`sharable.telemetry.v1`) and enum-only operational metrics. Never receives record values, prompts,
 * app/table/field names, or raw identifiers.
 *
 * When `mode === 'off'` (the default on local/self-hosted and test hosts, and whenever `SHARABLE_TELEMETRY=off` or
 * `DO_NOT_TRACK=1` is set), implementations guarantee zero outbound network traffic.
 */
export interface TelemetryPort {
	readonly mode: TelemetryMode;
	/**
	 * True when the operator configured their own local/self-hosted metrics collector (such as
	 * `OTEL_EXPORTER_OTLP_ENDPOINT`) so operational metrics can still be exported to the operator's collector even when
	 * Sharable outbound telemetry `mode` is `'off'`.
	 */
	readonly hasMetricsSink?: boolean;
	emitRollup(envelope: TelemetryEnvelope): Promise<void>;
	recordMetric?(metric: TelemetryMetric): void;
	flush?(): Promise<void>;
}

export interface Host {
	name: 'local' | 'cloud' | 'test';
	clock: Clock;
	jobs: JobsPort;
	blobs: BlobsPort;
	secrets: SecretsPort;
	events: EventsPort;
	realtime?: RealtimePort;
	/** Structural platform telemetry sink; absent or `mode: 'off'` emits nothing outbound (ADR 0002). */
	telemetry?: TelemetryPort;
	models?: ModelsPort;
	connectors?: ConnectorsPort;
	functions?: FunctionsPort;
	builds?: BuildsPort;
	vcsExport?: VcsExportPort;
	domains?: DomainsPort;
	longRuns?: LongRunsPort;
	/** Email; without it, invitations still work as links to copy (§11.6.4). */
	mail?: MailPort;
	/**
	 * How code reaches other services (§9.3 `fetch`, the egress proxy). Without one, requests go out with the
	 * platform's own `fetch` after the address checks; tests and local fakes give their own (and skip the checks).
	 */
	egress?: { fetch: typeof fetch };
}

export const systemClock: Clock = { now: () => new Date() };

export function requirePort<K extends keyof Host>(host: Host, port: K): NonNullable<Host[K]> {
	const p = host[port];
	if (!p) throw new PortUnavailableError(port);
	return p as NonNullable<Host[K]>;
}
