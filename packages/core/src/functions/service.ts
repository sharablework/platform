/**
 * Functions (§9.3, §9.7, §9.8): check, deploy, run and schedule an app's code.
 *
 * - **Build** in the API process (`build.ts`): type check, bundle. Tests run in the function's sandbox.
 * - **Deploy** through the FunctionsPort (Lambda, or a local child process), once per bundle hash.
 * - **Run** as the app: a short-lived data token, signed here, names the app, the function, the app owner it acts
 *   as and the data it may use. The function-only data API accepts nothing else; the owner's own access and the
 *   data rules still apply (channel `function`).
 * - **Schedule**: a platform job every minute runs each live version's due schedules, one at a time per function.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	type ActionInput,
	type AppDef,
	type Channel,
	type CodeConnectorDef,
	type ComponentDef,
	canBuild,
	coerceCell,
	cronMatches,
	cronWords,
	evalScreenCondition,
	type FunctionDef,
	newId,
	nextRun,
	type PathError,
	type Principal,
	ProblemError,
	parseCron,
	resolveScreenPath,
	validateFunction,
	validationProblem,
	type WorkspaceRole,
} from '@sharablework/metadata';
import {
	type BuildUnit,
	FunctionNotDeployedError,
	type Host,
	type ModelMessage,
	requirePort,
} from '@sharablework/platform';
import { audit, usage } from '../audit.ts';
import type { DefinitionsService, WriteOptions } from '../definitions.ts';
import { effectiveAudience } from '../governance.ts';
import type { RecordFilesService, StoredRecordFile } from '../record-files.ts';
import { admitted, appRecordTypes, isAppBuilder, listCounts } from '../records/access.ts';
import type { RecordPrincipal, RecordsService } from '../records/service.ts';
import type { SecretsService } from '../secrets.ts';
import { Snapshot } from '../snapshot.ts';
import type { VersionsService } from '../versions.ts';
import { ownsFunction } from './actions.ts';
import { extractFileId, loadAiAttachments } from './ai-attachments.ts';
import { type BuildOutput, bundle, generatedTypes, typeCheck } from './build.ts';
import { type ComponentCheck, checkComponentCode, componentKey, primeComponentScript } from './components.ts';
import { runDeclarativeWorkflow } from './workflow-runner.ts';

export const FUNCTIONS_TICK_JOB = 'functions.tick';
export const FUNCTIONS_RUN_JOB = 'functions.run';

/** Schedules may run five minutes (§9.3); a run started by hand, the same. */
const TIMEOUT_SECONDS = 300;
export const LONG_RUN_POLL_JOB = 'functions.longRun';
const LONG_RUN_POLL_SECONDS = 30;
/** Actions answer the person who is waiting (§9.3). */
const ACTION_TIMEOUT_SECONDS = 30;

export interface FunctionsOptions {
	/** Where functions reach the data API: the internal address in the cloud, the API locally. */
	apiUrl: () => string;
	/** Signs data tokens. */
	secret: string;
}

export interface DataTokenClaims {
	/** Workspace, environment. */
	w: string;
	e: string;
	/** App slug, function name, run id. */
	a: string;
	/** App id (optional for legacy tokens; used for governed app file reads). */
	i?: string;
	f: string;
	r: string;
	/** The member the function acts as: the app owner, or (actions) the person who used it. */
	m: string;
	/** Serve the app's draft (a run from the preview). */
	d: boolean;
	/** Data capabilities. */
	c: Record<string, string[]>;
	/** Hosts it may call through the egress proxy (`capabilities.network`). */
	n?: string[];
	/** It may call models (`capabilities.ai`): its reads then follow the rules for AI. */
	g?: boolean;
	/** Expires, epoch seconds. */
	x: number;
}

export interface FunctionRun {
	id: string;
	function: string;
	trigger: 'schedule' | 'manual' | 'test' | 'action' | 'hook' | 'http' | 'pipelineStep' | 'event';
	draft: boolean;
	version: number | null;
	status: 'running' | 'succeeded' | 'failed';
	/** A hook refused the write (`ValidationError`), on this field when it named one. */
	validation?: { field?: string };
	startedBy: string;
	startedAt: string;
	finishedAt: string | null;
	output?: unknown;
	error?: string | null;
	logs: unknown[];
	tests?: unknown[] | null;
}

export interface FunctionSummary {
	name: string;
	label: string;
	description?: string;
	/** "Every weekday at 07:00". */
	when: string;
	nextRun: string | null;
	uses: { name: string; ops: string[] }[];
	generatedBy?: string;
	lastRun: FunctionRun | null;
}

export interface FunctionCheck {
	ok: boolean;
	/** Problems that stop it running: type errors, imports it may not use. */
	errors: PathError[];
	/** Test results (failures are warnings, §9.8). */
	tests: { name: string; ok: boolean; error?: string }[];
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/** The Lambda (or local) name of a function: stable per workspace, environment, app and function; ≤ 64 chars. */
export function deploymentName(workspaceId: string, environment: string, app: string, fn: string): string {
	const h = createHash('sha256').update(`${workspaceId}/${environment}/${app}/${fn}`).digest('hex').slice(0, 16);
	return `sw-${h}-${`${app}-${fn}`.replace(/[^a-zA-Z0-9-]/g, '-')}`.slice(0, 64);
}

export class FunctionsService {
	/** Told when a run finishes (outbound events); set by core. */
	onRunFinished?: (
		workspaceId: string,
		app: AppDef,
		run: { id: string; function: string; trigger: string; status: string; startedAt: string; finishedAt: string },
	) => Promise<void>;

	private readonly bundles = new Map<string, Promise<BuildOutput>>();
	/** Where declared secrets come from (set by core). */
	secrets?: SecretsService;
	/** Governed record file storage, for `ctx.files.read` and AI vision/PDF attachments (set by core). */
	recordFiles?: RecordFilesService;
	/** Definitions service, for archiving/detaching functions (set by core). */
	definitions?: DefinitionsService;
	private readonly key: Buffer;

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly records: RecordsService,
		private readonly versions: VersionsService,
		private readonly opts: FunctionsOptions,
	) {
		this.key = createHash('sha256').update(`sharable-function-data-token:${opts.secret}`).digest();
		versions.setCodeChecker(async (p, snap, app) => {
			const errors: PathError[] = [];
			const tests: { function: string; tests: { name: string; ok: boolean; error?: string }[] }[] = [];
			// With a build service (CodeBuild), the app's code builds there in one batch; its bundles are what runs.
			if (this.host.builds) await this.prebuild(snap, app);
			for (const [name, fn] of snap.functions) {
				const scope = snap.meta.get(`function:${name}`)?.scope;
				if (!app.assets.includes(`function:${name}`) && scope !== app.id) continue;
				const r = await this.checkDefinition(p, snap, app, fn);
				errors.push(...r.errors.map((e) => ({ ...e, path: `function:${name}.${e.path}` })));
				if (r.tests.length) tests.push({ function: name, tests: r.tests });
			}
			// Render functions and UI components the app owns: they build for the browser.
			for (const [name, c] of snap.components) {
				const scope = snap.meta.get(`component:${name}`)?.scope;
				if (!app.assets.includes(`component:${name}`) && scope !== app.id) continue;
				const r = await this.checkComponent(p, app, c);
				errors.push(...r.errors.map((e) => ({ ...e, path: `component:${name}.${e.path}` })));
				if (r.tests.length) tests.push({ function: name, tests: r.tests });
			}
			return { errors, tests };
		});
		host.jobs.handle(FUNCTIONS_TICK_JOB, async () => {
			await this.tick(host.clock.now());
		});
		host.jobs.handle(FUNCTIONS_RUN_JOB, async (payload) => {
			const p = payload as { workspaceId: string; environment: string; app: string; fn: string };
			await this.runScheduled(p.workspaceId, p.environment, p.app, p.fn);
		});
		host.jobs.handle(LONG_RUN_POLL_JOB, async (payload) => {
			const p = payload as { workspaceId: string; environment: string; run: string };
			await this.pollLongRun(p.workspaceId, p.environment, p.run);
		});
	}

	/** Start the per-minute schedule tick (once per schedule across API tasks). */
	async start(): Promise<void> {
		if (this.host.functions) await this.host.jobs.schedule(FUNCTIONS_TICK_JOB, '* * * * *');
	}

	// ---------------------------------------------------------------------------------------------
	// Tokens
	// ---------------------------------------------------------------------------------------------

