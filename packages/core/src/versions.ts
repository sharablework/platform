/**
 * Versions and shared assets (§8.4, §8.7–§8.11).
 *
 * - Definitions are drafts. Publishing an app writes an immutable **app version**: the app, its app-local
 *   definitions, and a **lock** with the exact version of every shared asset it reaches.
 * - Shared assets (`scope: 'workspace'`) get **asset versions**, classified patch/minor/major by `classifyChange`.
 *   Publishing an app also versions the shared assets it changed that the publisher may edit.
 * - Other apps stay on their pins. Compatible versions update them automatically when their `updates` setting
 *   allows; breaking ones send an **upgrade notice** with the computed impact on that app. Automatic updates run as
 *   a job, a minute after the publish, so several assets published together give one app version.
 * - The runtime, Data API and MCP serve the live version; builders preview the draft.
 *
 * Nothing but technical errors stops a publish (§8.4).
 */
import { createHash } from 'node:crypto';
import type { Db, Tx } from '@sharablework/database';
import {
	type AppDef,
	bump,
	type ChangeItem,
	type ComponentDef,
	canBuild,
	caret,
	classifyChange,
	compareVersions,
	type DefinitionKind,
	type FunctionDef,
	idToName,
	isRange,
	isVersion,
	type Level,
	levelWords,
	majorOf,
	mapQueryFields,
	mapRecordTypeFields,
	mapViewFields,
	newId,
	type Origin,
	type PathError,
	type PipelineDef,
	type Principal,
	ProblemError,
	principalRef,
	type QueryDef,
	type RecordTypeDef,
	resolveLock,
	satisfies,
	scaffoldViews,
	type TableDef,
	type ViewDef,
	validateApp,
	validateComponent,
	validateFunction,
	validatePipeline,
	validateQuery,
	validateRecordType,
	validateTable,
	validateView,
	validationProblem,
} from '@sharablework/metadata';
import type { JobsPort } from '@sharablework/platform';
import { audit } from './audit.ts';
import { assetStatus } from './collaboration.ts';
import {
	type AppContract,
	appContract,
	type ContractChange,
	type ContractLevel,
	contractChange,
	contractMajor,
	nextContractVersion,
} from './contract.ts';
import { canEditAsset, type DefinitionsService, notAssetEditor } from './definitions.ts';
import { evaluateApp, sharedPages } from './governance.ts';
import {
	type AssetKey,
	appGraph,
	assetKey,
	dependenciesOf,
	parseAssetRef,
	sharedClosure,
	sortByKind,
} from './graph.ts';
import { isAppBuilder } from './records/access.ts';
import { Snapshot, type StoredDefinition } from './snapshot.ts';

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export interface LockEntry {
	id: string;
	kind: DefinitionKind;
	version: string;
	hash: string;
}
export type Lock = Record<string, LockEntry>;

export interface AppVersionRow {
	workspace_id?: string;
	id: string;
	app_id: string;
	number: number;
	created_at: Date;
	created_by: string;
	note: string | null;
	app: Record<string, unknown>;
	local: { kind: string; name: string; id: string; body: Record<string, unknown> }[];
	lock: Lock;
	snapshot_hash: string;
	impact: Record<string, unknown>;
	audiences: Record<string, unknown>;
	contract?: { promise: AppContract; change: ContractChange } | null;
	contract_version?: string | null;
}

/** How long a replaced contract major is still served (§14.3), and the longest the owner may extend it to. */
export const CONTRACT_GRACE_DAYS = 90;
export const CONTRACT_MAX_DAYS = 365;

export interface ContractRoute {
	row: AppVersionRow;
	version: string;
	/** Set when this is the previous major: the replacement's start, and when it stops being served. */
	deprecatedAt?: Date;
	sunsetAt?: Date;
	current: string;
}

export interface AssetVersionSummary {
	asset: string;
	label: string;
	from?: string;
	version: string;
	level: Level;
	words: string;
	items: ChangeItem[];
}

export type DependentOutcome =
	| 'unaffected'
	| 'auto-updates'
	| 'auto-update-fails'
	| 'upgrade-notice'
	| 'update-available';

export interface DependentImpact {
	app: string;
	appName: string;
	asset: string;
	from: string;
	to: string;
	outcome: DependentOutcome;
	/** Plain-language summary of what happens to that app. */
	summary: string;
	broken: { path: string; reason: string }[];
}

export interface PublishOptions {
	note?: string;
	origin?: Origin;
	host?: string;
	model?: string;
}

export interface PublishResult {
	app: string;
	version: { id: string; number: number };
	note: string | null;
	lock: Lock;
	assetVersions: AssetVersionSummary[];
	conflicts: { asset: string; ranges: { from: string; range: string }[]; kept?: string }[];
	impact: DependentImpact[];
	audiences: Record<string, { requested: string; effective: string; reasons: string[]; suggestions: string[] }>;
	/** Test results of the app's code, by automation (§9.8): failures are warnings, never a stop. */
	tests?: { function: string; tests: { name: string; ok: boolean; error?: string }[] }[];
	/** The app's contract for programs that call it (§14.3): its new version and what changed. */
	contract?: { version: string; level: ContractLevel; breaking: string[]; added: string[]; previousUntil?: string };
}

/** Checks an app's code before publish (§9.8): errors stop it, test results come back as warnings. */
export type CodeChecker = (
	p: Principal,
	snap: Snapshot,
	app: AppDef,
) => Promise<{ errors: PathError[]; tests: NonNullable<PublishResult['tests']> }>;

export interface UpgradeNotice {
	id: string;
	kind: 'breaking' | 'update-available' | 'deprecated' | 'source_drift';
	app: string;
	asset: string;
	from: string;
	to: string;
	changes: ChangeItem[];
	impactOnConsumer: { broken: { path: string; reason: string }[]; noImpact: boolean };
	suggestedFixes: string[];
	status: 'open' | 'upgraded' | 'dismissed' | 'superseded';
	createdAt: string;
}

export interface UpgradePlan {
	notice: string;
	app: string;
	asset: string;
	range: string;
	edits: { asset: string; description: string }[];
	remaining: PathError[];
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function stable(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
	if (v && typeof v === 'object') {
		return `{${Object.keys(v)
			.filter((k) => (v as Record<string, unknown>)[k] !== undefined)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
			.join(',')}}`;
	}
	return JSON.stringify(v);
}

export function contentHash(v: unknown): string {
	return createHash('sha256').update(stable(v)).digest('hex').slice(0, 32);
}

export function splitKey(key: string): { kind: DefinitionKind; name: string } {
	const i = key.indexOf(':');
	return { kind: key.slice(0, i) as DefinitionKind, name: key.slice(i + 1) };
}

/** Authored form of a stored body, using the field names of `snap`'s tables. */
export function authoredOf(
	snap: Snapshot,
	kind: DefinitionKind,
	body: Record<string, unknown>,
): Record<string, unknown> {
	if (kind === 'recordType') {
		const rt = body as unknown as RecordTypeDef;
		const t = snap.tables.get(rt.table);
		return (t ? mapRecordTypeFields(rt, idToName(t)) : rt) as never;
	}
	if (kind === 'view') {
		const v = body as unknown as ViewDef;
		const t = snap.tableOfRecordType(v.recordType);
		return (t ? mapViewFields(v, idToName(t), (rt) => snap.fieldMap(rt, 'toName')) : v) as never;
	}
	if (kind === 'query') {
		const q = body as unknown as QueryDef;
		const t = snap.tableOfRecordType(q.recordType);
		return (t ? mapQueryFields(q, idToName(t)) : q) as never;
	}
	return body;
}

export const PIPELINE_SHARE_MODES = ['output', 'flow', 'full'] as const;
export type PipelineShareMode = (typeof PIPELINE_SHARE_MODES)[number];
export type PipelineShareStatus = 'private' | PipelineShareMode;

export const UNSHARE_MODES = ['private', 'output', 'flow'] as const;
export type UnshareMode = (typeof UNSHARE_MODES)[number];

export interface UnshareBlocker {
	kind: 'app' | 'asset' | 'org';
	ref: string;
	label: string;
	reason: string;
	/** For app blockers: whether the app references the asset in its draft, live version, or both. */
	where?: 'draft' | 'live' | 'both';
}

export interface UnsharePlan {
	asset: string;
	canUnshare: boolean;
	mode?: UnshareMode;
	/** Assets that will be unshared together atomically. */
	bundle: string[];
	/** Single owning app receiving private ownership, or null when unsharing to standalone (`scope = null`). */
	targetApp: { slug: string; name: string } | null;
	/** Dependencies blocking unsharing (empty when `canUnshare` is true). */
	blockers: UnshareBlocker[];
	/** All unarchived apps currently referencing the asset (draft or live). */
	dependentApps: { slug: string; name: string; where: 'draft' | 'live' | 'both' }[];
}

export interface UnshareResult {
	unshared: string[];
	targetApp: { slug: string; name: string } | null;
	mode?: UnshareMode;
}

const SHARE_STATUS_RANK: Record<PipelineShareStatus, number> = {
	private: 0,
	output: 1,
	flow: 2,
	full: 3,
};

/**
 * Current Library sharing state of a data flow:
 * - `private`: neither the flow nor its output table is shared
 * - `output`: only the output table / data type is shared
 * - `flow`: the data flow and its output are shared, while raw source tables stay private
 * - `full`: source tables, data flow, and output are all shared in the Library
 */
export function pipelineShareStatus(snap: Snapshot, name: string): PipelineShareStatus {
	const pl = snap.pipelines.get(name);
	if (!pl) return 'private';
	const flowShared = snap.meta.get(`pipeline:${name}`)?.scope === 'workspace';
	const outputShared =
		snap.meta.get(`table:${pl.output}`)?.scope === 'workspace' ||
		snap.meta.get(`recordType:${pl.output}`)?.scope === 'workspace';
	const allSourcesShared =
		pl.sources.length > 0 && pl.sources.every((s) => snap.meta.get(`table:${s.table}`)?.scope === 'workspace');
	if (flowShared && outputShared && allSourcesShared) return 'full';
	if (flowShared && outputShared) return 'flow';
	if (outputShared) return 'output';
	return 'private';
}

function validateIn(snap: Snapshot, key: string, fallback?: Snapshot): PathError[] {
	const { kind, name } = splitKey(key);
	const def = snap.authored(kind, name);
	if (!def) return [{ path: key, code: 'missing', message: `'${name}' is missing.` }];
	let errors: PathError[] = [];
	switch (kind) {
		case 'table':
			errors = validateTable(def as TableDef, snap);
			break;
		case 'recordType':
			errors = validateRecordType(def as RecordTypeDef, snap);
			break;
		case 'view':
			errors = validateView(def as ViewDef, snap);
			break;
		case 'query':
			errors = validateQuery(def as never, snap);
			break;
		case 'app':
			errors = validateApp(def as AppDef, snap);
			break;
		case 'function':
			errors = validateFunction(def as FunctionDef, snap);
			break;
		case 'pipeline': {
			// A shared data flow shared in 'flow' mode keeps its raw source tables private to its owning app,
			// so fall back to the workspace draft snapshot when resolving source tables during consumer builds.
			const ctx = fallback
				? {
						table: (n: string) => snap.table(n) ?? fallback.table(n),
						functions: snap.functions,
						pipelines: snap.pipelines,
					}
				: snap;
			errors = validatePipeline(def as PipelineDef, ctx);
			break;
		}
		case 'component':
			errors = validateComponent(def as ComponentDef);
			break;
		default:
			errors = [];
	}
	return errors.map((e) => ({ ...e, path: `${key}${e.path && e.path !== '(root)' ? `.${e.path}` : ''}` }));
}

const KIND_WORDS: Record<string, string> = {
	table: 'table',
	recordType: 'data type',
	view: 'view',
	query: 'summary',
	page: 'page',
	function: 'automation',
	component: 'display',
	pipeline: 'data flow',
	connector: 'connector',
	app: 'app',
};

/** Does a compatible change widen what AI can reach (§8.10)? Those never apply automatically. */
function widensAi(items: ChangeItem[]): boolean {
	return items.some((i) => i.reason === 'Exposed to AI');
}

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------

export class VersionsService {
	/** Version snapshots are immutable: cache them by version id. */
	private readonly cache = new Map<string, Snapshot>();

	constructor(
		private readonly db: Db,
		private readonly definitions: DefinitionsService,
		private readonly jobs?: JobsPort,
	) {}

	private checkCode?: CodeChecker;
	private afterPublish: ((p: Principal, app: AppDef, result: PublishResult, opts: PublishOptions) => Promise<void>)[] =
		[];

	/** GitHub sync and outbound events: run after each publish; their failures never affect the publish (§8.6). */
	setAfterPublish(fn: (p: Principal, app: AppDef, result: PublishResult, opts: PublishOptions) => Promise<void>): void {
		this.afterPublish.push(fn);
	}

	/** Set by the functions service, which depends on versions itself. */
	setCodeChecker(check: CodeChecker): void {
		this.checkCode = check;
	}

	/** Drop cached immutable version snapshots (e.g. when an app is deleted). */
	evictVersions(versionIds: readonly string[]): void {
		for (const id of versionIds) this.cache.delete(id);
	}

	// Serving ------------------------------------------------------------------------------------

	async liveRow(tx: Tx, appId: string): Promise<AppVersionRow | undefined> {
		const live = await tx.selectFrom('app_live').select('version_id').where('app_id', '=', appId).executeTakeFirst();
		if (!live) return undefined;
		return (await tx.selectFrom('app_versions').selectAll().where('id', '=', live.version_id).executeTakeFirst()) as
			| AppVersionRow
			| undefined;
	}