	mintToken(c: DataTokenClaims): string {
		const body = b64(JSON.stringify(c));
		return `sfn.${body}.${b64(createHmac('sha256', this.key).update(body).digest())}`;
	}

	/** Verify a data token; throws `unauthorized` when it isn't one, or has expired. */
	verifyToken(token: string): DataTokenClaims {
		const [kind, body, sig] = token.split('.');
		const bad = () => new ProblemError('unauthorized', 'This data token is not valid.');
		if (kind !== 'sfn' || !body || !sig) throw bad();
		const want = createHmac('sha256', this.key).update(body).digest();
		const got = Buffer.from(sig, 'base64url');
		if (got.length !== want.length || !timingSafeEqual(got, want)) throw bad();
		const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as DataTokenClaims;
		if (c.x * 1000 < this.host.clock.now().getTime())
			throw new ProblemError('unauthorized', 'This data token has expired.');
		return c;
	}

	/** The principal a token acts as: the app owner, as the function (never more than the owner may do). */
	async principalForToken(c: DataTokenClaims): Promise<Principal & { timeZone: string }> {
		const row = await this.db
			.systemRead('function-principal')
			.run((tx) =>
				tx
					.selectFrom('members')
					.innerJoin('workspaces', 'workspaces.id', 'members.workspace_id')
					.select(['members.id', 'members.role', 'members.display_name', 'workspaces.time_zone'])
					.where('members.id', '=', c.m)
					.where('members.workspace_id', '=', c.w)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('forbidden', 'The app owner is no longer in this workspace.');
		return {
			workspaceId: c.w,
			environment: c.e,
			memberId: row.id,
			workspaceRole: row.role as WorkspaceRole,
			appRoles: [],
			actor: 'function',
			functionId: `${c.a}/${c.f}`,
			onBehalfOf: row.id,
			displayName: `${c.f} (automation)`,
			timeZone: row.time_zone,
		};
	}

	private aiCalls = new Map<string, number>();

	private async appIdForToken(c: DataTokenClaims): Promise<string> {
		if (c.i) return c.i;
		if (!c.a) throw new ProblemError('forbidden', 'Only app automations can access app files.');
		const p = await this.principalForToken(c);
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.records.snapshot(tx, p, { app: c.a, draft: c.d });
			return snap.requireApp(c.a).id;
		});
	}

	/** Governed file read (`ctx.files.read`): strictly scoped to the function's own workspace and app. */
	async readFile(c: DataTokenClaims, fileId: string): Promise<StoredRecordFile> {
		if (!c.a) throw new ProblemError('forbidden', 'Only app automations can read app files.');
		if (!this.recordFiles) throw new ProblemError('unavailable', 'File storage isn’t set up on this server.');
		const appId = await this.appIdForToken(c);
		const f = await this.recordFiles.readForAppId(c.w, appId, fileId);
		if (!f) throw new ProblemError('notFound', `File '${fileId}' was not found in this app.`);
		return f;
	}

	/**
	 * A model call from code (§9.3 `ai.generate`), for a run whose function declares `capabilities.ai`: through the
	 * models port, in the workspace's region, metered; at most 50 calls a run and 4096 tokens an answer.
	 * Supports governed image/PDF `attachments` (`fil_…` ids) and structured `jsonSchema` extraction.
	 */
	async generate(
		c: DataTokenClaims,
		req: {
			prompt?: string;
			messages?: { role: 'user' | 'assistant'; content: string }[];
			system?: string;
			maxTokens?: number;
			attachments?: unknown[];
			jsonSchema?: Record<string, unknown>;
		},
	): Promise<{ text: string; object?: Record<string, unknown> }> {
		if (!c.g) throw new ProblemError('forbidden', 'This code didn’t declare AI. Add it to its capabilities to use it.');
		const models = this.host.models;
		if (!models) throw new ProblemError('unavailable', 'AI isn’t set up on this server.');
		const n = (this.aiCalls.get(c.r) ?? 0) + 1;
		if (n > 50) throw new ProblemError('validation', 'At most 50 AI calls in one run.');
		this.aiCalls.set(c.r, n);
		if (this.aiCalls.size > 10_000) this.aiCalls.clear();
		const baseMessages =
			req.messages?.filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') ??
			(typeof req.prompt === 'string' ? [{ role: 'user' as const, content: req.prompt }] : []);
		if (!baseMessages.length) throw new ProblemError('validation', 'Give a prompt or messages.');
		let mediaParts: Awaited<ReturnType<typeof loadAiAttachments>> = [];
		if (Array.isArray(req.attachments) && req.attachments.length > 0) {
			if (!c.a) throw new ProblemError('forbidden', 'Only app automations can attach app files.');
			const fileIds: string[] = [];
			for (const raw of req.attachments) {
				const fid = extractFileId(raw);
				if (!fid) throw new ProblemError('validation', 'Each attachment must be a file id (fil_…) or file value.');
				fileIds.push(fid);
			}
			const appId = await this.appIdForToken(c);
			mediaParts = await loadAiAttachments(this.recordFiles, c.w, appId, fileIds);
		}
		const messages: ModelMessage[] = baseMessages.map((m) => ({ role: m.role, content: m.content }));
		if (mediaParts.length) {
			const lastUserIdx = [...messages].map((m) => m.role).lastIndexOf('user');
			if (lastUserIdx >= 0) {
				const prev = messages[lastUserIdx];
				const prevText = typeof prev.content === 'string' ? prev.content : '';
				messages[lastUserIdx] = {
					role: 'user',
					content: prevText ? [...mediaParts, { type: 'text', text: prevText }] : mediaParts,
				};
			} else {
				messages.push({ role: 'user', content: mediaParts });
			}
		}
		const jsonSchema =
			req.jsonSchema && typeof req.jsonSchema === 'object' && !Array.isArray(req.jsonSchema)
				? req.jsonSchema
				: undefined;
		const r = await models.generate({
			messages,
			...(req.system ? { system: req.system } : {}),
			...(jsonSchema ? { jsonSchema } : {}),
			maxTokens: Math.min(Math.max(Number(req.maxTokens) || 1024, 1), 4096),
			workspaceId: c.w,
			purpose: `function:${c.a}/${c.f}`,
		});
		await this.db.systemWrite('function-ai').run((tx) =>
			usage(tx, c.w, 'model.call', 1, {
				app: c.a,
				function: c.f,
				run: c.r,
				model: r.model,
				inputTokens: r.usage.inputTokens,
				outputTokens: r.usage.outputTokens,
				...(mediaParts.length ? { attachments: mediaParts.length } : {}),
			}),
		);
		return { text: r.text, ...(r.object ? { object: r.object } : {}) };
	}

	/** A call through the egress proxy, in the usage log (the host and status, never the content). */
	async noteEgress(c: DataTokenClaims, host: string, status: number): Promise<void> {
		await this.db
			.systemWrite('function-egress')
			.run((tx) => usage(tx, c.w, 'function.fetch', 1, { app: c.a, function: c.f, run: c.r, host, status }));
	}

	/** Whether a token's capabilities allow an operation on a data type (or the table behind it). */
	allows(c: DataTokenClaims, recordType: string, table: string | undefined, op: string): boolean {
		return Boolean(c.c[recordType]?.includes(op) || (table && c.c[table]?.includes(op)));
	}

	// ---------------------------------------------------------------------------------------------
	// Definitions
	// ---------------------------------------------------------------------------------------------

	private appFunction(snap: Snapshot, appRef: string, name: string): { app: AppDef; fn: FunctionDef } {
		const app = snap.requireApp(appRef);
		const fn = snap.functions.get(name);
		if (!fn || !ownsFunction(snap, app, name))
			throw new ProblemError('notFound', `${app.name} has no automation '${name}'.`);
		return { app, fn };
	}

	/** The app's data types as TypeScript (`@generated/app`), for code to be written against. */
	async types(p: Principal, appRef: string, extra: string[] = []): Promise<string> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.records.snapshot(tx, p, { app: appRef, draft: true });
			const app = snap.requireApp(appRef);
			const names = [
				...appRecordTypes(app),
				...extra,
				...[...snap.functions.values()].flatMap((f) => Object.keys(f.capabilities.data ?? {})),
			];
			return generatedTypes(snap, names);
		});
	}

	/** Type and build errors from the build service, by build key. */
	private readonly prebuilt = new Map<string, PathError[]>();

	private bundleKey(fn: Pick<FunctionDef, 'name' | 'source' | 'test'>, connector = false): string {
		return createHash('sha256')
			.update(`${connector ? 'connector' : 'function'}\0${fn.name}\0${fn.source}\0${fn.test ?? ''}`)
			.digest('hex');
	}

	private bundleOf(fn: FunctionDef, connector = false): Promise<BuildOutput> {
		const key = this.bundleKey(fn, connector);
		let b = this.bundles.get(key);
		if (!b) {
			b = bundle({ fn, types: '', connector });
			if (this.bundles.size > 200) this.bundles.clear();
			this.bundles.set(key, b);
		}
		return b;
	}

	// ---------------------------------------------------------------------------------------------
	// Connectors in code (§9.6): the same build and sandbox as functions
	// ---------------------------------------------------------------------------------------------

	private connectorFn(def: CodeConnectorDef): FunctionDef {
		return { name: def.name, source: def.source, test: def.test } as FunctionDef;
	}

	/**
	 * Run a connector's code in its sandbox: describe what it declares, run its tests, or call one handler with the
	 * connection's credential. Its `fetch` reaches only its declared hosts, through the egress proxy.
	 */
	async connectorInvoke(
		scope: Pick<Principal, 'workspaceId' | 'environment'>,
		def: CodeConnectorDef,
		inv: { mode: 'describe' | 'test' | 'call'; method?: string; req?: unknown; credential?: Record<string, unknown> },
	): Promise<{
		ok: boolean;
		output?: unknown;
		error?: string;
		problem?: string;
		tests?: { name: string; ok: boolean; error?: string }[];
	}> {
		requirePort(this.host, 'functions');
		const fn = this.connectorFn(def);
		const b = await this.bundleOf(fn, true);
		if (!b.ok) return { ok: false, error: b.errors.map((e) => e.message).join(' ') };
		const api =
			inv.mode === 'call'
				? {
						url: this.opts.apiUrl(),
						token: this.mintToken({
							w: scope.workspaceId,
							e: scope.environment,
							a: '',
							f: fn.name,
							r: newId('run'),
							m: '',
							d: false,
							c: {},
							n: def.network,
							x: Math.floor(this.host.clock.now().getTime() / 1000) + TIMEOUT_SECONDS + 60,
						}),
					}
				: undefined;
		return (await this.invokeDeployed(
			scope,
			'connector',
			fn,
			b,
			{ ...inv, ...(api ? { api } : {}) },
			(TIMEOUT_SECONDS + 5) * 1000,
		)) as { ok: boolean; output?: unknown; error?: string; problem?: string };
	}

	/** Check a connector's code: types, the build, what it declares, and its tests in the sandbox. */
	async checkConnector(
		scope: Pick<Principal, 'workspaceId' | 'environment'>,
		def: CodeConnectorDef,
	): Promise<FunctionCheck & { objects?: string[] }> {
		const fn = this.connectorFn(def);
		const [typeErrors, b] = await Promise.all([typeCheck({ fn, types: '' }), this.bundleOf(fn, true)]);
		const errors = [...typeErrors, ...b.errors];
		if (errors.length || !b.ok || !this.host.functions) return { ok: errors.length === 0, errors, tests: [] };
		const d = await this.connectorInvoke(scope, def, { mode: 'describe' });
		if (!d.ok) return { ok: false, errors: [{ path: 'source', code: 'run_error', message: d.error ?? '' }], tests: [] };
		const described = d.output as { objects: { name: string; fields: { key?: boolean }[] }[] };
		for (const o of described.objects)
			if (!o.fields.some((f) => f.key))
				errors.push({ path: 'source', code: 'no_key', message: `Mark the id field of '${o.name}' with key: true.` });
		const tests = def.test
			? ((await this.connectorInvoke(scope, def, { mode: 'test' })).tests ?? [
					{ name: 'tests', ok: false, error: 'The tests did not run.' },
				])
			: [];
		return { ok: errors.length === 0, errors, tests, objects: described.objects.map((o) => o.name) };
	}

	/** Invoke, deploying again once if the recorded deployment is gone. */
	private async invokeDeployed(
		p: Pick<Principal, 'workspaceId' | 'environment'>,
		app: string,
		fn: FunctionDef,
		b: BuildOutput,
		payload: unknown,
		timeoutMs: number,
	): Promise<unknown> {
		const functions = requirePort(this.host, 'functions');
		const ref = await this.deploy(p, app, fn, b);
		try {
			return await functions.invoke(ref, payload, { timeoutMs });
		} catch (e) {
			if (!(e instanceof FunctionNotDeployedError)) throw e;
			await this.db
				.systemWrite('function-redeploy')
				.run((tx) =>
					tx
						.deleteFrom('function_deployments')
						.where('workspace_id', '=', p.workspaceId)
						.where('environment', '=', p.environment)
						.where('ref', '=', ref)
						.execute(),
				);
			return functions.invoke(await this.deploy(p, app, fn, b), payload, { timeoutMs });
		}
	}

	/** Deploy a bundle once per hash; returns the ref to invoke. */
	private async deploy(
		p: Pick<Principal, 'workspaceId' | 'environment'>,
		app: string,
		fn: FunctionDef,
		b: BuildOutput,
	) {
		const functions = requirePort(this.host, 'functions');
		const name = deploymentName(p.workspaceId, p.environment, app, fn.name);
		const scope = this.db.systemWrite('function-deploy');
		const known = await scope.run((tx) =>
			tx
				.selectFrom('function_deployments')
				.select('ref')
				.where('workspace_id', '=', p.workspaceId)
				.where('environment', '=', p.environment)
				.where('name', '=', name)
				.where('hash', '=', b.hash as string)
				.executeTakeFirst(),
		);
		if (known) return known.ref;
		const ref = await functions.deploy({
			name,
			hash: b.hash as string,
			code: b.bundle as string,
			memoryMb: fn.memoryMb ?? 512,
			timeoutSeconds: TIMEOUT_SECONDS,
		});
		await this.db.systemWrite('function-deploy').run((tx) =>
			tx
				.insertInto('function_deployments')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					name,
					hash: b.hash as string,
					ref,
					created_at: new Date(),
				})
				.onConflict((oc) => oc.columns(['workspace_id', 'environment', 'name', 'hash']).doUpdateSet({ ref }))
				.execute(),
		);
		return ref;
	}

	/**
	 * Check a function of the app's draft: type check (code and tests), bundle, then run its tests in the sandbox.
	 * Errors stop it running; failing tests are warnings.
	 */
	async check(p: Principal, appRef: string, name: string): Promise<FunctionCheck> {
		const { snap, app, fn } = await this.db.asMember(p).run(async (tx) => {
			const s = await this.records.snapshot(tx, p, { app: appRef, draft: true });
			return { snap: s, ...this.appFunction(s, appRef, name) };
		});
		if (!isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only the builders of this app can check its code.');
		return this.checkDefinition(p, snap, app, fn);
	}

	/**
	 * Build the app's code in the build service (§9.8), in one batch: its errors stand for the checks' own, and its
	 * bundles are the ones deployed.
	 */
	private async prebuild(snap: Snapshot, app: AppDef): Promise<void> {
		const builds = requirePort(this.host, 'builds');
		const units: BuildUnit[] = [];
		for (const [name, fn] of snap.functions) {
			if (!ownsFunction(snap, app, name) || !fn.source) continue;
			const names = [...appRecordTypes(app), ...Object.keys(fn.capabilities.data ?? {})];
			units.push({
				key: this.bundleKey(fn),
				kind: 'function',
				name,
				source: fn.source,
				...(fn.test ? { test: fn.test } : {}),
				types: generatedTypes(snap, names),
			});
		}
		for (const [name, c] of snap.components) {
			const scope = snap.meta.get(`component:${name}`)?.scope;
			if (!app.assets.includes(`component:${name}`) && scope !== app.id) continue;
			units.push({
				key: componentKey(c),
				kind: c.kind === 'ui' ? 'component' : 'renderer',
				name,
				source: c.source,
				...(c.test ? { test: c.test } : {}),
			});
		}
		if (!units.length) return;
		const built = await builds.build(units);
		if (this.prebuilt.size > 500) this.prebuilt.clear();
		for (const r of built.units) {
			this.prebuilt.set(r.key, r.errors);
			if (r.key.startsWith('component:')) {
				const c = snap.components.get(units.find((u) => u.key === r.key)?.name ?? '');
				if (c && r.code) primeComponentScript(c, r.code);
			} else
				this.bundles.set(
					r.key,
					Promise.resolve(
						r.code ? { ok: true, errors: [], bundle: r.code, hash: r.hash } : { ok: false, errors: r.errors },
					),
				);
		}
	}

	async checkDefinition(p: Principal, snap: Snapshot, app: AppDef, fn: FunctionDef): Promise<FunctionCheck> {
		// Declarative workflows & actions need no TypeScript build or sandbox: validate steps directly.
		if (fn.steps && !fn.source) {
			const errors = validateFunction(fn, snap);
			return { ok: errors.length === 0, errors, tests: [] };
		}
		const names = [...appRecordTypes(app), ...Object.keys(fn.capabilities.data ?? {})];
		const types = generatedTypes(snap, names);
		const pre = this.prebuilt.get(this.bundleKey(fn));
		const [typeErrors, b] = await Promise.all([pre ? [] : typeCheck({ fn, types }), this.bundleOf(fn)]);
		const errors = pre ?? [...typeErrors, ...b.errors];
		if (errors.length || !b.ok || !this.host.functions) return { ok: errors.length === 0, errors, tests: [] };
		if (!fn.test) return { ok: true, errors, tests: [] };
		const r = (await this.invokeDeployed(p, app.slug, fn, b, this.invocation('test', app, p), 60_000)) as {
			tests?: { name: string; ok: boolean; error?: string }[];
			error?: string;
		};
		const tests = r.tests ?? [{ name: 'tests', ok: false, error: r.error ?? 'The tests did not run.' }];
		return { ok: true, errors, tests };
	}

	/**
	 * Check a render function (§9.4): types and the browser bundle, then its tests, in the same sandbox as functions'
	 * tests (they are customer code).
	 */
	async checkComponent(p: Principal, app: AppDef, c: ComponentDef): Promise<ComponentCheck> {
		const errors = this.prebuilt.get(componentKey(c)) ?? (await checkComponentCode(c));
		// UI components are checked by their types and build; their tests need a browser (not here yet).
		if (errors.length || !c.test || c.kind === 'ui' || !this.host.functions)
			return { ok: errors.length === 0, errors, tests: [] };
		const fn = { name: `component_${c.name}`, source: c.source, test: c.test } as FunctionDef;
		const b = await this.bundleOf(fn);
		if (!b.ok) return { ok: false, errors: b.errors, tests: [] };
		const r = (await this.invokeDeployed(p, app.slug, fn, b, this.invocation('test', app, p), 60_000)) as {
			tests?: { name: string; ok: boolean; error?: string }[];
			error?: string;
		};
		return {
			ok: true,
			errors,
			tests: r.tests ?? [{ name: 'tests', ok: false, error: r.error ?? 'The tests did not run.' }],
		};
	}

	private invocation(
		mode: 'run' | 'test',
		app: AppDef,
		p: Pick<Principal, 'environment'> & { timeZone?: string },
		trigger: FunctionRun['trigger'] = 'test',
		api?: { url: string; token: string },
		action?: { input: Record<string, unknown>; record?: Record<string, unknown>; records?: Record<string, unknown>[] },
	) {
		return {
			mode,
			...(api ? { api } : {}),
			...(action ?? {}),
			env: {
				environment: p.environment,
				app: app.slug,
				trigger,
				now: this.host.clock.now().toISOString(),
				timeZone: p.timeZone ?? 'UTC',
			},
		};
	}

	// ---------------------------------------------------------------------------------------------
	// Runs
	// ---------------------------------------------------------------------------------------------

	/** Run a function now, by hand (Studio, `run_function`): builders only; the draft unless `live`. */
	async run(
		p: Principal & { timeZone?: string },
		appRef: string,
		name: string,
		opts: { live?: boolean } = {},
	): Promise<FunctionRun> {
		const draft = !opts.live;
		const { snap, app, fn, version } = await this.db.asMember(p).run(async (tx) => {
			const s = await this.records.snapshot(tx, p, { app: appRef, draft });
			const found = this.appFunction(s, appRef, name);
			const live = draft ? undefined : await this.versions.liveRow(tx, found.app.id);
			return { snap: s, ...found, version: live?.number ?? null };
		});
		if (!isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only the builders of this app can run its code.');
		void snap;
		return this.execute(p, app, fn, { trigger: 'manual', draft, version, startedBy: p.displayName ?? 'someone' });
	}

	/**
	 * Use an action (§9.3): from a button, an AI tool or the API. The person must be able to use the app and see the
	 * records it acts on; the code then runs as them (unless it runs as the app), narrowed to its capabilities, and
	 * its result comes back to them. Inputs are checked against the action's `inputs` first.
	 */
	async runAction(
		p: RecordPrincipal & { timeZone?: string },
		appRef: string,
		name: string,
		a: {
			recordIds?: string[];
			input?: Record<string, unknown>;
			steps?: Record<string, unknown>;
			draft?: boolean;
			channel?: Channel;
		},
	): Promise<FunctionRun> {
		const draft = Boolean(a.draft);
		const { app, fn, version, snap } = await this.db.asMember(p).run(async (tx) => {
			const s = await (await this.records.snapshot(tx, p, { app: appRef, draft })).withPolicies(tx, p.workspaceId);
			const found = this.appFunction(s, appRef, name);
			const live = draft ? undefined : await this.versions.liveRow(tx, found.app.id);
			return { ...found, version: live?.number ?? null, snap: s };
		});
		const trigger = fn.trigger;
		if (trigger.kind !== 'action') throw new ProblemError('validation', `'${fn.label}' isn't an action.`);
		if (draft && !isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only its builders can run draft actions.');
		const surface = a.channel === 'mcp' ? 'mcp' : a.channel === 'api' ? 'api' : 'ui';
		if (!admitted(p, app, effectiveAudience(snap, app, surface))) {
			if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to use this.');
			throw new ProblemError('forbidden', 'This isn’t shared with you.');
		}
		const invoker = (fn.runAs ?? 'invoker') === 'invoker';
		if (invoker && !p.memberId)
			throw new ProblemError('forbidden', `Only members of the workspace can use '${trigger.label}'.`);
		// The records, as the person sees them: an action never reaches a record they can't.
		const ids = a.recordIds ?? [];
		if (trigger.recordType && !ids.length)
			throw new ProblemError(
				'validation',
				`Choose the ${trigger.recordType.replace(/_/g, ' ')} to ${trigger.label.toLowerCase()}.`,
			);
		if (ids.length > 1 && !trigger.bulk)
			throw new ProblemError('validation', `'${trigger.label}' works on one record at a time.`);
		if (ids.length > 200) throw new ProblemError('validation', 'Choose at most 200 records at a time.');
		const records = trigger.recordType
			? await Promise.all(
					ids.map((id) =>
						this.records.get(p, trigger.recordType as string, id, { app: appRef, draft, channel: a.channel ?? 'ui' }),
					),
				)
			: [];
		const singleRecord = records.length === 1 && !trigger.bulk ? (records[0] as Record<string, unknown>) : undefined;
		const effectiveInputs = fn.screens?.length
			? resolveScreenPath(fn.screens, a.input ?? {}, singleRecord, a.steps).inputs
			: (fn.inputs ?? []);
		const input = checkInputs(effectiveInputs, a.input ?? {}, singleRecord);
		return this.execute(p, app, fn, {
			trigger: 'action',
			draft,
			version,
			startedBy: p.displayName ?? 'someone',
			...(invoker ? { actAs: p.memberId } : {}),
			action: {
				input,
				...(singleRecord ? { record: singleRecord } : {}),
				...(trigger.bulk ? { records: records as Record<string, unknown>[] } : {}),
			},
			timeoutSeconds: ACTION_TIMEOUT_SECONDS,
		});
	}

	/**
	 * Execute a single Screen Flow screen's mid-flow read-only / AI `steps` before advancing to the next screen
	 * (e.g. photo capture → AI vision extraction → pre-filled review screen). Runs through the One Data Plane as the
	 * invoker and never mutates records.
	 */
	async runActionScreen(
		p: RecordPrincipal & { timeZone?: string },
		appRef: string,
		name: string,
		a: {
			screenId: string;
			recordIds?: string[];
			input?: Record<string, unknown>;
			steps?: Record<string, unknown>;
			draft?: boolean;
			channel?: Channel;
		},
	): Promise<{ steps: Record<string, unknown> }> {
		const draft = Boolean(a.draft);
		const { app, fn, snap } = await this.db.asMember(p).run(async (tx) => {
			const s = await (await this.records.snapshot(tx, p, { app: appRef, draft })).withPolicies(tx, p.workspaceId);
			const found = this.appFunction(s, appRef, name);
			return { ...found, snap: s };
		});
		const trigger = fn.trigger;
		if (trigger.kind !== 'action') throw new ProblemError('validation', `'${fn.label}' isn't an action.`);
		if (draft && !isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only its builders can run draft actions.');
		const surface = a.channel === 'mcp' ? 'mcp' : a.channel === 'api' ? 'api' : 'ui';
		if (!admitted(p, app, effectiveAudience(snap, app, surface))) {
			if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to use this.');
			throw new ProblemError('forbidden', 'This isn’t shared with you.');
		}
		const invoker = (fn.runAs ?? 'invoker') === 'invoker';
		if (invoker && !p.memberId)
			throw new ProblemError('forbidden', `Only members of the workspace can use '${trigger.label}'.`);
		const screen = (fn.screens ?? []).find((s) => s.id === a.screenId);
		if (!screen) throw new ProblemError('notFound', `Screen '${a.screenId}' was not found on '${fn.label}'.`);
		if (!screen.steps?.length) return { steps: a.steps ?? {} };
		const ids = a.recordIds ?? [];
		if (trigger.recordType && !ids.length)
			throw new ProblemError(
				'validation',
				`Choose the ${trigger.recordType.replace(/_/g, ' ')} to ${trigger.label.toLowerCase()}.`,
			);
		const records = trigger.recordType
			? await Promise.all(
					ids.map((id) =>
						this.records.get(p, trigger.recordType as string, id, { app: appRef, draft, channel: a.channel ?? 'ui' }),
					),
				)
			: [];
		const singleRecord = records.length === 1 && !trigger.bulk ? (records[0] as Record<string, unknown>) : undefined;
		const rawInput = a.input ?? {};
		const visibleInputs = screen.inputs
			.filter((inp) => !inp.visibleWhen || evalScreenCondition(inp.visibleWhen, rawInput, singleRecord, a.steps))
			.map((inp) => {
				const effRequired = Boolean(
					inp.required || (inp.requiredWhen && evalScreenCondition(inp.requiredWhen, rawInput, singleRecord, a.steps)),
				);
				return effRequired !== Boolean(inp.required) ? { ...inp, required: effRequired } : inp;
			});
		const checked = checkInputs(visibleInputs, rawInput, singleRecord);
		const mergedInput = { ...rawInput, ...checked };
		const res = await runDeclarativeWorkflow(this.db, this.records, {
			p,
			app,
			fn,
			trigger: 'action',
			draft,
			now: new Date(),
			...(invoker ? { actAs: p.memberId } : {}),
			models: this.host.models,
			recordFiles: this.recordFiles,
			action: {
				input: mergedInput,
				...(singleRecord ? { record: singleRecord } : {}),
				...(trigger.bulk ? { records: records as Record<string, unknown>[] } : {}),
			},
			stepsOverride: screen.steps,
			initialSteps: a.steps,
			readOnly: true,
		});
		if (!res.ok) throw new ProblemError('validation', res.error ?? `Screen step on '${screen.title}' failed.`);
		return { steps: res.steps ?? {} };
	}

	/**
	 * A web endpoint (§9.3 `http`): `/apps/:app/v1/fn/:name`. Whoever its audience admits may call it (the app's
	 * audience when it has none); it runs as the app, within its capabilities, for at most 30 seconds.
	 */
	async runHttp(
		p: RecordPrincipal & { timeZone?: string },
		appRef: string,
		name: string,
		req: { method: string; query: Record<string, string>; headers: Record<string, string>; body: string },
		opts: { draft: boolean },
	): Promise<FunctionRun> {
		const { app, fn, version, snap } = await this.db.asMember(p).run(async (tx) => {
			const s = await (await this.records.snapshot(tx, p, { app: appRef, draft: opts.draft })).withPolicies(
				tx,
				p.workspaceId,
			);
			const found = this.appFunction(s, appRef, name);
			const live = opts.draft ? undefined : await this.versions.liveRow(tx, found.app.id);
			return { ...found, version: live?.number ?? null, snap: s };
		});
		const t = fn.trigger;
		if (t.kind !== 'http') throw new ProblemError('notFound', `${app.name} has no endpoint '${name}'.`);
		if (opts.draft && !isAppBuilder(p, app))
			throw new ProblemError('forbidden', 'Only its builders can call the draft.');
		// When the endpoint omits its own audience, use the app's governance-capped effective audience; when it declares
		// one, clamp it only if the endpoint reads restricted/governed data types capped below that audience.
		const effective = t.audience ?? effectiveAudience(snap, app, 'api');
		if (!admitted(p, app, effective, listCounts(app, t.audience))) {
			if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to use this.');
			throw new ProblemError('forbidden', 'This isn’t shared with you.');
		}
		const method = req.method.toUpperCase();
		if (!(t.methods ?? ['GET', 'POST']).includes(method as 'GET' | 'POST'))
			throw new ProblemError('validation', `This endpoint takes ${(t.methods ?? ['GET', 'POST']).join(' and ')} only.`);
		let json: unknown;
		try {
			json = req.body ? JSON.parse(req.body) : undefined;
		} catch {
			json = undefined;
		}
		return this.execute(p, app, fn, {
			trigger: 'http',
			draft: opts.draft,
			version,
			startedBy: p.displayName ?? p.email ?? 'a visitor',
			request: {
				method,
				query: req.query,
				headers: req.headers,
				body: req.body,
				...(json !== undefined ? { json } : {}),
				caller: p.displayName ?? p.email ?? null,
			},
			timeoutSeconds: 30,
		});
	}

	/** A pipeline step (§13.3 `function`): a batch of rows through the code, as the app. Returns the rows it kept. */
	async runStep(
		p: Pick<Principal, 'workspaceId' | 'environment'> & { timeZone?: string },
		app: AppDef,
		fn: FunctionDef,
		rows: Record<string, unknown>[],
	): Promise<Record<string, unknown>[]> {
		if (fn.trigger.kind !== 'pipelineStep') throw new Error(`'${fn.label}' isn't written as a data flow step.`);
		const run = await this.execute(p, app, fn, {
			trigger: 'pipelineStep',
			draft: false,
			version: null,
			startedBy: 'A data flow',
			rows,
			timeoutSeconds: 300,
		});
		if (run.status !== 'succeeded') throw new Error(`${fn.label}: ${run.error ?? 'it failed'}`);
		if (!Array.isArray(run.output)) throw new Error(`${fn.label} must return the rows (a list).`);
		return (run.output as unknown[]).filter(
			(r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r),
		);
	}

	/**
	 * Run a hook (§9.3) for one record of an app: `before*` inside the write, as the person making it (3 seconds);
	 * `after*` after it, as the app. Returns the run: its output is a `before*` hook's changes to the values.
	 */
	async runHook(
		p: Pick<Principal, 'workspaceId' | 'environment'> & { timeZone?: string; memberId?: string; displayName?: string },
		app: AppDef,
		fn: FunctionDef,
		hook: Record<string, unknown> & { event: string },
		opts: { draft: boolean; version: number | null },
	): Promise<FunctionRun> {
		const before = hook.event.startsWith('before');
		const invoker = (fn.runAs ?? 'invoker') === 'invoker' && before && p.memberId;
		return this.execute(p, app, fn, {
			trigger: 'hook',
			draft: opts.draft,
			version: opts.version,
			startedBy: p.displayName ?? (before ? 'someone' : 'a change'),
			...(invoker ? { actAs: p.memberId } : {}),
			hook,
			timeoutSeconds: before ? 3 : 60,
		});
	}

	/** An `event` automation, for one event (§13.4): as the app, in production, a minute at most. */
	async runEvent(
		p: Pick<Principal, 'workspaceId' | 'environment'> & { timeZone?: string },
		app: AppDef,
		fn: FunctionDef,
		event: { id: string; type: string; timestamp: string; data: Record<string, unknown> },
	): Promise<FunctionRun> {
		return this.execute(p, app, fn, {
			trigger: 'event',
			draft: false,
			version: null,
			startedBy: event.type,
			event,
			timeoutSeconds: 60,
		});
	}

	private async execute(
		p: Pick<Principal, 'workspaceId' | 'environment'> & { timeZone?: string; memberId?: string },
		app: AppDef,
		fn: FunctionDef,
		opts: {
			trigger: Exclude<FunctionRun['trigger'], 'test'>;
			draft: boolean;
			version: number | null;
			startedBy: string;
			/** Actions run as the person who used them (`runAs: 'invoker'`), within the capabilities. */
			actAs?: string;
			action?: {
				input: Record<string, unknown>;
				record?: Record<string, unknown>;
				records?: Record<string, unknown>[];
			};
			timeoutSeconds?: number;
			/** Hooks: the event and its values or change. */
			hook?: Record<string, unknown>;
			/** `event` automations: what happened. */
			event?: Record<string, unknown>;
			/** Web endpoints: the request. */
			request?: Record<string, unknown>;
			/** Pipeline steps: the rows. */
			rows?: Record<string, unknown>[];
		},
	): Promise<FunctionRun> {
		const isDeclarative = Boolean(fn.steps?.length && !fn.source);
		const functions = this.host.functions;
		if (!isDeclarative && !functions)
			throw new ProblemError(
				'unavailable',
				'Automations can’t run on this server yet. They still build and check; ask an administrator to turn them on.',
			);
		const id = newId('run');
		const started = this.host.clock.now();
		const scope = { workspaceId: p.workspaceId, environment: p.environment };
		await this.db.forWorkspace(scope, 'function-run').run((tx) =>
			tx
				.insertInto('function_runs')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					app_id: app.id,
					function_name: fn.name,
					trigger: opts.trigger,
					draft: opts.draft,
					version_number: opts.version,
					status: 'running',
					started_by: opts.startedBy,
					started_at: started,
					logs: JSON.stringify([]) as never,
				})
				.execute(),
		);
		if (isDeclarative) {
			let result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[]; validation?: { field?: string } };
			try {
				result = await runDeclarativeWorkflow(this.db, this.records, {
					p,
					app,
					fn,
					trigger: opts.trigger,
					draft: opts.draft,
					now: started,
					actAs: opts.actAs,
					models: this.host.models,
					recordFiles: this.recordFiles,
					action: opts.action,
					hook: opts.hook,
					event: opts.event,
				});
			} catch (e) {
				result = { ok: false, error: e instanceof Error ? e.message : String(e), logs: [] };
			}
			return this.finishRun(p, app, fn, { id, started, ...opts }, result);
		}
		// Over 15 minutes (§9.7): its own task, when this server has long runs; nobody waits for it.
		const long =
			fn.longRunning && this.host.longRuns && ['schedule', 'manual', 'event'].includes(opts.trigger)
				? fn.longRunning
				: undefined;
		let result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[]; validation?: { field?: string } };
		try {
			const b = await this.bundleOf(fn);
			if (!b.ok) throw new Error(b.errors.map((e) => e.message).join(' '));
			// Declared secrets, for this environment: a run with one not set yet stops here, saying which.
			const wanted = fn.capabilities.secrets ?? [];
			const secrets =
				wanted.length && this.secrets ? await this.secrets.valuesFor(p.workspaceId, p.environment, wanted) : undefined;
			if (secrets?.missing.length)
				throw new Error(
					`Set the secret${secrets.missing.length > 1 ? 's' : ''} ${secrets.missing.join(', ')} first (Studio → Secrets${p.environment === 'production' ? '' : `, in ${p.environment}`}).`,
				);
			const token = this.mintToken({
				w: p.workspaceId,
				e: p.environment,
				a: app.slug,
				i: app.id,
				f: fn.name,
				r: id,
				m: opts.actAs ?? app.owner,
				d: opts.draft,
				c: (fn.capabilities.data ?? {}) as Record<string, string[]>,
				...(fn.capabilities.network?.length ? { n: fn.capabilities.network } : {}),
				...(fn.capabilities.ai ? { g: true } : {}),
				x: Math.floor(started.getTime() / 1000) + (long ? long.minutes * 60 : TIMEOUT_SECONDS) + 60,
			});
			const payload = {
				...this.invocation('run', app, p, opts.trigger, { url: this.opts.apiUrl(), token }, opts.action),
				...(secrets ? { secrets: secrets.values } : {}),
				...(opts.hook ? { hook: opts.hook } : {}),
				...(opts.event ? { event: opts.event } : {}),
				...(opts.request ? { request: opts.request } : {}),
				...(opts.rows ? { rows: opts.rows } : {}),
			};
			if (long && this.host.longRuns && b.bundle && b.hash) {
				const ref = await this.host.longRuns.start({
					runId: id,
					code: b.bundle,
					hash: b.hash,
					payload,
					timeoutMinutes: long.minutes,
					memoryMb: fn.memoryMb ?? 2048,
				});
				await this.db
					.forWorkspace(scope, 'function-long-run')
					.run((tx) => tx.updateTable('function_runs').set({ long_ref: ref }).where('id', '=', id).execute());
				await this.host.jobs.dispatch(
					LONG_RUN_POLL_JOB,
					{ ...scope, run: id },
					{ singletonKey: `long:${id}`, startAfterSeconds: LONG_RUN_POLL_SECONDS },
				);
				return {
					id,
					function: fn.name,
					trigger: opts.trigger,
					draft: opts.draft,
					version: opts.version,
					status: 'running',
					startedBy: opts.startedBy,
					startedAt: started.toISOString(),
					finishedAt: null,
					error: null,
					logs: [],
				};
			}
			result = (await this.invokeDeployed(
				p,
				app.slug,
				fn,
				b,
				payload,
				((opts.timeoutSeconds ?? TIMEOUT_SECONDS) + 5) * 1000,
			)) as typeof result;
		} catch (e) {
			result = { ok: false, error: e instanceof Error ? e.message : String(e), logs: [] };
		}
		return this.finishRun(p, app, fn, { id, started, ...opts }, result);
	}

	/** Record how a run ended: its status, output and logs; audit, usage and the run.completed event. */
	private async finishRun(
		p: Pick<Principal, 'workspaceId' | 'environment'> & { memberId?: string },
		app: AppDef,
		fn: FunctionDef,
		opts: {
			id: string;
			started: Date;
			trigger: Exclude<FunctionRun['trigger'], 'test'>;
			draft: boolean;
			version: number | null;
			startedBy: string;
		},
		result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[]; validation?: { field?: string } },
	): Promise<FunctionRun> {
		const { id, started } = opts;
		const scope = { workspaceId: p.workspaceId, environment: p.environment };
		const finished = this.host.clock.now();
		const status = result.ok ? 'succeeded' : 'failed';
		await this.db.forWorkspace(scope, 'function-run').run(async (tx) => {
			await tx
				.updateTable('function_runs')
				.set({
					status,
					finished_at: finished,
					output: result.output === undefined ? null : (JSON.stringify({ value: result.output }) as never),
					error: result.error ?? null,
					logs: JSON.stringify((result.logs ?? []).slice(0, 500)) as never,
					long_ref: null,
				})
				.where('id', '=', id)
				.execute();
			await audit(
				tx,
				{
					...scope,
					appRoles: [],
					actor: 'function',
					functionId: `${app.slug}/${fn.name}`,
					...(p.memberId ? { memberId: p.memberId } : {}),
				},
				{
					action: 'function.run',
					targetKind: 'function',
					targetId: `${app.slug}/${fn.name}`,
					channel: 'function',
					detail: {
						run: id,
						trigger: opts.trigger,
						status,
						draft: opts.draft,
						ms: finished.getTime() - started.getTime(),
					},
				},
			);
			await usage(tx, p.workspaceId, 'function.invoke', 1, {
				app: app.slug,
				function: fn.name,
				ms: finished.getTime() - started.getTime(),
			});
		});
		// Outbound events (§13.4): production runs only.
		if (!opts.draft && p.environment === 'production')
			await this.onRunFinished?.(p.workspaceId, app, {
				id,
				function: fn.name,
				trigger: opts.trigger,
				status,
				startedAt: started.toISOString(),
				finishedAt: finished.toISOString(),
			}).catch((e) => console.error('Run event', e));
		return {
			id,
			function: fn.name,
			trigger: opts.trigger,
			draft: opts.draft,
			version: opts.version,
			status,
			startedBy: opts.startedBy,
			startedAt: started.toISOString(),
			finishedAt: finished.toISOString(),
			...(result.output !== undefined ? { output: result.output } : {}),
			...(result.validation ? { validation: result.validation } : {}),
			error: result.error ?? null,
			logs: result.logs ?? [],
		};
	}

	/** Ask after a long run; finish it when its task has stopped, or stop it when it ran past its time. */
	async pollLongRun(workspaceId: string, environment: string, runId: string): Promise<void> {
		const longRuns = this.host.longRuns;
		const scope = { workspaceId, environment };
		const row = await this.db
			.forWorkspace(scope, 'function-long-poll')
			.run((tx) => tx.selectFrom('function_runs').selectAll().where('id', '=', runId).executeTakeFirst());
		if (row?.status !== 'running' || !row.long_ref || !longRuns) return;
		const loaded = await this.db.forWorkspace(scope, 'function-long-defs').run(async (tx) => {
			const snap = await Snapshot.load(tx);
			return {
				app: [...snap.apps.values()].find((a) => a.id === row.app_id),
				fn: snap.functions.get(row.function_name),
			};
		});
		const app = loaded.app ?? ({ id: row.app_id, slug: row.app_id } as AppDef);
		const fn = loaded.fn ?? ({ name: row.function_name } as FunctionDef);
		const finishWith = (result: { ok?: boolean; output?: unknown; error?: string; logs?: unknown[] }) =>
			this.finishRun(
				scope,
				app,
				fn,
				{
					id: row.id,
					started: row.started_at,
					trigger: row.trigger as Exclude<FunctionRun['trigger'], 'test'>,
					draft: row.draft,
					version: row.version_number,
					startedBy: row.started_by,
				},
				result,
			);
		const state = await longRuns.poll(row.long_ref).catch((e) => ({ state: 'running' as const, error: e }));
		if (state.state === 'done') {
			await finishWith(state.result as { ok?: boolean; output?: unknown; error?: string; logs?: unknown[] });
			return;
		}
		if (state.state === 'failed') {
			await finishWith({ ok: false, error: state.error, logs: [] });
			return;
		}
		const minutes = fn.longRunning?.minutes ?? 240;
		if (this.host.clock.now().getTime() - row.started_at.getTime() > (minutes + 5) * 60_000) {
			await longRuns.stop(row.long_ref).catch(() => undefined);
			await finishWith({ ok: false, error: `It ran past its ${minutes} minutes and was stopped.`, logs: [] });
			return;
		}
		await this.host.jobs.dispatch(
			LONG_RUN_POLL_JOB,
			{ ...scope, run: runId },
			{ singletonKey: `long:${runId}`, startAfterSeconds: LONG_RUN_POLL_SECONDS },
		);
	}

	/** The app's automations in words, with their next and last runs (Studio). Builders only. */
	async list(p: Principal & { timeZone?: string }, appRef: string): Promise<FunctionSummary[]> {
		const { app, fns } = await this.db.asMember(p).run(async (tx) => {
			const snap = await this.records.snapshot(tx, p, { app: appRef, draft: true });
			const a = snap.requireApp(appRef);
			return {
				app: a,
				fns: [...snap.functions.values()].filter(
					(f) => a.assets.includes(`function:${f.name}`) || snap.meta.get(`function:${f.name}`)?.scope === a.id,
				),
			};
		});
		if (!isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only the builders of this app can see its code.');
		const recent = await this.runs(p, appRef, undefined, 100);
		const now = this.host.clock.now();
		return fns.map((f) => {
			let next: string | null = null;
			if (f.trigger.kind === 'schedule') {
				try {
					next =
						nextRun(parseCron(f.trigger.cron), now, f.trigger.timeZone ?? p.timeZone ?? 'UTC')?.toISOString() ?? null;
				} catch {
					next = null;
				}
			}
			const last = recent.find((r) => r.function === f.name);
			return {
				name: f.name,
				label: f.label,
				...(f.description ? { description: f.description } : {}),
				when:
					f.trigger.kind === 'schedule'
						? cronWords(f.trigger.cron)
						: f.trigger.kind === 'event'
							? eventWords(f.trigger.events)
							: 'When someone runs it',
				nextRun: next,
				uses: Object.entries(f.capabilities.data ?? {}).map(([name, ops]) => ({ name, ops })),
				...(f.generatedBy ? { generatedBy: f.generatedBy } : {}),
				lastRun: last ?? null,
			};
		});
	}

	/**
	 * Archive an unshared action, workflow, or automation owned by an app and detach it from `app.assets` and
	 * record-type hooks. Refuses while any page, view, component, or data flow still points to it.
	 */
	async remove(
		p: Principal,
		appRef: string,
		name: string,
		opts: WriteOptions = {},
	): Promise<{ function: string; archived: true }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can remove automations.');
		if (!this.definitions) throw new ProblemError('unavailable', 'Definitions service is not configured.');
		const snap = await this.definitions.snapshot(p);
		const app = snap.requireApp(appRef);
		if (!isAppBuilder(p, app)) {
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can remove its automations.');
		}
		const fn = snap.functions.get(name);
		if (!fn || !ownsFunction(snap, app, name)) {
			throw new ProblemError('notFound', `There is no automation '${name}' in '${app.name}'.`);
		}

		// Refuse while any screen, view, or component in this app still points to the action.
		const refs: PathError[] = [];
		const pageNames = new Set([
			...app.assets.filter((a) => a.startsWith('page:')).map((a) => a.slice(5)),
			...app.navigation.flatMap(function collect(item): string[] {
				if (item.kind === 'page') return [item.page];
				if (item.kind === 'group') return item.items.flatMap(collect);
				return [];
			}),
		]);
		for (const pName of pageNames) {
			const page = snap.page(pName);
			if (!page) continue;
			const pageBlocks = page.layout.rows.flatMap((r) =>
				r.cells.flatMap((c) => {
					if (!c.block) return [];
					if (c.block.kind === 'tabs') return c.block.tabs.flatMap((t) => t.blocks.map((x) => x.block));
					if (c.block.kind === 'accordion') return c.block.items.flatMap((it) => it.blocks.map((x) => x.block));
					return [c.block];
				}),
			);
			const usesFn = pageBlocks.some(
				(b) =>
					(b.kind === 'actions' && b.items.some((it) => it.target.kind === 'action' && it.target.action === name)) ||
					(b.kind === 'callout' && b.action?.target.kind === 'action' && b.action.target.action === name),
			);
			if (usesFn) {
				refs.push({
					path: `page:${pName}`,
					code: 'in_use',
					message: `Page '${page.label}' (${pName}) has a button pointing to '${name}'.`,
				});
			}
		}
		const rtSet = appRecordTypes(app);
		for (const vName of snap.storedViews.keys()) {
			const view = snap.view(vName);
			if (!view || !rtSet.has(view.recordType)) continue;
			const usesFn =
				(view.kind === 'list' &&
					(Boolean(view.headerActions?.some((h) => h.action === name)) ||
						Boolean(view.rowActions?.some((a) => 'action' in a && a.action === name)) ||
						Boolean(view.bulkActions?.some((a) => 'action' in a && a.action === name)))) ||
				(view.kind === 'detail' && Boolean(view.header?.actions?.some((a) => 'action' in a && a.action === name)));
			if (usesFn) {
				refs.push({
					path: `view:${vName}`,
					code: 'in_use',
					message: `View '${view.label}' (${vName}) references action '${name}'.`,
				});
			}
		}
		for (const comp of snap.components.values()) {
			const scope = snap.meta.get(`component:${comp.name}`)?.scope;
			if (!app.assets.includes(`component:${comp.name}`) && scope !== app.id) continue;
			const caps = (comp as { capabilities?: { actions?: string[] } }).capabilities;
			if (caps?.actions?.includes(name)) {
				refs.push({
					path: `component:${comp.name}`,
					code: 'in_use',
					message: `Component '${comp.label}' (${comp.name}) declares action '${name}' in its capabilities.`,
				});
			}
		}
		if (refs.length) {
			throw validationProblem(refs, `Remove '${name}' from those screens or components first, then delete it.`);
		}

		await this.definitions.archive(p, 'function', name, opts);
		for (const k of [...this.bundles.keys()]) {
			if (k.startsWith(`${name}:`)) this.bundles.delete(k);
		}
		const fnKey = `function:${name}`;
		for (const a of snap.apps.values()) {
			if (!a.assets.includes(fnKey)) continue;
			await this.definitions.put(
				p,
				'app',
				a.slug,
				{ assets: a.assets.filter((x) => x !== fnKey) },
				{ ...opts, summary: `Removed automation ${name} from ${a.name}` },
			);
		}
		for (const rtName of rtSet) {
			const rt = snap.recordType(rtName);
			if (!rt?.hooks?.some((h) => h.function === name)) continue;
			await this.definitions.put(
				p,
				'recordType',
				rtName,
				{ hooks: rt.hooks.filter((h) => h.function !== name) },
				{ ...opts, summary: `Detached hook ${name} from ${rt.pluralLabel}` },
			);
		}
		return { function: name, archived: true };
	}

	/** Recent runs of an app's functions, newest first. Builders only. */
	async runs(p: Principal, appRef: string, name?: string, limit = 20): Promise<FunctionRun[]> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.records.snapshot(tx, p, { app: appRef, draft: true });
			const app = snap.requireApp(appRef);
			if (!isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only the builders of this app can see its runs.');
			let q = tx
				.selectFrom('function_runs')
				.selectAll()
				.where('app_id', '=', app.id)
				.orderBy('started_at', 'desc')
				.limit(Math.min(limit, 100));
			if (name) q = q.where('function_name', '=', name);
			return (await q.execute()).map((r) => ({
				id: r.id,
				function: r.function_name,
				trigger: r.trigger,
				draft: r.draft,
				version: r.version_number,
				status: r.status,
				startedBy: r.started_by,
				startedAt: new Date(r.started_at).toISOString(),
				finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
				...(r.output ? { output: (r.output as { value: unknown }).value } : {}),
				error: r.error,
				logs: r.logs as unknown[],
				tests: r.tests as unknown[] | null,
			}));
		});
	}

	// ---------------------------------------------------------------------------------------------
	// Schedules
	// ---------------------------------------------------------------------------------------------

	/** Every minute: queue each live version's schedules that are due now, one waiting run per function at most. */
	async tick(now: Date): Promise<number> {
		const due = await this.db.systemRead('function-schedules').run(async (tx) => {
			const rows = await tx
				.selectFrom('app_live')
				.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'app_live.workspace_id')
						.onRef('definitions.id', '=', 'app_live.app_id'),
				)
				.innerJoin('workspaces', 'workspaces.id', 'app_versions.workspace_id')
				.select([
					'app_versions.workspace_id as ws',
					'app_versions.app as app',
					'app_versions.local as local',
					'workspaces.time_zone as tz',
				])
				.where('definitions.archived_at', 'is', null)
				.execute();
			const out: { workspaceId: string; app: string; fn: string }[] = [];
			for (const r of rows) {
				const app = r.app as unknown as AppDef;
				for (const d of r.local as { kind: string; body: Record<string, unknown> }[]) {
					if (d.kind !== 'function') continue;
					const fn = d.body as unknown as FunctionDef;
					if (fn.trigger.kind !== 'schedule') continue;
					try {
						if (cronMatches(parseCron(fn.trigger.cron), now, fn.trigger.timeZone ?? r.tz))
							out.push({ workspaceId: r.ws, app: app.slug, fn: fn.name });
					} catch {
						// An invalid schedule never publishes; skip it if one slipped through.
					}
				}
			}
			return out;
		});
		for (const d of due)
			await this.host.jobs.dispatch(
				FUNCTIONS_RUN_JOB,
				{ ...d, environment: 'production' },
				{ singletonKey: `fn:${d.workspaceId}:${d.app}:${d.fn}` },
			);
		return due.length;
	}

	/** Run one scheduled function of an app's live version, as the app. */
	async runScheduled(
		workspaceId: string,
		environment: string,
		appSlug: string,
		name: string,
	): Promise<FunctionRun | null> {
		const found = await this.db.systemRead('function-schedule-run').run(async (tx) => {
			const app = await tx
				.selectFrom('definitions')
				.select(['id'])
				.where('workspace_id', '=', workspaceId)
				.where('kind', '=', 'app')
				.where('name', '=', appSlug)
				.where('archived_at', 'is', null)
				.executeTakeFirst();
			if (!app) return null;
			const live = await this.versions.liveRow(tx, app.id);
			if (!live) return null;
			const fn = (live.local as { kind: string; name: string; body: Record<string, unknown> }[]).find(
				(d) => d.kind === 'function' && d.name === name,
			);
			const ws = await tx.selectFrom('workspaces').select('time_zone').where('id', '=', workspaceId).executeTakeFirst();
			return fn
				? {
						app: live.app as unknown as AppDef,
						fn: fn.body as unknown as FunctionDef,
						version: live.number,
						timeZone: ws?.time_zone ?? 'UTC',
					}
				: null;
		});
		if (!found) return null;
		return this.execute({ workspaceId, environment, timeZone: found.timeZone }, found.app, found.fn, {
			trigger: 'schedule',
			draft: false,
			version: found.version,
			startedBy: 'Schedule',
		});
	}
}