	/** The definitions of one app version: the app, its local definitions and its locked shared assets. */
	async versionSnapshot(tx: Tx, row: AppVersionRow): Promise<Snapshot> {
		const hit = this.cache.get(row.id);
		if (hit) return hit;
		const app = row.app as unknown as AppDef;
		const rows: StoredDefinition[] = [
			{
				id: app.id,
				kind: 'app',
				name: app.slug,
				body: row.app,
				revision: row.number,
				updatedAt: row.created_at,
				updatedBy: row.created_by,
			},
			...row.local.map((l) => ({
				id: l.id,
				kind: l.kind as DefinitionKind,
				name: l.name,
				body: l.body,
				revision: row.number,
				updatedAt: row.created_at,
				updatedBy: row.created_by,
				scope: app.id,
			})),
		];
		const entries = Object.entries(row.lock);
		if (entries.length) {
			const versions = await tx
				.selectFrom('asset_versions')
				.select(['definition_id', 'kind', 'name', 'version', 'body', 'published_at'])
				.where((eb) =>
					eb.or(entries.map(([, l]) => eb.and([eb('definition_id', '=', l.id), eb('version', '=', l.version)]))),
				)
				.execute();
			for (const v of versions) {
				rows.push({
					id: v.definition_id,
					kind: v.kind as DefinitionKind,
					name: v.name,
					body: v.body,
					revision: 0,
					updatedAt: new Date(v.published_at),
					updatedBy: '',
					scope: 'workspace',
					version: v.version,
				});
			}
		}
		const snap = new Snapshot(rows);
		if (this.cache.size > 500) this.cache.clear();
		this.cache.set(row.id, snap);
		return snap;
	}

	/**
	 * The snapshot a request runs against. Without an app: the draft (builders, Studio). With an app: its live
	 * version, or the draft when asked for a preview or when the app has never been published.
	 */
	async snapshotFor(
		tx: Tx,
		p: Principal,
		opts: { app?: string; draft?: boolean; contract?: number } = {},
	): Promise<Snapshot> {
		if (!opts.app) return Snapshot.load(tx);
		const appRow = await tx
			.selectFrom('definitions')
			.select(['id', 'body'])
			.where('kind', '=', 'app')
			.where('archived_at', 'is', null)
			.where((eb) => eb.or([eb('name', '=', opts.app as string), eb('id', '=', opts.app as string)]))
			.executeTakeFirst();
		if (!appRow) throw new ProblemError('notFound', `There is no app '${opts.app}'.`);
		if (opts.draft) {
			if (!isAppBuilder(p, appRow.body as unknown as AppDef))
				throw new ProblemError('notFound', `There is no app '${opts.app}'.`);
			return Snapshot.load(tx);
		}
		// A client on the previous contract major gets that major's last version (§14.3).
		if (opts.contract !== undefined) {
			const route = await this.contractRoute(tx, appRow.id, opts.contract);
			if (route) return this.versionSnapshot(tx, route.row);
		}
		const live = await this.liveRow(tx, appRow.id);
		return live ? this.versionSnapshot(tx, live) : Snapshot.load(tx);
	}

	/**
	 * Every check publish runs, and the app's code with its tests (§10.6 `run_checks`): definition errors and code
	 * errors stop a publish; failing or missing tests are warnings.
	 */
	async runChecks(
		p: Principal,
		appRef: string,
	): Promise<{
		ok: boolean;
		errors: PathError[];
		tests: NonNullable<PublishResult['tests']>;
		warnings: string[];
	}> {
		const defs = await this.validateDraft(p, appRef);
		const draft = await this.db.asMember(p).run((tx) => Snapshot.load(tx));
		const app = draft.requireApp(appRef);
		const code =
			this.checkCode && isAppBuilder(p, app) ? await this.checkCode(p, draft, app) : { errors: [], tests: [] };
		const warnings: string[] = [];
		for (const t of code.tests)
			for (const x of t.tests)
				if (!x.ok) warnings.push(`${t.function}: the test '${x.name}' fails: ${x.error ?? ''}`.trim());
		for (const [name, fn] of draft.functions) {
			const scope = draft.meta.get(`function:${name}`)?.scope;
			if ((app.assets.includes(`function:${name}`) || scope === app.id) && !fn.test)
				warnings.push(`${name} has no test.`);
		}
		const errors = [...defs.errors, ...code.errors];
		return { ok: errors.length === 0, errors, tests: code.tests, warnings };
	}

	// Publish -------------------------------------------------------------------------------------

	async publish(p: Principal, appRef: string, opts: PublishOptions = {}): Promise<PublishResult> {
		const queued: string[] = [];
		// The app's code first, outside the publish transaction: a build and a first deploy take a while.
		let tests: PublishResult['tests'];
		if (this.checkCode) {
			const draft = await this.db.asMember(p).run((tx) => Snapshot.load(tx));
			const app = draft.requireApp(appRef);
			if (isAppBuilder(p, app)) {
				const code = await this.checkCode(p, draft, app);
				if (code.errors.length)
					throw validationProblem(
						code.errors,
						`${code.errors.length} problem${code.errors.length > 1 ? 's' : ''} in the app’s code stop publishing.`,
					);
				if (code.tests.length) tests = code.tests;
			}
		}
		const result = await this.db.writeAs(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const app = draft.requireApp(appRef);
			if (!isAppBuilder(p, app))
				throw new ProblemError('forbidden', 'Only the owner and editors of this app can publish it.');
			const live = await this.liveRow(tx, app.id);
			const built = await this.build(tx, p, draft, app, live);
			const number = await this.nextNumber(tx, app.id);
			const note = opts.note ?? this.defaultNote(built.assetVersions, live === undefined);
			// Commit: asset versions first, then the app version, then make it live.
			for (const prep of built.prepared) await this.commitAssetVersion(tx, p, prep, opts);
			await this.stampLocal(tx, app, built.local, p);
			if (JSON.stringify(built.app.uses) !== JSON.stringify(app.uses)) await this.writeAppUses(tx, p, built.app, opts);
			const versionId = await this.writeVersion(tx, {
				app: built.app,
				number,
				createdBy: principalRef(p),
				note,
				local: built.localRows,
				lock: built.lock,
				audiences: built.audiences,
			});
			await this.activate(tx, app.id, versionId, principalRef(p));
			await this.resolveNotices(tx, app.id, built.lock);
			const impact = await this.propagate(tx, p, draft, built.prepared, app.id, queued);
			await audit(tx, p, {
				action: 'app.publish',
				targetKind: 'app',
				targetId: app.id,
				detail: {
					number,
					note,
					assets: built.assetVersions.map((a) => `${a.asset}@${a.version}`),
					origin: opts.origin ?? 'studio',
					host: opts.host,
					model: opts.model,
				},
			});
			return {
				app: app.slug,
				version: { id: versionId, number },
				note,
				lock: built.lock,
				assetVersions: built.assetVersions,
				conflicts: built.conflicts,
				impact: impact.map((i) => ({ ...i })),
				audiences: built.audiences,
				...(tests ? { tests } : {}),
				contract: await this.contractSummary(tx, versionId),
			};
		});
		await this.queueAutoUpdates(p, queued);
		await this.announcePublished();
		if (this.afterPublish.length) {
			const app = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).requireApp(appRef));
			for (const fn of this.afterPublish)
				await fn(p, app, result, opts).catch((e) => console.error('After publish', e));
		}
		return result;
	}

	/** Check the draft as publish would, without writing anything (`validate_app`). */
	async validateDraft(
		p: Principal,
		appRef: string,
	): Promise<{ ok: boolean; errors: PathError[]; lock?: Lock; assetVersions?: AssetVersionSummary[] }> {
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const app = draft.requireApp(appRef);
			try {
				const built = await this.build(tx, p, draft, app, await this.liveRow(tx, app.id));
				return { ok: true, errors: [], lock: built.lock, assetVersions: built.assetVersions };
			} catch (e) {
				if (e instanceof ProblemError && e.problem.errors) return { ok: false, errors: e.problem.errors };
				throw e;
			}
		});
	}

	private defaultNote(assets: AssetVersionSummary[], first: boolean): string {
		if (first) return 'First version';
		if (!assets.length) return 'Published changes';
		return assets.map((a) => `${a.label} ${a.from ?? 'new'} → ${a.version}`).join(', ');
	}

	private async nextNumber(tx: Tx, appId: string): Promise<number> {
		const r = await tx
			.selectFrom('app_versions')
			.select((eb) => eb.fn.max('number').as('n'))
			.where('app_id', '=', appId)
			.executeTakeFirst();
		return Number(r?.n ?? 0) + 1;
	}

	private async loadAssetVersions(tx: Tx, ids: string[]) {
		if (!ids.length) return [];
		return tx
			.selectFrom('asset_versions')
			.select(['definition_id', 'kind', 'name', 'version', 'body', 'snapshot_hash', 'dependencies', 'change'])
			.where('definition_id', 'in', ids)
			.execute();
	}

	/**
	 * Steps 1–3 and 5 of publish: prepare changed shared assets, resolve the lock, validate against it, evaluate
	 * the audience. Throws a validation problem listing every technical error.
	 */
	private async build(tx: Tx, p: Principal, draft: Snapshot, appIn: AppDef, live: AppVersionRow | undefined) {
		const app: AppDef = structuredClone(appIn);
		const graph = appGraph(draft, app);
		const errors: PathError[] = [];
		for (const m of graph.missing)
			errors.push({ path: m, code: 'missing', message: `The app uses '${splitKey(m).name}', which doesn't exist.` });
		for (const f of graph.foreign) {
			errors.push({
				path: f.key,
				code: 'not_shared',
				message: `'${splitKey(f.key).name}' belongs to another app. Share it first, then use it here.`,
			});
		}
		for (const [i, u] of app.uses.entries()) {
			if (!isRange(u.range))
				errors.push({
					path: `uses.${i}.range`,
					code: 'invalid_range',
					message: `'${u.range}' is not a version range.`,
				});
		}
		if (errors.length)
			throw validationProblem(errors, `${errors.length} problem${errors.length > 1 ? 's' : ''} stop publishing.`);

		// Every shared asset the app reaches directly is listed in `uses` (with a range on its latest major).
		const usesKeys = new Map(app.uses.map((u) => [parseAssetRef(u.asset).key, u]));
		for (const key of graph.shared) {
			if (usesKeys.has(key)) continue;
			const m = draft.meta.get(key);
			const use = { asset: key, range: m?.latest ? caret(m.latest) : '^1' };
			app.uses.push(use);
			usesKeys.set(key, use);
		}
		const allShared = sortByKind(sharedClosure(draft, [...usesKeys.keys()]));
		const ids = allShared.map((k) => draft.meta.get(k)?.id).filter((x): x is string => Boolean(x));
		const existing = await this.loadAssetVersions(tx, ids);
		const byId = new Map<string, typeof existing>();
		for (const v of existing) byId.set(v.definition_id, [...(byId.get(v.definition_id) ?? []), v]);

		// 1. Prepare the shared assets whose drafts changed and that the publisher may edit.
		const prepared: PreparedVersion[] = [];
		const chosenVersion = new Map<string, string>(); // key → version deps should use
		for (const key of allShared) {
			const m = draft.meta.get(key);
			if (!m) continue;
			const versions = byId.get(m.id) ?? [];
			const latest = versions.find((v) => v.version === m.latest);
			const draftHash = contentHash(m.body);
			if (latest && latest.snapshot_hash === draftHash) {
				chosenVersion.set(key, latest.version);
				continue;
			}
			if (latest && !canEditAsset(p, m)) {
				chosenVersion.set(key, latest.version);
				continue;
			}
			const { kind, name } = splitKey(key);
			const before = latest ? authoredOf(draft, kind, latest.body) : undefined;
			const after = authoredOf(draft, kind, m.body);
			const c = classifyChange(kind as never, before, after);
			if (c.level === 'none' && latest) {
				chosenVersion.set(key, latest.version);
				continue;
			}
			const level = c.level === 'none' ? 'major' : c.level;
			const version = bump(latest?.version, latest ? level : 'major');
			chosenVersion.set(key, version);
			prepared.push({
				key,
				id: m.id,
				kind,
				name,
				version,
				from: latest?.version,
				body: m.body,
				hash: draftHash,
				level,
				items: c.items,
				dependencies: [],
			});
		}
		for (const prep of prepared) {
			prep.dependencies = dependenciesOf(draft, prep.kind, prep.name)
				.filter((d) => draft.meta.get(d)?.scope === 'workspace')
				.map((d) => ({ asset: d, range: caret(chosenVersion.get(d) ?? draft.meta.get(d)?.latest ?? '1.0.0') }));
		}
		// The app's own range follows a breaking version it publishes itself.
		for (const u of app.uses) {
			const key = parseAssetRef(u.asset).key;
			const prep = prepared.find((x) => x.key === key);
			if (prep && !satisfies(prep.version, u.range)) u.range = caret(prep.version);
		}

		// 2. Resolve the lock.
		const versionsInput: Record<string, { version: string; dependencies: { asset: string; range: string }[] }[]> = {};
		for (const key of allShared) {
			const m = draft.meta.get(key);
			if (!m) continue;
			versionsInput[key] = (byId.get(m.id) ?? []).map((v) => ({ version: v.version, dependencies: v.dependencies }));
		}
		for (const prep of prepared)
			versionsInput[prep.key] = [
				...(versionsInput[prep.key] ?? []),
				{ version: prep.version, dependencies: prep.dependencies },
			];
		const previous = live ? Object.fromEntries(Object.entries(live.lock).map(([k, l]) => [k, l.version])) : undefined;
		const resolved = resolveLock({
			uses: app.uses.map((u) => ({ asset: parseAssetRef(u.asset).key, range: u.range })),
			versions: versionsInput,
			previous,
		});
		const unresolved = resolved.conflicts.filter((c) => !c.kept);
		if (unresolved.length) {
			throw validationProblem(
				unresolved.map((c) => ({
					path: c.asset,
					code: 'unresolved',
					message: `No version of '${splitKey(c.asset).name}' satisfies ${c.ranges.map((r) => `${r.range} (from ${r.from})`).join(' and ')}.`,
				})),
			);
		}
		const lock: Lock = {};
		const lockBodies: StoredDefinition[] = [];
		for (const [key, version] of Object.entries(resolved.lock)) {
			const m = draft.meta.get(key);
			if (!m) continue;
			const prep = prepared.find((x) => x.key === key && x.version === version);
			const row = (byId.get(m.id) ?? []).find((v) => v.version === version);
			const body = prep ? prep.body : row?.body;
			if (!body) continue;
			lock[key] = {
				id: m.id,
				kind: m.kind,
				version,
				hash: prep ? prep.hash : (row?.snapshot_hash ?? contentHash(body)),
			};
			lockBodies.push({ ...m, body, scope: 'workspace', version });
		}

		// 3. Validate everything against the locked versions.
		const localRows = graph.local.map((k) => {
			const m = draft.meta.get(k) as StoredDefinition;
			return { kind: m.kind, name: m.name, id: m.id, body: m.body };
		});
		const appRow: StoredDefinition = {
			id: app.id,
			kind: 'app',
			name: app.slug,
			body: app as unknown as Record<string, unknown>,
			revision: 0,
			updatedAt: new Date(),
			updatedBy: '',
		};
		const snap = new Snapshot([
			appRow,
			...localRows.map((l) => ({
				...l,
				kind: l.kind as DefinitionKind,
				revision: 0,
				updatedAt: new Date(),
				updatedBy: '',
			})),
			...lockBodies,
		]);
		const verrs: PathError[] = [];
		for (const key of sortByKind([...graph.local, ...(Object.keys(lock) as AssetKey[])]))
			verrs.push(...validateIn(snap, key, draft));
		verrs.push(...validateIn(snap, assetKey('app', app.slug), draft));
		if (verrs.length)
			throw validationProblem(verrs, `${verrs.length} problem${verrs.length > 1 ? 's' : ''} stop publishing.`);

		// 5. Audience (§12.4): each surface's requested audience, narrowed by the data it shows. Never blocks.
		const evaluated = evaluateApp(await snap.withPolicies(tx, p.workspaceId), app);
		const audiences: Record<
			string,
			{ requested: string; effective: string; reasons: string[]; suggestions: string[] }
		> = Object.fromEntries(
			Object.entries(evaluated).map(([surface, r]) => [
				surface,
				{ requested: r.requested, effective: r.effective, reasons: r.reasons, suggestions: r.suggestions },
			]),
		);
		// Public forms are write-only surfaces: their audience stands (§12.4).
		for (const pg of sharedPages(snap, app))
			audiences[`page:${pg.name}`] = {
				requested: pg.audience.kind,
				effective: pg.audience.kind,
				reasons: ['It only collects: its forms add records and show nothing back.'],
				suggestions: [],
			};

		const assetVersions = prepared.map((x) => ({
			asset: x.key,
			label: `${KIND_WORDS[x.kind]} ${x.name}`,
			from: x.from,
			version: x.version,
			level: x.level,
			words: levelWords(x.level),
			items: x.items,
		}));
		return {
			app,
			prepared,
			lock,
			local: graph.local,
			localRows,
			conflicts: resolved.conflicts,
			assetVersions,
			audiences,
			snap,
		};
	}

	/** Told when an asset version is published here (the organisation library sends it on); set by core. */
	onAssetPublished?: (workspaceId: string, definitionId: string, version: string) => Promise<void>;
	private publishedNow: { workspaceId: string; id: string; version: string }[] = [];

	/**
	 * Bring versions of assets another workspace owns (the organisation library) into this workspace: each becomes a
	 * read-only shared asset here (same id, same version numbers), and apps here that use them are updated or told,
	 * as for a publish here (§8.10). Returns the impact on apps here.
	 */
	async applyExternalVersions(
		p: Principal,
		owner: string,
		items: {
			id: string;
			kind: DefinitionKind;
			name: string;
			version: string;
			body: Record<string, unknown>;
			level: Level;
			items: ChangeItem[];
			dependencies: { asset: string; range: string }[];
		}[],
	): Promise<DependentImpact[]> {
		const queued: string[] = [];
		const impact = await this.db.writeAs(p).run(async (tx) => {
			const prepared: PreparedVersion[] = [];
			const who = principalRef(p);
			for (const it of items) {
				const existing = await tx
					.selectFrom('definitions')
					.select(['id', 'revision', 'latest', 'owner'])
					.where('id', '=', it.id)
					.executeTakeFirst();
				if (existing && existing.owner !== owner)
					throw new ProblemError('conflict', `This workspace already has its own ${KIND_WORDS[it.kind]} with that id.`);
				const clash = await tx
					.selectFrom('definitions')
					.select('id')
					.where('kind', '=', it.kind)
					.where('name', '=', it.name)
					.where('archived_at', 'is', null)
					.where('id', '<>', it.id)
					.executeTakeFirst();
				if (clash)
					throw new ProblemError(
						'conflict',
						`This workspace already has a ${KIND_WORDS[it.kind]} called '${it.name}'. Rename yours to bring this one in.`,
					);
				if (existing?.latest === it.version) continue;
				if (existing)
					await tx
						.updateTable('definitions')
						.set({
							body: JSON.stringify(it.body) as never,
							revision: existing.revision + 1,
							updated_by: who,
							updated_at: new Date(),
						})
						.where('id', '=', it.id)
						.execute();
				else
					await tx
						.insertInto('definitions')
						.values({
							workspace_id: p.workspaceId,
							id: it.id,
							kind: it.kind,
							name: it.name,
							app_id: null,
							body: JSON.stringify(it.body) as never,
							revision: 1,
							created_by: who,
							updated_by: who,
							scope: 'workspace',
							owner,
						})
						.execute();
				const prep: PreparedVersion = {
					key: `${it.kind}:${it.name}`,
					id: it.id,
					kind: it.kind,
					name: it.name,
					version: it.version,
					...(existing?.latest ? { from: existing.latest } : {}),
					body: it.body,
					hash: contentHash(it.body),
					level: it.level,
					items: it.items,
					dependencies: it.dependencies,
				};
				await this.commitAssetVersion(tx, p, prep, { origin: 'system' });
				prepared.push(prep);
			}
			this.cache.clear();
			const draft = await Snapshot.load(tx);
			return this.propagate(tx, p, draft, prepared, undefined, queued);
		});
		// Copies from the organisation library are not this workspace's to announce.
		const ids = new Set(items.map((i) => i.id));
		this.publishedNow = this.publishedNow.filter((x) => x.workspaceId !== p.workspaceId || !ids.has(x.id));
		await this.queueAutoUpdates(p, queued);
		return impact;
	}

	/** Send on what was published (after the publish commits). */
	private async announcePublished(): Promise<void> {
		const now = this.publishedNow;
		this.publishedNow = [];
		for (const x of now)
			await this.onAssetPublished?.(x.workspaceId, x.id, x.version).catch((e) => console.error('Asset published', e));
	}

	private async commitAssetVersion(tx: Tx, p: Principal, prep: PreparedVersion, opts: PublishOptions): Promise<void> {
		this.publishedNow.push({ workspaceId: p.workspaceId, id: prep.id, version: prep.version });
		await tx
			.insertInto('asset_versions')
			.values({
				workspace_id: p.workspaceId,
				definition_id: prep.id,
				kind: prep.kind,
				name: prep.name,
				version: prep.version,
				body: JSON.stringify(prep.body) as never,
				snapshot_hash: prep.hash,
				dependencies: JSON.stringify(prep.dependencies) as never,
				change: JSON.stringify({ level: prep.level, items: prep.items }) as never,
				published_by: JSON.stringify({ principal: principalRef(p), host: opts.host, model: opts.model }) as never,
			})
			.execute();
		await tx.updateTable('definitions').set({ latest: prep.version }).where('id', '=', prep.id).execute();
		await audit(tx, p, {
			action: 'asset.publish',
			targetKind: prep.kind,
			targetId: prep.id,
			detail: { version: prep.version, level: prep.level },
		});
	}

	/** Definitions first published inside an app become that app's own (§8.7 "Create"). */
	private async stampLocal(tx: Tx, app: AppDef, local: AssetKey[], p: Principal): Promise<void> {
		for (const key of local) {
			const { kind, name } = splitKey(key);
			await tx
				.updateTable('definitions')
				.set({ scope: app.id, owner: app.owner || p.memberId || null })
				.where('kind', '=', kind)
				.where('name', '=', name)
				.where('archived_at', 'is', null)
				.where('scope', 'is', null)
				.execute();
		}
	}

	private async writeAppUses(
		tx: Tx,
		p: Principal,
		app: AppDef,
		opts: PublishOptions,
		summary = 'Updated the versions this app uses',
	): Promise<void> {
		const row = await tx
			.selectFrom('definitions')
			.select(['id', 'body', 'revision'])
			.where('id', '=', app.id)
			.executeTakeFirstOrThrow();
		const body = { ...(row.body as Record<string, unknown>), uses: app.uses };
		await tx
			.updateTable('definitions')
			.set({ body: JSON.stringify(body) as never, revision: row.revision + 1, updated_by: principalRef(p) })
			.where('id', '=', app.id)
			.execute();
		await tx
			.insertInto('definition_changes')
			.values({
				workspace_id: p.workspaceId,
				id: newId('chg'),
				principal: principalRef(p),
				origin: 'system',
				host: opts.host ?? null,
				model: opts.model ?? null,
				definition_id: app.id,
				kind: 'app',
				name: app.slug,
				summary,
				patch: JSON.stringify([{ op: 'replace', path: '/uses', value: app.uses }]) as never,
				revision: row.revision + 1,
			})
			.execute();
	}

	private async writeVersion(
		tx: Tx,
		v: {
			app: AppDef;
			number: number;
			createdBy: string;
			note: string;
			local: AppVersionRow['local'];
			lock: Lock;
			audiences: unknown;
			impact?: unknown;
		},
	): Promise<string> {
		const id = newId('def');
		const snapshotHash = contentHash({ app: v.app, local: v.local, lock: v.lock });
		await tx
			.insertInto('app_versions')
			.values({
				workspace_id: v.app.id
					? (
							await tx
								.selectFrom('definitions')
								.select('workspace_id')
								.where('id', '=', v.app.id)
								.executeTakeFirstOrThrow()
						).workspace_id
					: '',
				id,
				app_id: v.app.id,
				number: v.number,
				created_by: v.createdBy,
				note: v.note,
				app: JSON.stringify(v.app) as never,
				local: JSON.stringify(v.local) as never,
				lock: JSON.stringify(v.lock) as never,
				snapshot_hash: snapshotHash,
				audiences: JSON.stringify(v.audiences) as never,
				impact: JSON.stringify(v.impact ?? {}) as never,
			})
			.execute();
		await this.stampContract(tx, id);
		return id;
	}

	/**
	 * Work out a new version's contract (§14.3): compare it with the version before, give it a semver, and when its
	 * major goes up, start the previous major's 90 days.
	 */
	private async stampContract(tx: Tx, versionId: string): Promise<void> {
		const row = (await tx
			.selectFrom('app_versions')
			.selectAll()
			.where('id', '=', versionId)
			.executeTakeFirstOrThrow()) as AppVersionRow;
		const snap = await this.versionSnapshot(tx, row);
		const app = [...snap.apps.values()].find((a) => a.id === row.app_id);
		if (!app) return;
		const promise = appContract(snap, app);
		const prev = (await tx
			.selectFrom('app_versions')
			.select(['contract', 'contract_version'])
			.where('app_id', '=', row.app_id)
			.where('number', '<', row.number)
			.where('contract_version', 'is not', null)
			.orderBy('number', 'desc')
			.executeTakeFirst()) as Pick<AppVersionRow, 'contract' | 'contract_version'> | undefined;
		const change = contractChange(prev?.contract?.promise, promise);
		const version = nextContractVersion(prev?.contract_version, change.level);
		await tx
			.updateTable('app_versions')
			.set({ contract: JSON.stringify({ promise, change }), contract_version: version })
			.where('id', '=', versionId)
			.execute();
		const was = contractMajor(prev?.contract_version);
		if (prev && contractMajor(version) > was)
			await tx
				.insertInto('app_contract_sunsets')
				.values({
					workspace_id: row.workspace_id as string,
					app_id: row.app_id,
					major: was,
					sunset_at: new Date(this.now().getTime() + CONTRACT_GRACE_DAYS * 86_400_000),
				})
				.onConflict((oc) => oc.columns(['workspace_id', 'app_id', 'major']).doNothing())
				.execute();
	}

	private async contractSummary(tx: Tx, versionId: string): Promise<PublishResult['contract']> {
		const row = (await tx
			.selectFrom('app_versions')
			.select(['app_id', 'contract', 'contract_version'])
			.where('id', '=', versionId)
			.executeTakeFirst()) as Pick<AppVersionRow, 'app_id' | 'contract' | 'contract_version'> | undefined;
		if (!row?.contract_version || !row.contract) return undefined;
		const { level, breaking, added } = row.contract.change;
		const sunset =
			level === 'major'
				? await tx
						.selectFrom('app_contract_sunsets')
						.select('sunset_at')
						.where('app_id', '=', row.app_id)
						.where('major', '=', contractMajor(row.contract_version) - 1)
						.executeTakeFirst()
				: undefined;
		return {
			version: row.contract_version,
			level,
			breaking,
			added,
			...(sunset ? { previousUntil: sunset.sunset_at.toISOString() } : {}),
		};
	}

	private now(): Date {
		return new Date();
	}

	/**
	 * Which version serves a client asking for a contract major (§14.3): the live version for the current major (or
	 * none asked); the last version of the previous major until its sunset; nothing else.
	 */
	async contractRoute(tx: Tx, appId: string, major?: number): Promise<ContractRoute | undefined> {
		const live = await this.liveRow(tx, appId);
		if (!live) return undefined;
		const current = live.contract_version ?? '1.0.0';
		const liveMajor = contractMajor(current);
		if (major === undefined || major === liveMajor) return { row: live, version: current, current };
		const older = (await tx
			.selectFrom('app_versions')
			.selectAll()
			.where('app_id', '=', appId)
			.where('contract_version', 'is not', null)
			.orderBy('number', 'desc')
			.execute()) as AppVersionRow[];
		const previousMajor = Math.max(
			0,
			...older.map((r) => contractMajor(r.contract_version)).filter((m) => m < liveMajor),
		);
		if (major !== previousMajor || !previousMajor)
			throw new ProblemError(
				'gone',
				`This app's contract is version ${current}. Version ${major} isn't served: send Sharable-Contract: ${liveMajor}.`,
			);
		const row = older.find((r) => contractMajor(r.contract_version) === major) as AppVersionRow;
		const firstOfNext = [...older].reverse().find((r) => contractMajor(r.contract_version) > major);
		const sunset = await tx
			.selectFrom('app_contract_sunsets')
			.select('sunset_at')
			.where('app_id', '=', appId)
			.where('major', '=', major)
			.executeTakeFirst();
		const deprecatedAt = firstOfNext?.created_at ?? live.created_at;
		const sunsetAt = sunset?.sunset_at ?? new Date(deprecatedAt.getTime() + CONTRACT_GRACE_DAYS * 86_400_000);
		if (this.now() > sunsetAt)
			throw new ProblemError(
				'gone',
				`Version ${major} of this app's contract ended on ${sunsetAt.toISOString().slice(0, 10)}. The contract is now ${current}: send Sharable-Contract: ${liveMajor}.`,
			);
		return { row, version: row.contract_version ?? `${major}.0.0`, deprecatedAt, sunsetAt, current };
	}

	/** For the data API's headers: the version a request is served, and whether it is being retired. */
	async contractFor(p: Principal, appRef: string, major?: number): Promise<Omit<ContractRoute, 'row'> | undefined> {
		return this.db.asMember(p).run(async (tx) => {
			const app = await tx
				.selectFrom('definitions')
				.select('id')
				.where('kind', '=', 'app')
				.where('archived_at', 'is', null)
				.where((eb) => eb.or([eb('name', '=', appRef), eb('id', '=', appRef)]))
				.executeTakeFirst();
			if (!app) return undefined;
			const r = await this.contractRoute(tx, app.id, major);
			if (!r) return undefined;
			const { row: _row, ...rest } = r;
			return rest;
		});
	}

	/** The contracts an app serves now (Studio, builders): versions, and the previous major's sunset. */
	async contracts(p: Principal, appRef: string) {
		return this.db.asMember(p).run(async (tx) => {
			const app = (await Snapshot.load(tx)).requireApp(appRef);
			const live = await this.contractRoute(tx, app.id);
			if (!live) return { current: null, previous: null };
			const liveMajor = contractMajor(live.current);
			let previous: { version: string; sunsetAt: string } | null = null;
			try {
				const r = liveMajor > 1 ? await this.contractRoute(tx, app.id, liveMajor - 1) : undefined;
				if (r?.sunsetAt) previous = { version: r.version, sunsetAt: r.sunsetAt.toISOString() };
			} catch {
				previous = null;
			}
			return { current: live.current, previous };
		});
	}

	/** Keep serving the previous major longer (the owner), up to a year after it was replaced. */
	async extendContract(p: Principal, appRef: string, until: Date): Promise<{ sunsetAt: string }> {
		return this.db.writeAs(p).run(async (tx) => {
			const app = (await Snapshot.load(tx)).requireApp(appRef);
			if (app.owner !== p.memberId && !(p.workspaceRole === 'owner' || p.workspaceRole === 'admin'))
				throw new ProblemError('forbidden', "Only the app's owner can keep an old contract longer.");
			const live = await this.contractRoute(tx, app.id);
			const major = contractMajor(live?.current) - 1;
			if (!live || major < 1) throw new ProblemError('notFound', 'There is no earlier contract to keep.');
			const r = await this.contractRoute(tx, app.id, major);
			const latest = new Date((r?.deprecatedAt ?? this.now()).getTime() + CONTRACT_MAX_DAYS * 86_400_000);
			if (until > latest)
				throw new ProblemError(
					'validation',
					`An old contract is served at most a year: until ${latest.toISOString().slice(0, 10)}.`,
				);
			await tx
				.insertInto('app_contract_sunsets')
				.values({
					workspace_id: p.workspaceId,
					app_id: app.id,
					major,
					sunset_at: until,
					extended_by: p.memberId ?? null,
				})
				.onConflict((oc) =>
					oc
						.columns(['workspace_id', 'app_id', 'major'])
						.doUpdateSet({ sunset_at: until, extended_by: p.memberId ?? null }),
				)
				.execute();
			await audit(tx, p, {
				action: 'app.contract.extend',
				targetKind: 'app',
				targetId: app.id,
				detail: { major, until: until.toISOString() },
			});
			return { sunsetAt: until.toISOString() };
		});
	}

	private async activate(tx: Tx, appId: string, versionId: string, by: string): Promise<void> {
		const ws = (
			await tx.selectFrom('definitions').select('workspace_id').where('id', '=', appId).executeTakeFirstOrThrow()
		).workspace_id;
		await tx
			.insertInto('app_live')
			.values({ workspace_id: ws, app_id: appId, version_id: versionId, activated_by: by })
			.onConflict((oc) =>
				oc
					.columns(['workspace_id', 'app_id'])
					.doUpdateSet({ version_id: versionId, activated_by: by, activated_at: new Date() }),
			)
			.execute();
	}

	/**
	 * Notices are resolved once the app's lock reaches the version they announced; a deprecation notice once the
	 * app no longer uses the deprecated asset.
	 */
	private async resolveNotices(tx: Tx, appId: string, lock: Lock): Promise<void> {
		const open = await tx
			.selectFrom('upgrade_notices')
			.select(['id', 'kind', 'asset', 'to_version'])
			.where('consumer_app', '=', appId)
			.where('status', '=', 'open')
			.execute();
		for (const n of open) {
			// A change in a connected system isn't a version to reach: its notice stays until someone dismisses it.
			if (n.kind === 'source_drift') continue;
			const l = lock[n.asset];
			const done = n.kind === 'deprecated' ? !l : l && compareVersions(l.version, n.to_version) >= 0;
			if (done) {
				await tx
					.updateTable('upgrade_notices')
					.set({ status: 'upgraded', updated_at: new Date() })
					.where('id', '=', n.id)
					.execute();
			}
		}
	}

	// Dependents ------------------------------------------------------------------------------------

	/**
	 * What publishing `prepared` does to every other app pinning those assets (§8.10, §8.11). Without `queued`, only
	 * reports. With it, writes notices and adds the apps that update automatically, for `queueAutoUpdates`.
	 */
	private async propagate(
		tx: Tx,
		p: Principal,
		draft: Snapshot,
		prepared: PreparedVersion[],
		publisher: string | undefined,
		queued?: string[],
	): Promise<DependentImpact[]> {
		const dryRun = !queued;
		if (!prepared.length) return [];
		const out: DependentImpact[] = [];
		const lives = await tx
			.selectFrom('app_live')
			.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
			.selectAll('app_versions')
			.execute();
		for (const row of lives as unknown as AppVersionRow[]) {
			if (row.app_id === publisher) continue;
			const appDef = row.app as unknown as AppDef;
			const draftApp = [...draft.apps.values()].find((a) => a.id === row.app_id) ?? appDef;
			const touched = prepared.filter((x) => row.lock[x.key]);
			if (!touched.length) continue;
			const auto: PreparedVersion[] = [];
			for (const x of touched) {
				const from = row.lock[x.key].version;
				if (compareVersions(x.version, from) <= 0) continue;
				const base = { app: appDef.slug, appName: appDef.name, asset: x.key, from, to: x.version };
				const breaking = majorOf(x.version) !== majorOf(from);
				const policy = draftApp.updates ?? 'compatible';
				const accepts =
					!breaking && !widensAi(x.items) && (policy === 'compatible' || (policy === 'patch' && x.level === 'patch'));
				if (accepts) {
					auto.push(x);
					continue;
				}
				const broken = await this.impactOn(tx, draft, draftApp, row, x);
				const outcome: DependentOutcome = breaking ? 'upgrade-notice' : 'update-available';
				const summary = breaking
					? broken.length
						? `${appDef.name} stays on ${from} and gets an upgrade notice: ${broken.length} thing${broken.length > 1 ? 's' : ''} it uses changed.`
						: `${appDef.name} stays on ${from} and gets a notice; nothing it uses changed, so the upgrade is one click.`
					: `${appDef.name} gets a notice that an update is available (it doesn't apply this kind of update automatically).`;
				out.push({ ...base, outcome, summary, broken });
				if (!dryRun) await this.notify(tx, p, row.app_id, breaking ? 'breaking' : 'update-available', x, from, broken);
			}
			if (!auto.length) continue;
			// Checked now, so the publisher sees the outcome; applied by the job, which checks again. Checked with every
			// compatible version available now, as the job will apply them: a new data type next to the new table it
			// needs, even when the table's own update hasn't run yet.
			const available = await this.acceptedUpdates(tx, row, draftApp.updates ?? 'compatible');
			const together = [...available.filter((a) => !auto.some((x) => x.key === a.key)), ...auto];
			const result = await this.autoUpdate(tx, p, row, together, true);
			if (result.ok && queued && !queued.includes(row.app_id)) queued.push(row.app_id);
			for (const x of auto) {
				const base = {
					app: appDef.slug,
					appName: appDef.name,
					asset: x.key,
					from: row.lock[x.key].version,
					to: x.version,
				};
				if (result.ok)
					out.push({
						...base,
						outcome: 'auto-updates',
						summary: `${appDef.name} updates automatically within a minute.`,
						broken: [],
					});
				else {
					out.push({
						...base,
						outcome: 'auto-update-fails',
						summary: `${appDef.name} would update automatically, but the update fails its checks; it stays on ${base.from} and its owner is told why.`,
						broken: result.broken,
					});
					if (!dryRun) await this.notify(tx, p, row.app_id, 'update-available', x, base.from, result.broken);
				}
			}
		}
		return out;
	}

	/** Validate an app's own definitions against a new version of one shared asset (`impactOnConsumer`). */
	private async impactOn(
		tx: Tx,
		draft: Snapshot,
		app: AppDef,
		row: AppVersionRow,
		x: PreparedVersion,
	): Promise<{ path: string; reason: string }[]> {
		const pinned = await this.versionSnapshot(tx, row);
		const rows: StoredDefinition[] = [...pinned.meta.values()].filter((m) => m.kind !== 'app');
		const graph = appGraph(draft, app);
		// The consumer's own definitions from its draft, everything shared from its pins, with `x` moved forward.
		const byKey = new Map(rows.map((r) => [`${r.kind}:${r.name}`, r]));
		for (const k of graph.local) {
			const m = draft.meta.get(k);
			if (m) byKey.set(k, m);
		}
		byKey.set(x.key, {
			...(byKey.get(x.key) ?? draft.meta.get(x.key) ?? ({} as StoredDefinition)),
			id: x.id,
			kind: x.kind,
			name: x.name,
			body: x.body,
			scope: 'workspace',
			revision: 0,
			updatedAt: new Date(),
			updatedBy: '',
		});
		const snap = new Snapshot([
			{
				id: app.id,
				kind: 'app',
				name: app.slug,
				body: app as never,
				revision: 0,
				updatedAt: new Date(),
				updatedBy: '',
			},
			...byKey.values(),
		]);
		const errs: PathError[] = [];
		for (const k of sortByKind(graph.local)) errs.push(...validateIn(snap, k, draft));
		errs.push(...validateIn(snap, assetKey('app', app.slug), draft));
		return errs.map((e) => ({ path: e.path, reason: e.message }));
	}

	private async notify(
		tx: Tx,
		p: Principal,
		appId: string,
		kind: 'breaking' | 'update-available',
		x: PreparedVersion,
		from: string,
		broken: { path: string; reason: string }[],
	): Promise<void> {
		await tx
			.updateTable('upgrade_notices')
			.set({ status: 'superseded', updated_at: new Date() })
			.where('consumer_app', '=', appId)
			.where('asset', '=', x.key)
			.where('status', '=', 'open')
			.execute();
		const fixes = broken.length
			? ['Upgrade with AI: it removes or replaces what no longer exists, then you check the preview and publish.']
			: ['Nothing this app uses changed: upgrade in one step.'];
		await tx
			.insertInto('upgrade_notices')
			.values({
				workspace_id: p.workspaceId,
				id: newId('evt'),
				kind,
				consumer_app: appId,
				asset: x.key,
				from_version: from,
				to_version: x.version,
				changes: JSON.stringify(x.items) as never,
				impact: JSON.stringify({ broken, noImpact: broken.length === 0 }) as never,
				suggested_fixes: JSON.stringify(fixes) as never,
			})
			.execute();
	}

	/** A new app version from the last published one, with compatible asset versions applied (§8.10). */
	private async autoUpdate(
		tx: Tx,
		p: Principal,
		row: AppVersionRow,
		updates: PreparedVersion[],
		dryRun: boolean,
	): Promise<{ ok: boolean; broken: { path: string; reason: string }[] }> {
		const app = row.app as unknown as AppDef;
		const lock: Lock = structuredClone(row.lock);
		for (const x of updates) lock[x.key] = { id: x.id, kind: x.kind, version: x.version, hash: x.hash };
		const pinned = await this.versionSnapshot(tx, row);
		const rows = [...pinned.meta.values()].map((m) => {
			const key = `${m.kind}:${m.name}`;
			const x = updates.find((u) => u.key === key);
			return x ? { ...m, body: x.body, version: x.version } : m;
		});
		const snap = new Snapshot(rows);
		const fallback = Object.keys(lock).some((k) => k.startsWith('pipeline:')) ? await Snapshot.load(tx) : undefined;
		const errs: PathError[] = [];
		for (const k of sortByKind([
			...row.local.map((l) => assetKey(l.kind as DefinitionKind, l.name)),
			...(Object.keys(lock) as AssetKey[]),
		]))
			errs.push(...validateIn(snap, k, fallback));
		if (errs.length) return { ok: false, broken: errs.map((e) => ({ path: e.path, reason: e.message })) };
		if (dryRun) return { ok: true, broken: [] };
		const number = await this.nextNumber(tx, app.id);
		const note = updates.map((x) => `${x.name} ${row.lock[x.key].version} → ${x.version}`).join(', ');
		const id = await this.writeVersion(tx, {
			app,
			number,
			createdBy: 'system',
			note,
			local: row.local,
			lock,
			audiences: row.audiences,
		});
		await this.activate(tx, app.id, id, 'system');
		await audit(tx, p, { action: 'app.auto-update', targetKind: 'app', targetId: app.id, detail: { number, note } });
		return { ok: true, broken: [] };
	}

	// Automatic updates (job) ---------------------------------------------------------------------------

	/** Queue an automatic update for each app, after the publish has committed. Never fails the publish. */
	private async queueAutoUpdates(p: Principal, appIds: string[]): Promise<void> {
		if (!this.jobs) return;
		for (const appId of appIds) {
			try {
				await this.jobs.dispatch(
					AUTO_UPDATE_JOB,
					{ workspaceId: p.workspaceId, appId },
					{ singletonKey: `${p.workspaceId}:${appId}`, startAfterSeconds: AUTO_UPDATE_DELAY_SECONDS },
				);
			} catch (e) {
				console.error(
					JSON.stringify({
						level: 'error',
						msg: 'Could not queue an automatic update',
						appId,
						error: (e as Error).message,
					}),
				);
			}
		}
	}

	/**
	 * The `app.auto-update` job: move an app's live version to the newest asset versions its `updates` setting
	 * accepts, as one new app version. Reads current state, so one run covers every publish since it was queued.
	 */
	async runAutoUpdate(job: { workspaceId: string; appId: string }): Promise<{ number?: number; note?: string }> {
		const p: Principal = {
			workspaceId: job.workspaceId,
			environment: 'production',
			appRoles: [],
			actor: 'automation',
			displayName: 'Sharable',
		};
		return this.db.writeAs(p).run(async (tx) => {
			const row = await this.liveRow(tx, job.appId);
			if (!row) return {};
			const draft = await Snapshot.load(tx);
			const draftApp = [...draft.apps.values()].find((a) => a.id === job.appId);
			if (!draftApp) return {};
			const updates = await this.acceptedUpdates(tx, row, draftApp.updates ?? 'compatible');
			if (!updates.length) return {};
			const result = await this.autoUpdate(tx, p, row, updates, false);
			if (!result.ok) {
				for (const x of updates)
					await this.notify(tx, p, job.appId, 'update-available', x, row.lock[x.key].version, result.broken);
				return {};
			}
			await this.moveDraftForward(tx, p, draftApp, updates);
			const live = await this.liveRow(tx, job.appId);
			return { number: live?.number, note: live?.note ?? undefined };
		});
	}

	/**
	 * After an automatic update, the draft must not take the app back to older versions at its next publish
	 * (§8.10). Publishing picks the newest version every range allows, so a range that already allows the new
	 * version is left as the maker set it. One that doesn't (an exact pin, a `~` range) moves to the new version,
	 * and the change log records it. Only a real change touches the draft, so a maker's edit in progress isn't
	 * made stale for nothing.
	 */
	private async moveDraftForward(tx: Tx, p: Principal, app: AppDef, updates: PreparedVersion[]): Promise<void> {
		const moved: string[] = [];
		const uses = app.uses.map((u) => {
			const x = updates.find((y) => y.key === parseAssetRef(u.asset).key);
			if (!x || satisfies(x.version, u.range)) return u;
			moved.push(`${x.name} ${x.version}`);
			// An exact pin stays exact; any other range becomes the new version's major.
			return { ...u, range: isVersion(u.range) ? x.version : caret(x.version) };
		});
		if (!moved.length) return;
		await this.writeAppUses(tx, p, { ...app, uses }, {}, `Moved to ${moved.join(', ')} with an automatic update`);
	}

	/**
	 * For each asset an app version pins, the newest later version in the same major that every step up to it
	 * allows: within the `updates` setting, and not widening what AI can reach (§8.10).
	 */
	private async acceptedUpdates(
		tx: Tx,
		row: AppVersionRow,
		policy: 'compatible' | 'patch' | 'manual',
	): Promise<PreparedVersion[]> {
		if (policy === 'manual') return [];
		const out: PreparedVersion[] = [];
		for (const [key, l] of Object.entries(row.lock)) {
			const later = (await tx.selectFrom('asset_versions').selectAll().where('definition_id', '=', l.id).execute())
				.filter((v) => majorOf(v.version) === majorOf(l.version) && compareVersions(v.version, l.version) > 0)
				.sort((a, b) => compareVersions(a.version, b.version));
			let pick: (typeof later)[number] | undefined;
			for (const v of later) {
				const change = v.change as unknown as { level: Level; items: ChangeItem[] };
				if (widensAi(change.items) || (policy === 'patch' && change.level !== 'patch')) break;
				pick = v;
			}
			if (!pick) continue;
			const change = pick.change as unknown as { level: Level; items: ChangeItem[] };
			out.push({
				key,
				id: pick.definition_id,
				kind: pick.kind as DefinitionKind,
				name: pick.name,
				version: pick.version,
				from: l.version,
				body: pick.body as Record<string, unknown>,
				hash: pick.snapshot_hash,
				level: change.level,
				items: change.items,
				dependencies: pick.dependencies as unknown as { asset: string; range: string }[],
			});
		}
		return out;
	}

	// Versions --------------------------------------------------------------------------------------

	async versions(p: Principal, appRef: string) {
		return this.db.asMember(p).run(async (tx) => {
			const app = (await Snapshot.load(tx)).requireApp(appRef);
			const live = await tx.selectFrom('app_live').select('version_id').where('app_id', '=', app.id).executeTakeFirst();
			const rows = await tx
				.selectFrom('app_versions')
				.select(['id', 'number', 'created_at', 'created_by', 'note', 'lock'])
				.where('app_id', '=', app.id)
				.orderBy('number', 'desc')
				.execute();
			return rows.map((r) => ({
				id: r.id,
				number: r.number,
				createdAt: new Date(r.created_at).toISOString(),
				createdBy: r.created_by,
				note: r.note,
				live: r.id === live?.version_id,
				assets: Object.fromEntries(Object.entries(r.lock as Lock).map(([k, l]) => [k, l.version])),
			}));
		});
	}

	async versionRow(
		p: Principal,
		appRef: string,
		number?: number,
	): Promise<{ app: AppDef; row?: AppVersionRow; snap: Snapshot }> {
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const app = draft.requireApp(appRef);
			if (number === undefined) return { app, snap: draft };
			const row = (await tx
				.selectFrom('app_versions')
				.selectAll()
				.where('app_id', '=', app.id)
				.where('number', '=', number)
				.executeTakeFirst()) as AppVersionRow | undefined;
			if (!row) throw new ProblemError('notFound', `${app.name} has no version ${number}.`);
			return { app: row.app as unknown as AppDef, row, snap: await this.versionSnapshot(tx, row) };
		});
	}

	/** Re-activate an earlier version instantly, with its own lock (§8.4). */
	async rollback(p: Principal, appRef: string, number: number) {
		return this.db.writeAs(p).run(async (tx) => {
			const app = (await Snapshot.load(tx)).requireApp(appRef);
			if (!isAppBuilder(p, app))
				throw new ProblemError('forbidden', 'Only the owner and editors of this app can roll it back.');
			const row = await tx
				.selectFrom('app_versions')
				.select(['id', 'number'])
				.where('app_id', '=', app.id)
				.where('number', '=', number)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', `${app.name} has no version ${number}.`);
			await this.activate(tx, app.id, row.id, principalRef(p));
			await audit(tx, p, { action: 'app.rollback', targetKind: 'app', targetId: app.id, detail: { number } });
			return { app: app.slug, live: number };
		});
	}

	// Shared assets ---------------------------------------------------------------------------------

	/** The Library. Deprecated assets are left out for new consumers unless asked for (§8.7). */
	async listAssets(p: Principal, opts: { includeDeprecated?: boolean } = {}) {
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const usedBy = await this.usedByAll(tx);
			const status = await assetStatus(tx);
			const requests = await this.openChangeRequestCounts(tx);
			return [...draft.meta.values()]
				.filter((m) => m.scope === 'workspace')
				.filter((m) => opts.includeDeprecated || !status.get(`${m.kind}:${m.name}`)?.deprecated)
				.map((m) => {
					const key = `${m.kind}:${m.name}`;
					const def = draft.authored(m.kind, m.name) as { label?: string; pluralLabel?: string; description?: string };
					return {
						asset: key,
						kind: m.kind,
						name: m.name,
						label: def?.pluralLabel ?? def?.label ?? m.name,
						description: def?.description,
						latest: m.latest,
						owner: m.owner,
						changedSinceLatest: false,
						usedBy: usedBy.get(key) ?? [],
						openChangeRequests: requests.get(m.id) ?? 0,
						...status.get(key),
					};
				})
				.sort((a, b) => a.asset.localeCompare(b.asset));
		});
	}

	private async openChangeRequestCounts(tx: Tx): Promise<Map<string, number>> {
		const rows = await tx
			.selectFrom('change_requests')
			.select(['definition_id', (eb) => eb.fn.countAll<number>().as('n')])
			.where('status', '=', 'open')
			.groupBy('definition_id')
			.execute();
		return new Map(rows.map((r) => [r.definition_id, Number(r.n)]));
	}

	private async usedByAll(tx: Tx): Promise<Map<string, { app: string; appName: string; version: string }[]>> {
		const lives = await tx
			.selectFrom('app_live')
			.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
			.innerJoin('definitions', (j) =>
				j
					.onRef('definitions.workspace_id', '=', 'app_live.workspace_id')
					.onRef('definitions.id', '=', 'app_live.app_id'),
			)
			.select(['app_versions.app', 'app_versions.lock'])
			.where('definitions.archived_at', 'is', null)
			.execute();
		const out = new Map<string, { app: string; appName: string; version: string }[]>();
		for (const r of lives) {
			const app = r.app as unknown as AppDef;
			for (const [k, l] of Object.entries(r.lock as Lock))
				out.set(k, [...(out.get(k) ?? []), { app: app.slug, appName: app.name, version: l.version }]);
		}
		return out;
	}

	async getAsset(p: Principal, ref: string) {
		const { key, kind, name } = parseAssetRef(ref);
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
			const versions = await tx
				.selectFrom('asset_versions')
				.select(['version', 'published_at', 'published_by', 'change', 'dependencies', 'snapshot_hash'])
				.where('definition_id', '=', m.id)
				.execute();
			versions.sort((a, b) => compareVersions(b.version, a.version));
			const latest = versions[0];
			const notices = await tx
				.selectFrom('upgrade_notices')
				.select(['consumer_app', 'to_version', 'status', 'kind'])
				.where('asset', '=', key)
				.where('status', '=', 'open')
				.execute();
			const status = await assetStatus(tx);
			const requests = await tx
				.selectFrom('change_requests')
				.select(['id', 'author', 'message', 'base_version', 'created_at'])
				.where('definition_id', '=', m.id)
				.where('status', '=', 'open')
				.orderBy('created_at', 'desc')
				.execute();
			return {
				asset: key,
				kind,
				name,
				scope: m.scope === 'workspace' ? 'workspace' : m.scope ? { app: m.scope } : null,
				owner: m.owner,
				editors: m.editors ?? [],
				/** Whether the caller may change, publish, accept suggestions for and retire it. */
				canEdit: m.scope === 'workspace' ? canEditAsset(p, m) : canBuild(p),
				latest: m.latest,
				draftChanged: latest ? latest.snapshot_hash !== contentHash(m.body) : m.scope === 'workspace',
				definition: draft.authored(kind, name),
				versions: versions.map((v) => ({
					version: v.version,
					publishedAt: new Date(v.published_at).toISOString(),
					publishedBy: v.published_by,
					level: (v.change as { level: Level }).level,
					words: levelWords((v.change as { level: Level }).level),
					items: (v.change as { items: ChangeItem[] }).items,
					dependencies: v.dependencies,
				})),
				usedBy: (await this.usedByAll(tx)).get(key) ?? [],
				openNotices: notices.length,
				...status.get(key),
				/** For a copy: the original has published changes since the copy was made (or last brought them in). */
				originChanged: (() => {
					const f = status.get(key)?.forkedFrom;
					const latest = f && draft.meta.get(f.asset)?.latest;
					return Boolean(f && latest && compareVersions(latest, f.version) > 0);
				})(),
				forks: [...status.entries()].filter(([, s]) => s.forkedFrom?.asset === key).map(([k]) => k),
				changeRequests: requests.map((r) => ({
					id: r.id,
					author: r.author,
					message: r.message,
					baseVersion: r.base_version,
					createdAt: new Date(r.created_at).toISOString(),
				})),
			};
		});
	}

	/**
	 * Share an app-local definition with the workspace (§8.7): it and the definitions it depends on get version
	 * 1.0.0, move to the Library, and apps listing them in `assets` now `use` them with `^1`.
	 *
	 * For a data flow (`pipeline:<name>`), `opts.mode` selects one of three mutually-exclusive presets (ADR 0003):
	 * - `'output'`: share only the output data type & table (`recordType:<output>` + `table:<output>`)
	 * - `'flow'` (default): share the data flow, its output table/data type, and any `pipelineStep` functions, keeping
	 *   raw source tables private to the owning app
	 * - `'full'`: share source tables (and their default data types), data flow, `pipelineStep` functions, and output
	 */
	async shareAsset(p: Principal, ref: string, opts: PublishOptions & { mode?: PipelineShareMode } = {}) {
		const { key, kind, name } = parseAssetRef(ref);
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can share.');
		if (opts.mode !== undefined && !PIPELINE_SHARE_MODES.includes(opts.mode)) {
			throw new ProblemError(
				'validation',
				`'${String(opts.mode)}' is not a valid sharing mode. Use 'output', 'flow', or 'full'.`,
			);
		}
		return this.db.writeAs(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
			if (kind === 'app') throw new ProblemError('validation', 'Apps use assets; they are not shared themselves.');
			if (kind !== 'pipeline' && m.scope === 'workspace')
				throw new ProblemError('validation', `${name} is already shared.`);

			const mode: PipelineShareMode | undefined = kind === 'pipeline' ? (opts.mode ?? 'flow') : undefined;
			const keys: AssetKey[] = [];
			const queue: AssetKey[] = [];
			const skipPipelineSources = kind === 'pipeline' && mode === 'flow';

			if (kind === 'pipeline') {
				const pl = draft.pipelines.get(name);
				if (!pl) throw new ProblemError('notFound', `There is no data flow '${name}'.`);
				const outRtKey = assetKey('recordType', pl.output);
				const outTableKey = assetKey('table', pl.output);
				if (mode === 'output') {
					const target = draft.meta.has(outRtKey) ? outRtKey : outTableKey;
					if (draft.meta.get(target)?.scope === 'workspace')
						throw new ProblemError('validation', `${name}'s output table is already shared.`);
					queue.push(target);
				} else if (mode === 'flow') {
					queue.push(key);
					if (draft.meta.has(outRtKey)) queue.push(outRtKey);
					queue.push(outTableKey);
					for (const st of pl.steps) if (st.step === 'function') queue.push(assetKey('function', st.function));
				} else {
					// mode === 'full': sources (tables + default recordTypes), flow, function steps, and output.
					queue.push(key);
					if (draft.meta.has(outRtKey)) queue.push(outRtKey);
					queue.push(outTableKey);
					for (const s of pl.sources) {
						queue.push(assetKey('table', s.table));
						const srcRtKey = assetKey('recordType', s.table);
						if (draft.meta.has(srcRtKey)) queue.push(srcRtKey);
					}
					for (const st of pl.steps) if (st.step === 'function') queue.push(assetKey('function', st.function));
				}
			} else {
				queue.push(key);
			}

			while (queue.length) {
				const k = queue.shift() as AssetKey;
				if (keys.includes(k)) continue;
				const mm = draft.meta.get(k);
				if (!mm || mm.scope === 'workspace') continue;
				keys.push(k);
				const deps = dependenciesOf(draft, mm.kind, mm.name);
				if (skipPipelineSources && mm.kind === 'pipeline' && mm.name === name) {
					const pl = draft.pipelines.get(name);
					const sourceKeys = new Set((pl?.sources ?? []).map((s) => assetKey('table', s.table)));
					for (const d of deps) if (!sourceKeys.has(d)) queue.push(d);
				} else {
					queue.push(...deps);
				}
			}
			if (!keys.length) {
				throw new ProblemError(
					'validation',
					mode === 'full' ? `${name} and its source tables are already shared.` : `${name} is already shared.`,
				);
			}
			const errors = sortByKind(keys).flatMap((k) => validateIn(draft, k));
			if (errors.length) throw validationProblem(errors, 'Fix these before sharing.');
			const firstUnshared = draft.meta.get(keys[0]);
			const ownerScope =
				m.scope && m.scope !== 'workspace'
					? m.scope
					: firstUnshared?.scope && firstUnshared.scope !== 'workspace'
						? firstUnshared.scope
						: undefined;
			const ownerApp = ownerScope ? [...draft.apps.values()].find((a) => a.id === ownerScope) : undefined;
			const owner = ownerApp?.owner || m.owner || firstUnshared?.owner || p.memberId || null;
			const shared: { asset: string; version: string }[] = [];
			const versionByKey = new Map<AssetKey, string>();
			for (const k of sortByKind(keys)) {
				const mm = draft.meta.get(k) as StoredDefinition;
				// If this asset was previously shared and later unshared, bump cleanly above its highest
				// historical version in `asset_versions` so immutable history (and app rollbacks) stay intact.
				const prior = await tx
					.selectFrom('asset_versions')
					.select('version')
					.where('definition_id', '=', mm.id)
					.execute();
				prior.sort((a, b) => compareVersions(b.version, a.version));
				const nextVersion = prior[0] ? bump(prior[0].version, 'major') : '1.0.0';
				versionByKey.set(k, nextVersion);
				const deps = dependenciesOf(draft, mm.kind, mm.name)
					.filter((d) => keys.includes(d) || draft.meta.get(d)?.scope === 'workspace')
					.map((d) => ({
						asset: d,
						range: caret(versionByKey.get(d) ?? draft.meta.get(d)?.latest ?? '1.0.0'),
					}));
				await this.commitAssetVersion(
					tx,
					p,
					{
						key: k,
						id: mm.id,
						kind: mm.kind,
						name: mm.name,
						version: nextVersion,
						body: mm.body,
						hash: contentHash(mm.body),
						level: 'major',
						items: [{ path: '', kind: 'added', breaking: false, reason: 'Shared with the workspace', level: 'major' }],
						dependencies: deps,
					},
					opts,
				);
				await tx
					.updateTable('definitions')
					.set({ scope: 'workspace', owner, deprecated: null })
					.where('id', '=', mm.id)
					.execute();
				shared.push({ asset: k, version: nextVersion });
			}
			// Apps that listed the asset as their own now use the shared version.
			for (const app of draft.apps.values()) {
				const own = app.assets.filter((a) => keys.includes(parseAssetRef(a).key));
				if (!own.length) continue;
				const existingUses = new Set(app.uses.map((u) => parseAssetRef(u.asset).key));
				const addedUses = own
					.map((a) => parseAssetRef(a).key)
					.filter((k) => !existingUses.has(k))
					.map((k) => ({ asset: k, range: caret(versionByKey.get(k) ?? '1.0.0') }));
				const next = {
					...app,
					assets: app.assets.filter((a) => !own.includes(a)),
					uses: [...app.uses, ...addedUses],
				};
				const row = await tx
					.selectFrom('definitions')
					.select(['revision'])
					.where('id', '=', app.id)
					.executeTakeFirstOrThrow();
				await tx
					.updateTable('definitions')
					.set({ body: JSON.stringify(next) as never, revision: row.revision + 1, updated_by: principalRef(p) })
					.where('id', '=', app.id)
					.execute();
			}
			await audit(tx, p, {
				action: 'asset.share',
				targetKind: kind,
				targetId: m.id,
				detail: { shared, ...(mode ? { mode } : {}) },
			});
			this.definitions.onChange?.(p.workspaceId, kind);
			return { shared, owner, ...(mode ? { mode } : {}) };
		});
	}

	/**
	 * Read-only preflight for unsharing a workspace Library asset: computes the exact unshare bundle, target
	 * ownership (single owning app or standalone), and any dependencies (other draft or published apps, other
	 * shared Library assets, or Organisation Library links) that would break if unshared.
	 */
	async unsharePlan(
		p: Principal,
		ref: string,
		opts: { targetApp?: string; mode?: UnshareMode } = {},
	): Promise<UnsharePlan> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can unshare assets.');
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			return (await this.computeUnsharePlan(tx, p, draft, ref, opts, false)).plan;
		});
	}

	/**
	 * Remove a shared asset from the workspace Library and return it either to its sole owning app (`app.uses` →
	 * `app.assets`, `scope = app.id`) or to standalone workspace draft (`scope = null` when no app uses it).
	 *
	 * Refuses with a structured validation error if any other app (draft or published), another shared Library
	 * asset, or an Organisation Library publication depends on it. Historical `asset_versions` rows are kept so
	 * earlier `app_versions` rollbacks stay intact; re-sharing later bumps cleanly to the next major version.
	 */
	async unshareAsset(
		p: Principal,
		ref: string,
		opts: PublishOptions & { targetApp?: string; mode?: UnshareMode } = {},
	): Promise<UnshareResult> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can unshare assets.');
		const result = await this.db.writeAs(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const { key, kind, name, plan, targetAppDef } = await this.computeUnsharePlan(tx, p, draft, ref, opts, true);
			if (!plan.canUnshare) {
				throw validationProblem(
					plan.blockers.map((b) => ({ path: b.ref, code: 'in_use', message: b.reason })),
					`Cannot unshare '${name}' because other apps or shared assets depend on it.`,
				);
			}
			const nextScope = targetAppDef?.id ?? null;
			const bundleKeys = plan.bundle as AssetKey[];
			const bundleIds: string[] = [];
			for (const k of bundleKeys) {
				const mm = draft.meta.get(k);
				if (!mm) continue;
				bundleIds.push(mm.id);
				await tx
					.updateTable('definitions')
					.set({ scope: nextScope, latest: null, deprecated: null })
					.where('id', '=', mm.id)
					.execute();
			}

			// Return unshared assets from `targetApp.uses` back to `targetApp.assets`.
			if (targetAppDef) {
				const bundleSet = new Set<string>(bundleKeys);
				const nextUses = targetAppDef.uses.filter((u) => !bundleSet.has(parseAssetRef(u.asset).key));
				const existingAssets = new Set(targetAppDef.assets.map((a) => parseAssetRef(a).key));
				const toAdd: string[] = [];
				const addAsset = (k: AssetKey) => {
					if (existingAssets.has(k)) return;
					existingAssets.add(k);
					toAdd.push(k);
				};
				// Re-attach every asset that was explicitly in `targetApp.uses`, plus the primary asset (and output recordType for pipelines).
				for (const u of targetAppDef.uses) {
					const uk = parseAssetRef(u.asset).key;
					if (bundleSet.has(uk)) addAsset(uk);
				}
				if (kind === 'pipeline' && bundleSet.has(key)) {
					addAsset(key);
					const pl = draft.pipelines.get(name);
					if (pl) {
						const outRtKey = assetKey('recordType', pl.output);
						if (bundleSet.has(outRtKey)) addAsset(outRtKey);
					}
				} else if (kind === 'table') {
					const defaultRtKey = assetKey('recordType', name);
					if (bundleSet.has(defaultRtKey)) addAsset(defaultRtKey);
					else if (bundleSet.has(key)) addAsset(key);
				} else if (bundleSet.has(key)) {
					addAsset(key);
				}
				const nextAssets = [...targetAppDef.assets, ...toAdd];
				const usesChanged = nextUses.length !== targetAppDef.uses.length;
				const assetsChanged = toAdd.length > 0;
				if (usesChanged || assetsChanged) {
					const nextApp: AppDef = { ...targetAppDef, assets: nextAssets, uses: nextUses };
					const row = await tx
						.selectFrom('definitions')
						.select(['revision'])
						.where('id', '=', targetAppDef.id)
						.executeTakeFirstOrThrow();
					await tx
						.updateTable('definitions')
						.set({
							body: JSON.stringify(nextApp) as never,
							revision: row.revision + 1,
							updated_by: principalRef(p),
						})
						.where('id', '=', targetAppDef.id)
						.execute();
					await tx
						.insertInto('definition_changes')
						.values({
							workspace_id: p.workspaceId,
							id: newId('chg'),
							principal: principalRef(p),
							origin: opts.origin ?? 'studio',
							host: opts.host ?? null,
							model: opts.model ?? null,
							definition_id: targetAppDef.id,
							kind: 'app',
							name: targetAppDef.slug,
							summary: `Returned ${name} to ${targetAppDef.name} (unshared from Library)`,
							patch: JSON.stringify([
								{ op: 'replace', path: '/assets', value: nextAssets },
								{ op: 'replace', path: '/uses', value: nextUses },
							]) as never,
							revision: row.revision + 1,
						})
						.execute();
				}
				// Dismiss any open upgrade notices for this app on the unshared keys.
				if (bundleKeys.length) {
					await tx
						.updateTable('upgrade_notices')
						.set({ status: 'dismissed', updated_at: new Date() })
						.where('consumer_app', '=', targetAppDef.id)
						.where('asset', 'in', bundleKeys)
						.where('status', '=', 'open')
						.execute();
				}
			}

			// Decline any open change requests on unshared assets so no dangling requests remain.
			if (bundleIds.length) {
				await tx
					.updateTable('change_requests')
					.set({
						status: 'declined',
						decided_at: new Date(),
						decided_by: principalRef(p),
						decision_note: 'Asset was unshared from the Library.',
					})
					.where('definition_id', 'in', bundleIds)
					.where('status', '=', 'open')
					.execute();
			}

			const m = draft.meta.get(key) as StoredDefinition;
			await audit(tx, p, {
				action: 'asset.unshare',
				targetKind: kind,
				targetId: m.id,
				detail: {
					unshared: plan.bundle,
					targetApp: plan.targetApp?.slug ?? null,
					...(plan.mode ? { mode: plan.mode } : {}),
				},
			});
			return {
				unshared: plan.bundle,
				targetApp: plan.targetApp,
				...(plan.mode ? { mode: plan.mode } : {}),
			};
		});
		this.definitions.onChange?.(p.workspaceId, parseAssetRef(ref).kind);
		return result;
	}

	private async computeUnsharePlan(
		tx: Tx,
		p: Principal,
		draft: Snapshot,
		ref: string,
		opts: { targetApp?: string; mode?: UnshareMode },
		enforceEdit: boolean,
	): Promise<{
		key: AssetKey;
		kind: DefinitionKind;
		name: string;
		plan: UnsharePlan;
		targetAppDef: AppDef | null;
	}> {
		const { key, kind, name } = parseAssetRef(ref);
		const m = draft.meta.get(key);
		if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
		if (kind === 'app') throw new ProblemError('validation', 'Apps are not shared assets.');
		if (opts.mode !== undefined && !UNSHARE_MODES.includes(opts.mode)) {
			throw new ProblemError(
				'validation',
				`'${String(opts.mode)}' is not a valid unshare mode. Use 'private', 'output', or 'flow'.`,
			);
		}
		if (opts.mode !== undefined && kind !== 'pipeline') {
			throw new ProblemError('validation', "Unshare 'mode' only applies to data flows (pipeline:<name>).");
		}

		let targetMode: UnshareMode | undefined;
		const requiredKeys = new Set<AssetKey>();
		const optionalCompanionKeys = new Set<AssetKey>();
		let downgradeFlowOnlySources = false;

		if (kind === 'pipeline') {
			const pl = draft.pipelines.get(name);
			if (!pl) throw new ProblemError('notFound', `There is no data flow '${name}'.`);
			const status = pipelineShareStatus(draft, name);
			if (status === 'private') throw new ProblemError('validation', `'${name}' is not shared in the Library.`);
			targetMode = opts.mode ?? 'private';
			if (SHARE_STATUS_RANK[targetMode] >= SHARE_STATUS_RANK[status]) {
				throw new ProblemError(
					'validation',
					`'${name}' is currently shared as '${status}' and cannot be unshared to '${targetMode}'.`,
				);
			}
			const outTableKey = assetKey('table', pl.output);
			const outRtKey = assetKey('recordType', pl.output);
			const isShared = (k: AssetKey) => draft.meta.get(k)?.scope === 'workspace';
			if (targetMode === 'private') {
				if (isShared(key)) requiredKeys.add(key);
				if (isShared(outRtKey)) requiredKeys.add(outRtKey);
				if (isShared(outTableKey)) requiredKeys.add(outTableKey);
				for (const st of pl.steps) {
					if (st.step === 'function') {
						const fnKey = assetKey('function', st.function);
						if (isShared(fnKey)) optionalCompanionKeys.add(fnKey);
					}
				}
				if (status === 'full') {
					for (const s of pl.sources) {
						const stKey = assetKey('table', s.table);
						const srtKey = assetKey('recordType', s.table);
						if (isShared(stKey)) optionalCompanionKeys.add(stKey);
						if (isShared(srtKey)) optionalCompanionKeys.add(srtKey);
					}
				}
			} else if (targetMode === 'flow') {
				// Downgrade `full` → `flow`: unshare raw source tables (and their default recordTypes) while keeping flow + output shared.
				downgradeFlowOnlySources = true;
				for (const s of pl.sources) {
					const stKey = assetKey('table', s.table);
					const srtKey = assetKey('recordType', s.table);
					if (isShared(stKey)) requiredKeys.add(stKey);
					if (isShared(srtKey)) requiredKeys.add(srtKey);
				}
			} else {
				// Downgrade `flow` or `full` → `output`: unshare the pipeline itself, keeping output table/recordType shared.
				if (isShared(key)) requiredKeys.add(key);
				for (const st of pl.steps) {
					if (st.step === 'function') {
						const fnKey = assetKey('function', st.function);
						if (isShared(fnKey)) optionalCompanionKeys.add(fnKey);
					}
				}
				if (status === 'full') {
					for (const s of pl.sources) {
						const stKey = assetKey('table', s.table);
						const srtKey = assetKey('recordType', s.table);
						if (isShared(stKey)) optionalCompanionKeys.add(stKey);
						if (isShared(srtKey)) optionalCompanionKeys.add(srtKey);
					}
				}
			}
		} else {
			if (m.scope !== 'workspace') throw new ProblemError('validation', `'${name}' is not shared in the Library.`);
			requiredKeys.add(key);
			if (kind === 'recordType') {
				const rt = draft.recordType(name);
				if (rt) {
					const tKey = assetKey('table', rt.table);
					if (draft.meta.get(tKey)?.scope === 'workspace') {
						// Default recordType for a table unshares as an atomic pair with its table so
						// dependencies on either `table:<name>` or `recordType:<name>` are validated together.
						if (rt.table === name) requiredKeys.add(tKey);
						else optionalCompanionKeys.add(tKey);
					}
				}
			} else if (kind === 'table') {
				const defaultRt = draft.recordType(name);
				const defaultRtKey = assetKey('recordType', name);
				if (defaultRt?.table === name && draft.meta.get(defaultRtKey)?.scope === 'workspace') {
					requiredKeys.add(defaultRtKey);
				}
			}
		}

		if (!requiredKeys.size) {
			throw new ProblemError('validation', `'${name}' is not shared in the Library.`);
		}

		// Permission check for required keys.
		for (const k of requiredKeys) {
			const mm = draft.meta.get(k);
			if (!mm) continue;
			if (mm.owner?.startsWith('org:')) {
				// Handled cleanly as an org blocker below (or forbidden on mutation).
				continue;
			}
			if (enforceEdit && !canEditAsset(p, mm)) {
				throw notAssetEditor(mm.kind, mm.name, mm.owner);
			}
		}

		// Load all live unarchived app versions and organisation library links once.
		const defById = new Map<string, AssetKey>();
		for (const [k, meta] of draft.meta) defById.set(meta.id, k as AssetKey);

		const [liveRows, orgPublished, orgImported] = await Promise.all([
			tx
				.selectFrom('app_live')
				.innerJoin('app_versions', (j) =>
					j
						.onRef('app_versions.workspace_id', '=', 'app_live.workspace_id')
						.onRef('app_versions.id', '=', 'app_live.version_id'),
				)
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'app_live.workspace_id')
						.onRef('definitions.id', '=', 'app_live.app_id'),
				)
				.select(['app_live.app_id', 'app_versions.app', 'app_versions.lock'])
				.where('definitions.archived_at', 'is', null)
				.execute(),
			// `org_assets` spans workspaces and its RLS policy only allows system reads.
			this.db
				.systemRead('unshare-org-assets')
				.run((stx) =>
					stx.selectFrom('org_assets').select('definition_id').where('workspace_id', '=', p.workspaceId).execute(),
				),
			tx.selectFrom('org_imports').select('definition_id').execute(),
		]);

		const orgPublishedKeys = new Set<AssetKey>();
		const orgImportedKeys = new Set<AssetKey>();
		for (const r of orgPublished) {
			const k = defById.get(r.definition_id);
			if (k) orgPublishedKeys.add(k);
		}
		for (const r of orgImported) {
			const k = defById.get(r.definition_id);
			if (k) orgImportedKeys.add(k);
		}

		const labelOf = (k: AssetKey): string => {
			const { kind: kk, name: nn } = splitKey(k);
			const def = draft.authored(kk, nn) as { label?: string; pluralLabel?: string } | undefined;
			return def?.pluralLabel ?? def?.label ?? nn;
		};

		// Precompute each unarchived app's draft asset closure.
		const draftGraphs = new Map<string, Set<AssetKey>>();
		for (const app of draft.apps.values()) {
			const g = appGraph(draft, app);
			const set = new Set<AssetKey>([
				...g.local,
				...g.shared,
				...g.foreign.map((f) => f.key),
				...app.uses.map((u) => parseAssetRef(u.asset).key),
			]);
			draftGraphs.set(app.id, set);
		}

		// When downgrading a pipeline `full → flow`, check if an app uses the source tables *directly*
		// (outside of merely traversing the pipeline itself, which works fine in `flow` mode).
		const appDirectlyUses = (app: AppDef, keys: Set<AssetKey>): boolean => {
			if (app.uses.some((u) => keys.has(parseAssetRef(u.asset).key))) return true;
			if (app.assets.some((a) => keys.has(parseAssetRef(a).key))) return true;
			const set = draftGraphs.get(app.id);
			if (!set) return false;
			for (const reached of set) {
				if (reached === key) continue; // skip the pipeline itself
				if (keys.has(reached)) continue;
				const rm = draft.meta.get(reached);
				if (!rm || rm.kind === 'app') continue;
				for (const d of dependenciesOf(draft, rm.kind, rm.name)) {
					if (keys.has(d)) return true;
				}
			}
			return false;
		};

		const appsUsingKeys = (keys: Set<AssetKey>, directOnly = false) => {
			const out = new Map<string, { app: AppDef; draft: boolean; live: boolean }>();
			const touch = (app: AppDef, field: 'draft' | 'live') => {
				const cur = out.get(app.id) ?? { app, draft: false, live: false };
				cur[field] = true;
				out.set(app.id, cur);
			};
			for (const app of draft.apps.values()) {
				const hit = directOnly ? appDirectlyUses(app, keys) : [...keys].some((k) => draftGraphs.get(app.id)?.has(k));
				if (hit) touch(app, 'draft');
			}
			for (const row of liveRows) {
				const liveApp = [...draft.apps.values()].find((a) => a.id === row.app_id) ?? (row.app as unknown as AppDef);
				const lock = row.lock as Lock;
				const hit = Object.entries(lock).some(([lk, entry]) => {
					const resolved = defById.get(entry.id) ?? (lk as AssetKey);
					return keys.has(resolved);
				});
				if (hit) {
					// During a `full → flow` downgrade, a consumer app's old lock may have pinned source tables
					// transitively through the pipeline; only count it if the app also directly uses them.
					if (directOnly && !appDirectlyUses(liveApp, keys)) continue;
					touch(liveApp, 'live');
				}
			}
			return out;
		};

		const requiredApps = appsUsingKeys(requiredKeys, downgradeFlowOnlySources);
		let targetAppDef: AppDef | null = null;
		if (opts.targetApp) {
			targetAppDef = draft.requireApp(opts.targetApp);
		} else if (requiredApps.size === 1) {
			targetAppDef = [...requiredApps.values()][0].app;
		}

		const blockers: UnshareBlocker[] = [];
		const addBlocker = (b: UnshareBlocker) => {
			if (!blockers.some((x) => x.kind === b.kind && x.ref === b.ref && x.reason === b.reason)) blockers.push(b);
		};

		// 1. Organisation Library blockers & edit permission blockers.
		for (const k of requiredKeys) {
			const mm = draft.meta.get(k);
			if (!mm) continue;
			if (mm.owner?.startsWith('org:') || orgImportedKeys.has(k)) {
				addBlocker({
					kind: 'org',
					ref: k,
					label: labelOf(k),
					reason: `'${labelOf(k)}' was imported from your organisation library and is owned by another workspace.`,
				});
			} else if (orgPublishedKeys.has(k)) {
				addBlocker({
					kind: 'org',
					ref: k,
					label: labelOf(k),
					reason: `'${labelOf(k)}' is offered in your organisation library. Remove it from the organisation library first.`,
				});
			}
		}

		// 2. Dependent app blockers (draft and/or live).
		const whereLabel = (w: 'draft' | 'live' | 'both') =>
			w === 'both' ? 'published and draft' : w === 'live' ? 'published' : 'draft';
		const dependentApps: UnsharePlan['dependentApps'] = [];
		for (const entry of requiredApps.values()) {
			const where: 'draft' | 'live' | 'both' = entry.draft && entry.live ? 'both' : entry.live ? 'live' : 'draft';
			dependentApps.push({ slug: entry.app.slug, name: entry.app.name, where });
			const isTarget = targetAppDef && entry.app.id === targetAppDef.id;
			if (!isTarget) {
				addBlocker({
					kind: 'app',
					ref: `app:${entry.app.slug}`,
					label: entry.app.name,
					where,
					reason: `Used by app "${entry.app.name}" (${whereLabel(where)}). Remove it from "${entry.app.name}" before unsharing.`,
				});
			}
		}
		dependentApps.sort((a, b) => a.name.localeCompare(b.name));

		// 3. Other workspace-shared Library asset blockers (reverse dependencies).
		const sharedAssetBlockersFor = (
			keysToCheck: Set<AssetKey>,
			excludeSet: Set<AssetKey>,
			ignoreOwnPipelineSources: boolean,
		) => {
			const out: UnshareBlocker[] = [];
			for (const [otherKey, otherMeta] of draft.meta) {
				if (otherMeta.scope !== 'workspace') continue;
				if (excludeSet.has(otherKey as AssetKey)) continue;
				if (otherMeta.kind === 'app') continue;
				if (otherMeta.kind === 'pipeline') {
					const pl = draft.pipelines.get(otherMeta.name);
					if (pl && keysToCheck.has(assetKey('table', pl.output))) {
						const otherLabel = labelOf(otherKey as AssetKey);
						out.push({
							kind: 'asset',
							ref: otherKey,
							label: otherLabel,
							reason: `Produced by shared data flow "${otherLabel}". Unshare the data flow instead.`,
						});
						continue;
					}
				}
				const deps = dependenciesOf(draft, otherMeta.kind, otherMeta.name);
				for (const d of deps) {
					if (!keysToCheck.has(d)) continue;
					// In `flow` mode, a shared pipeline is explicitly allowed to read private source tables.
					if (ignoreOwnPipelineSources && otherKey === key && otherMeta.kind === 'pipeline') {
						const pl = draft.pipelines.get(otherMeta.name);
						if (pl?.sources.some((s) => assetKey('table', s.table) === d)) continue;
					}
					const otherLabel = labelOf(otherKey as AssetKey);
					out.push({
						kind: 'asset',
						ref: otherKey,
						label: otherLabel,
						reason: `Shared ${KIND_WORDS[otherMeta.kind]} "${otherLabel}" depends on '${labelOf(d)}'.`,
					});
					break;
				}
			}
			return out;
		};

		for (const b of sharedAssetBlockersFor(requiredKeys, requiredKeys, downgradeFlowOnlySources)) {
			addBlocker(b);
		}

		// 4. Include optional companion keys in the unshare bundle only when they have zero blockers.
		const bundle = new Set<AssetKey>(requiredKeys);
		for (const optKey of optionalCompanionKeys) {
			if (bundle.has(optKey)) continue;
			const om = draft.meta.get(optKey);
			if (om?.scope !== 'workspace') continue;
			if (!canEditAsset(p, om)) continue;
			if (orgPublishedKeys.has(optKey) || orgImportedKeys.has(optKey)) continue;
			const optSet = new Set<AssetKey>([optKey]);
			const optApps = appsUsingKeys(optSet, false);
			const otherAppUses = [...optApps.values()].some((e) => !targetAppDef || e.app.id !== targetAppDef.id);
			if (otherAppUses) continue;
			const tentativeBundle = new Set<AssetKey>([...bundle, optKey]);
			if (sharedAssetBlockersFor(optSet, tentativeBundle, false).length > 0) continue;
			bundle.add(optKey);
		}

		const canUnshare =
			blockers.length === 0 &&
			[...requiredKeys].every((k) => {
				const mm = draft.meta.get(k);
				return mm ? canEditAsset(p, mm) : true;
			});

		return {
			key,
			kind,
			name,
			targetAppDef,
			plan: {
				asset: key,
				canUnshare,
				...(targetMode ? { mode: targetMode } : {}),
				bundle: sortByKind([...bundle]),
				targetApp: targetAppDef ? { slug: targetAppDef.slug, name: targetAppDef.name } : null,
				blockers,
				dependentApps,
			},
		};
	}

	/**
	 * Add a shared asset to an app with a range (`use_asset`). For a data type (or a shared data flow whose output
	 * data type is also shared), also scaffold the app's own list, detail and form views, and a navigation entry, so
	 * the app can show it straight away.
	 */
	async useAsset(
		p: Principal,
		appRef: string,
		ref: string,
		opts: { range?: string; scaffold?: boolean; origin?: Origin } = {},
	) {
		const { key, kind, name } = parseAssetRef(ref);
		const draft = await this.db.asMember(p).run((tx) => Snapshot.load(tx));
		const app = draft.requireApp(appRef);
		if (!isAppBuilder(p, app))
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can change it.');
		const m = draft.meta.get(key);
		if (m?.scope !== 'workspace' || !m.latest)
			throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}' in the Library.`);
		// A deprecated asset stays with the apps that already use it, but no new app takes it on.
		const deprecated = await this.db.asMember(p).run(async (tx) => (await assetStatus(tx)).get(key)?.deprecated);
		if (deprecated && !app.uses.some((u) => parseAssetRef(u.asset).key === key)) {
			const instead = deprecated.replacement ? ` Use ${splitKey(deprecated.replacement).name} instead.` : '';
			throw new ProblemError('validation', `${name} is being retired, so new apps can't add it.${instead}`);
		}
		const range = opts.range ?? caret(m.latest);
		if (!isRange(range)) throw new ProblemError('validation', `'${range}' is not a version range.`);
		const uses = [...app.uses.filter((u) => parseAssetRef(u.asset).key !== key), { asset: key, range }];
		const created: string[] = [];
		let navigation = app.navigation;

		// For a shared pipeline, also attach its shared output data type so the app can immediately show its rows.
		let scaffoldRtName: string | undefined = kind === 'recordType' ? name : undefined;
		if (kind === 'pipeline') {
			const pl = draft.pipelines.get(name);
			if (pl) {
				const outRtKey = assetKey('recordType', pl.output);
				const outRtMeta = draft.meta.get(outRtKey);
				if (outRtMeta?.scope === 'workspace' && outRtMeta.latest) {
					if (!uses.some((u) => parseAssetRef(u.asset).key === outRtKey)) {
						uses.push({ asset: outRtKey, range: caret(outRtMeta.latest) });
					}
					scaffoldRtName = pl.output;
				}
			}
		}

		if (scaffoldRtName && opts.scaffold !== false) {
			const rt = draft.recordType(scaffoldRtName);
			const table = rt && draft.table(rt.table);
			if (rt && table) {
				const prefix = app.slug.replace(/-/g, '_');
				const views = scaffoldViews(rt, table);
				const rename = (n: string) => `${prefix}_${n}`;
				views.list.open = { detailView: rename(views.detail.name), formView: rename(views.form.name) };
				for (const v of [views.form, views.detail, views.list]) {
					const vname = rename(v.name);
					if (draft.meta.has(`view:${vname}`)) continue;
					const { id: _id, ...input } = { ...v, name: vname };
					await this.definitions.put(p, 'view', vname, input as never, {
						origin: opts.origin ?? 'studio',
						summary: `Added ${v.kind} view of ${rt.pluralLabel} for ${app.name}`,
					});
					created.push(vname);
				}
				if (!navigation.some((n) => n.kind === 'view' && n.view === rename(views.list.name))) {
					navigation = [...navigation, { kind: 'view', view: rename(views.list.name), label: rt.pluralLabel }];
				}
			}
		}
		await this.definitions.put(
			p,
			'app',
			app.slug,
			{ uses, navigation },
			{ origin: opts.origin ?? 'studio', summary: `${app.name} now uses ${name} (${range})` },
		);
		// Claim the scaffolded views for this app straight away, so other apps never pick them up.
		await this.db.writeAs(p).run(async (tx) => {
			for (const v of created)
				await tx
					.updateTable('definitions')
					.set({ scope: app.id, owner: app.owner })
					.where('kind', '=', 'view')
					.where('name', '=', v)
					.execute();
		});
		return { app: app.slug, asset: key, range, createdViews: created };
	}

	/** The impact preview (§8.11): what publishing this asset's draft would do, without publishing. */
	async previewAssetChange(p: Principal, ref: string) {
		const { key, kind, name } = parseAssetRef(ref);
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (m?.scope !== 'workspace')
				throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}'.`);
			const prep = await this.prepareOne(tx, draft, m);
			if (!prep)
				return {
					asset: key,
					level: 'none' as const,
					words: levelWords('none'),
					current: m.latest,
					next: m.latest,
					items: [],
					dependents: [],
				};
			const dependents = await this.propagate(tx, p, draft, [prep], undefined);
			return {
				asset: key,
				level: prep.level,
				words: levelWords(prep.level),
				current: prep.from,
				next: prep.version,
				items: prep.items,
				dependents,
			};
		});
	}

	/** Publish a version of one shared asset from its own page (§8.7 "Publish"). Never blocked by its dependents. */
	async publishAsset(p: Principal, ref: string, opts: PublishOptions & { level?: Level } = {}) {
		const { key, kind, name } = parseAssetRef(ref);
		const queued: string[] = [];
		const result = await this.db.writeAs(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (m?.scope !== 'workspace')
				throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}'.`);
			if (!canEditAsset(p, m))
				throw new ProblemError(
					'forbidden',
					`Only the owner and editors of ${name} can publish it. Ask for a change instead.`,
				);
			const prep = await this.prepareOne(tx, draft, m, opts.level);
			if (!prep) return { asset: key, version: m.latest, level: 'none', impact: [] as DependentImpact[] };
			const errors = validateIn(draft, key);
			if (errors.length) throw validationProblem(errors);
			await this.commitAssetVersion(tx, p, prep, opts);
			const impact = await this.propagate(tx, p, draft, [prep], undefined, queued);
			return {
				asset: key,
				version: prep.version,
				from: prep.from,
				level: prep.level,
				words: levelWords(prep.level),
				items: prep.items,
				impact,
			};
		});
		await this.queueAutoUpdates(p, queued);
		await this.announcePublished();
		return result;
	}

	private async prepareOne(
		tx: Tx,
		draft: Snapshot,
		m: StoredDefinition,
		raise?: Level,
	): Promise<PreparedVersion | undefined> {
		const versions = await this.loadAssetVersions(tx, [m.id]);
		const latest = versions.find((v) => v.version === m.latest);
		const hash = contentHash(m.body);
		if (latest && latest.snapshot_hash === hash) return undefined;
		const before = latest ? authoredOf(draft, m.kind, latest.body) : undefined;
		const c = classifyChange(m.kind as never, before, authoredOf(draft, m.kind, m.body));
		if (c.level === 'none' && latest) return undefined;
		let level: Level = c.level === 'none' ? 'major' : c.level;
		if (raise && ['patch', 'minor', 'major'].indexOf(raise) > ['patch', 'minor', 'major'].indexOf(level)) level = raise;
		const version = bump(latest?.version, level);
		const dependencies = dependenciesOf(draft, m.kind, m.name)
			.filter((d) => draft.meta.get(d)?.scope === 'workspace')
			.map((d) => ({ asset: d, range: caret(draft.meta.get(d)?.latest ?? '1.0.0') }));
		return {
			key: `${m.kind}:${m.name}`,
			id: m.id,
			kind: m.kind,
			name: m.name,
			version,
			from: latest?.version,
			body: m.body,
			hash,
			level,
			items: c.items,
			dependencies,
		};
	}

	// Notices and upgrades --------------------------------------------------------------------------

	async listUpgrades(p: Principal, appRef?: string, status: string = 'open'): Promise<UpgradeNotice[]> {
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const app = appRef ? draft.requireApp(appRef) : undefined;
			let q = tx.selectFrom('upgrade_notices').selectAll().orderBy('created_at', 'desc');
			if (app) q = q.where('consumer_app', '=', app.id);
			if (status !== 'all') q = q.where('status', '=', status as never);
			const rows = await q.execute();
			const slug = (id: string) => [...draft.apps.values()].find((a) => a.id === id)?.slug ?? id;
			return rows.map((r) => ({
				id: r.id,
				kind: r.kind,
				app: slug(r.consumer_app),
				asset: r.asset,
				from: r.from_version,
				to: r.to_version,
				changes: r.changes as ChangeItem[],
				impactOnConsumer: r.impact as UpgradeNotice['impactOnConsumer'],
				suggestedFixes: r.suggested_fixes,
				status: r.status,
				createdAt: new Date(r.created_at).toISOString(),
			}));
		});
	}

	/**
	 * Plan an upgrade (`plan_upgrade`): move the range to the new major, and fix the app's own definitions that
	 * reference what the new version no longer has (columns, filters, sorts, form and detail cells, modes).
	 */
	async planUpgrade(
		p: Principal,
		noticeId: string,
	): Promise<
		UpgradePlan & { definitions: { kind: DefinitionKind; name: string; definition: Record<string, unknown> }[] }
	> {
		return this.db.asMember(p).run(async (tx) => {
			const notice = await tx.selectFrom('upgrade_notices').selectAll().where('id', '=', noticeId).executeTakeFirst();
			if (!notice) throw new ProblemError('notFound', `There is no upgrade notice '${noticeId}'.`);
			if (notice.kind === 'source_drift')
				throw new ProblemError(
					'validation',
					`${splitKey(notice.asset).name} changed in its own system, so there is no new version to move to. Take the fields it lost out of the app (update its data types and views), then dismiss the notice.`,
				);
			if (notice.kind === 'deprecated') {
				const replacement = (notice.impact as { replacement?: string | null }).replacement;
				throw new ProblemError(
					'validation',
					replacement
						? `${splitKey(notice.asset).name} is being retired, so there is no new version to move to. Switch the app to ${splitKey(replacement).name} instead (use_asset), then move its views over.`
						: `${splitKey(notice.asset).name} is being retired, so there is no new version to move to. The app keeps working as it is.`,
				);
			}
			const draft = await Snapshot.load(tx);
			const app = [...draft.apps.values()].find((a) => a.id === notice.consumer_app);
			if (!app) throw new ProblemError('notFound', 'The app of this notice no longer exists.');
			const m = draft.meta.get(notice.asset);
			const v =
				m &&
				(await tx
					.selectFrom('asset_versions')
					.select(['body'])
					.where('definition_id', '=', m.id)
					.where('version', '=', notice.to_version)
					.executeTakeFirst());
			if (!m || !v) throw new ProblemError('notFound', 'That version is no longer available.');
			// The app's draft, with the shared asset at the new version.
			const rows = [...draft.meta.values()].map((r) => (r.id === m.id ? { ...r, body: v.body } : r));
			const snap = new Snapshot(rows);
			const graph = appGraph(snap, app);
			const edits: UpgradePlan['edits'] = [];
			const definitions: { kind: DefinitionKind; name: string; definition: Record<string, unknown> }[] = [];
			for (const k of graph.local) {
				const { kind, name } = splitKey(k);
				if (kind !== 'view') continue;
				const view = snap.view(name);
				if (!view) continue;
				const fixed = fixView(view, snap);
				if (fixed.changes.length) {
					edits.push({ asset: k, description: `${view.label}: ${fixed.changes.join('; ')}` });
					definitions.push({ kind, name, definition: fixed.view as never });
				}
			}
			const range = caret(notice.to_version);
			edits.unshift({
				asset: notice.asset,
				description: `Use ${splitKey(notice.asset).name} ${range} (version ${notice.to_version})`,
			});
			// What would still be wrong after these edits.
			const fixedRows = rows.map((r) => {
				const d = definitions.find((x) => x.kind === r.kind && x.name === r.name);
				return d ? { ...r, body: snap.toStored(d.kind, d.definition) as Record<string, unknown> } : r;
			});
			const after = new Snapshot(fixedRows);
			const remaining = graph.local.flatMap((k) => validateIn(after, k, draft));
			return { notice: noticeId, app: app.slug, asset: notice.asset, range, edits, remaining, definitions };
		});
	}

	/** Write a plan to the app's draft (`apply_upgrade`). The app publishes when its owner asks. */
	async applyUpgrade(p: Principal, noticeId: string, opts: { origin?: Origin; host?: string; model?: string } = {}) {
		const plan = await this.planUpgrade(p, noticeId);
		for (const d of plan.definitions) {
			await this.definitions.put(p, d.kind, d.name, d.definition, {
				origin: opts.origin ?? 'studio',
				host: opts.host,
				model: opts.model,
				summary: `Upgrade: ${plan.edits.find((e) => e.asset === `${d.kind}:${d.name}`)?.description ?? d.name}`,
			});
		}
		const app = (await this.db.asMember(p).run((tx) => Snapshot.load(tx))).requireApp(plan.app);
		const uses = app.uses.map((u) => (parseAssetRef(u.asset).key === plan.asset ? { ...u, range: plan.range } : u));
		if (!uses.some((u) => parseAssetRef(u.asset).key === plan.asset))
			uses.push({ asset: plan.asset, range: plan.range });
		await this.definitions.put(
			p,
			'app',
			app.slug,
			{ uses },
			{
				origin: opts.origin ?? 'studio',
				host: opts.host,
				model: opts.model,
				summary: `Upgrade ${splitKey(plan.asset).name} to ${plan.range}`,
			},
		);
		return { ...plan, applied: true };
	}

	async dismissNotice(p: Principal, noticeId: string): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can dismiss upgrade notices.');
		await this.db
			.writeAs(p)
			.run((tx) =>
				tx
					.updateTable('upgrade_notices')
					.set({ status: 'dismissed', updated_at: new Date() })
					.where('id', '=', noticeId)
					.execute(),
			);
	}
}