/** An action's input, checked and typed across all 18 Sharable field types: unknown keys go, required ones must be there. */
function checkInputs(
	inputs: ActionInput[],
	raw: Record<string, unknown>,
	record?: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const errors: PathError[] = [];
	for (const i of inputs) {
		if (i.visibleWhen && !evalScreenCondition(i.visibleWhen, raw, record)) continue;
		const isReq = Boolean(i.required || (i.requiredWhen && evalScreenCondition(i.requiredWhen, raw, record)));
		const v = raw[i.name];
		const isEmpty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
		if (isEmpty) {
			if (isReq) errors.push({ path: i.name, code: 'required', message: `'${i.label}' is required.` });
			continue;
		}
		const fail = (message: string) => {
			errors.push({ path: i.name, code: 'invalid', message });
		};
		switch (i.type) {
			case 'select': {
				const s = String(v);
				if (i.options?.length && !i.options.includes(s)) {
					fail(`'${i.label}' must be one of: ${i.options.join(', ')}.`);
				} else {
					out[i.name] = s;
				}
				break;
			}
			case 'multiSelect': {
				const arr = Array.isArray(v) ? v.map(String) : [String(v)];
				const bad = i.options?.length ? arr.filter((x) => !i.options?.includes(x)) : [];
				if (bad.length) fail(`'${i.label}' has invalid choice(s): ${bad.join(', ')}.`);
				else out[i.name] = arr;
				break;
			}
			case 'reference': {
				const many = i.reference?.cardinality === 'many';
				const idOf = (item: unknown): string | undefined => {
					if (typeof item === 'string' && item.trim()) return item.trim();
					if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
						return (item as { id: string }).id.trim() || undefined;
					}
					return undefined;
				};
				if (many) {
					const items = (Array.isArray(v) ? v : [v]).map(idOf);
					if (items.some((x) => !x)) fail(`'${i.label}' must contain valid record links.`);
					else out[i.name] = items as string[];
				} else {
					const id = idOf(v);
					if (!id) fail(`'${i.label}' must be a valid record link.`);
					else out[i.name] = id;
				}
				break;
			}
			case 'number':
			case 'currency':
			case 'percent': {
				const n = typeof v === 'number' ? v : Number(v);
				if (!Number.isFinite(n)) fail(`'${i.label}' must be a valid number.`);
				else out[i.name] = n;
				break;
			}
			case 'boolean': {
				if (typeof v === 'boolean') out[i.name] = v;
				else if (v === 'true' || v === 'false') out[i.name] = v === 'true';
				else fail(`'${i.label}' isn't a valid yes or no.`);
				break;
			}
			case 'richText': {
				if (typeof v === 'string') out[i.name] = v;
				else if (v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string') out[i.name] = v;
				else fail(`'${i.label}' must be text.`);
				break;
			}
			case 'json': {
				if (typeof v === 'string') {
					try {
						out[i.name] = JSON.parse(v);
					} catch {
						fail(`'${i.label}' must be valid JSON.`);
					}
				} else {
					out[i.name] = v;
				}
				break;
			}
			case 'file': {
				if (typeof v === 'string' || (typeof v === 'object' && v !== null)) out[i.name] = v;
				else fail(`'${i.label}' must be a file.`);
				break;
			}
			case 'datetime':
			case 'time':
			case 'phone': {
				out[i.name] = String(v).trim();
				break;
			}
			default: {
				const typed = coerceCell(
					typeof v === 'string' ? v : JSON.stringify(v),
					i.type === 'longText' ? 'text' : i.type,
				);
				if (typed === undefined) {
					fail(`'${i.label}' isn't a valid ${i.type}.`);
				} else {
					out[i.name] = typed;
				}
			}
		}
	}
	if (errors.length) throw validationProblem(errors);
	return out;
}

const EVENT_WORDS: Record<string, string> = {
	'record.created': 'a record is added',
	'record.updated': 'a record changes',
	'record.deleted': 'a record is deleted',
	'run.completed': 'an automation finishes',
	'version.published': 'the app is published',
};

/** "When a record is added or a record changes" */
export function eventWords(events: string[]): string {
	const words = events.map((e) => EVENT_WORDS[e] ?? e);
	return `When ${words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0]}`;
}