/** The job that applies automatic updates, and how long it waits to gather publishes (§8.10). */
export const AUTO_UPDATE_JOB = 'app.auto-update';
export const AUTO_UPDATE_DELAY_SECONDS = 60;

interface PreparedVersion {
	key: string;
	id: string;
	kind: DefinitionKind;
	name: string;
	version: string;
	from?: string;
	body: Record<string, unknown>;
	hash: string;
	level: Level;
	items: ChangeItem[];
	dependencies: { asset: string; range: string }[];
}

/** Drop references a view makes to fields its data type no longer shows. */
export function fixView(view: ViewDef, snap: Snapshot): { view: ViewDef; changes: string[] } {
	const rt = snap.recordType(view.recordType);
	const table = rt && snap.table(rt.table);
	if (!rt || !table) return { view, changes: [] };
	const visible = new Set(rt.fields.filter((f) => f.visible).map((f) => f.field));
	const ok = (n: string | undefined) => !n || visible.has(n);
	const changes: string[] = [];
	const v = structuredClone(view);
	const note = (what: string, names: string[]) => {
		if (names.length) changes.push(`${what} ${[...new Set(names)].map((n) => `'${n}'`).join(', ')}`);
	};
	if (v.kind === 'list') {
		note(
			'removed column',
			v.columns.filter((c) => !ok(c.field)).map((c) => c.field),
		);
		v.columns = v.columns.filter((c) => ok(c.field));
		note(
			'removed sort on',
			(v.sort ?? []).filter((s) => !ok(s.field)).map((s) => s.field),
		);
		if (v.sort) v.sort = v.sort.filter((s) => ok(s.field));
		note(
			'removed quick filter',
			(v.userFilters ?? []).filter((f) => !ok(f)),
		);
		if (v.userFilters) v.userFilters = v.userFilters.filter((f) => ok(f));
		if (v.quickSearch) v.quickSearch = v.quickSearch.filter((f) => ok(f));
		if (v.board && !ok(v.board.groupField)) {
			note('removed board grouped by', [v.board.groupField]);
			v.board = undefined;
			v.modes = v.modes.filter((m) => m !== 'board');
		}
		if (v.calendar && !ok(v.calendar.startField)) {
			note('removed calendar on', [v.calendar.startField]);
			v.calendar = undefined;
			v.modes = v.modes.filter((m) => m !== 'calendar');
		}
		if (!v.modes.includes(v.defaultMode)) v.defaultMode = v.modes[0] ?? 'table';
		if (!v.modes.length) v.modes = ['table'];
	} else {
		const removed: string[] = [];
		v.sections = v.sections.map((s) => {
			if (s.kind !== 'fields') return s;
			const rows = s.layout.rows
				.map((r) => ({
					...r,
					cells: r.cells.filter((c) => {
						if (ok(c.field)) return true;
						removed.push(c.field as string);
						return false;
					}),
				}))
				.filter((r) => r.cells.length);
			return { ...s, layout: { ...s.layout, rows } };
		});
		note('removed field', removed);
		if (v.kind === 'detail' && v.header?.badges) {
			note(
				'removed badge',
				v.header.badges.filter((b) => !ok(b)),
			);
			v.header.badges = v.header.badges.filter((b) => ok(b));
		}
	}
	return { view: v, changes };
}
