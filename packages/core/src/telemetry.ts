/**
 * Privacy-preserving platform telemetry service (ADR 0002, TELEMETRY.md).
 *
 * Single auditable entry point in `core` for:
 * - Workspace admin telemetry preferences (`workspaces.settings.telemetry`, audited in `audit_log`),
 * - Local-first health, outcome, friction & headroom aggregation (`workspaceHealth`) that works inside the instance
 *   even when outbound telemetry is `'off'`,
 * - Bounded in-process structural counters for API latency/5xx, rate-limit headroom, AI turn rounds/errors, and
 *   enum-only feedback tags (never storing prompts, record payloads, emails, or IPs),
 * - Salted HMAC-SHA256 hashing of instance and workspace identifiers,
 * - Strict envelope preparation, workspace opt-down enforcement, scheduled hourly rollup emission, and bounded
 *   `lastPayload` caching for workspace admin inspection.
 *
 * Imports no HTTP clients or vendor analytics SDKs: outbound delivery goes solely through `Host.telemetry`.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Db, Tx } from '@sharablework/database';
import {
	effectiveTelemetryMode,
	emptyFrictionRollup,
	emptyHeadroomRollup,
	emptyHealthRollup,
	emptyOutcomeRollup,
	type FeedbackTagCounts,
	FeedbackTagCounts as FeedbackTagCountsSchema,
	type FrictionRollup,
	type HashedId,
	type HeadroomRollup,
	type HealthRollup,
	isAdmin,
	type OutcomeRollup,
	type Principal,
	ProblemError,
	parseTelemetryEnvelope,
	parseTelemetryMetric,
	TELEMETRY_SCHEMA_VERSION,
	type TelemetryEnvelope,
	type TelemetryFeedbackTag,
	TelemetryFeedbackTagSchema,
	type TelemetryMetric,
	type TelemetryMode,
	type TelemetryWindow,
	telemetrySettingsOf,
	validationProblem,
	type WorkspaceTelemetryMode,
	WorkspaceTelemetrySettings,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import { audit } from './audit.ts';

export const TELEMETRY_ROLLUP_JOB = 'telemetry.rollup';

export interface TelemetryServiceOptions {
	/** Stable identifier for this Sharable cell/instance; hashed before emission. */
	instanceId?: string;
	/** Secret salt for HMAC-SHA256 hashing of instance and workspace IDs; generated per process if omitted. */
	salt?: string;
	/** Semver version of this platform build (default `'0.1.0'`). */
	platformVersion?: string;
	/** Live dropped-trail counter from `TrailStore`, for local and operational health visibility. */
	trailsDropped?: () => number;
}

export interface TelemetryStatus {
	hostMode: TelemetryMode;
	workspaceMode: WorkspaceTelemetryMode;
	effectiveMode: TelemetryMode;
	/** Exact last sanitized rollup envelope emitted for this workspace, or `null` if none yet / off. */
	lastPayload: TelemetryEnvelope | null;
}

export interface WorkspaceRollupInput {
	window: TelemetryWindow;
	outcomes?: Partial<OutcomeRollup>;
	friction?: Partial<FrictionRollup>;
	headroom?: Partial<HeadroomRollup>;
	health?: Partial<HealthRollup>;
}

export type HealthWindowKey = '1h' | '24h' | '7d';

export interface WorkspaceHealthSummary {
	/** Percentage of record trails that passed (`ok`) out of all trails in the window, or `null` if none. */
	saveSuccessPct: number | null;
	/** Percentage of decided MCP proposals that were confirmed, or `null` if none decided. */
	proposalAcceptancePct: number | null;
	/** Percentage of connector health probes that passed, or `null` if no probes ran. */
	connectorHealthPct: number | null;
	/** Percentage of API requests returning 5xx, or `null` if no requests recorded. */
	apiErrorRatePct: number | null;
}

/** Local-first Admin Health & Headroom snapshot; available to workspace admins even when outbound telemetry is `off`. */
export interface WorkspaceHealthReport {
	window: TelemetryWindow;
	outcomes: OutcomeRollup;
	friction: FrictionRollup;
	headroom: HeadroomRollup;
	health: HealthRollup;
	summary: WorkspaceHealthSummary;
}

export interface ApiObservation {
	surface: 'data_api' | 'admin_api' | 'builder_mcp' | 'app_mcp';
	status: number;
	durationMs: number;
}

export interface RateLimitObservation {
	callerKind: 'signed_in' | 'anonymous';
	count: number;
	limit: number;
	hit: boolean;
}

export interface AssistantTurnObservation {
	workspaceId: string;
	rounds: number;
	maxRounds: number;
	consecutiveToolErrorsPeak: number;
	stopReason: string;
	hitMaxRounds: boolean;
}

interface WorkspaceRuntimeCounters {
	aiToolErrorLoops: number;
	aiPlanRefusals: number;
	aiMaxRoundsPeak: number;
	aiMaxRoundsHitCount: number;
	aiMaxTokensTruncations: number;
	connectorConnectsStarted: number;
	connectorRateLimits: number;
	buildFailures: number;
	feedbackTags: FeedbackTagCounts;
}

const MAX_CACHED_PAYLOADS = 500;
const MAX_LATENCY_SAMPLES = 1000;
const MAX_WORKSPACE_COUNTERS = 1000;

function emptyWorkspaceCounters(): WorkspaceRuntimeCounters {
	return {
		aiToolErrorLoops: 0,
		aiPlanRefusals: 0,
		aiMaxRoundsPeak: 0,
		aiMaxRoundsHitCount: 0,
		aiMaxTokensTruncations: 0,
		connectorConnectsStarted: 0,
		connectorRateLimits: 0,
		buildFailures: 0,
		feedbackTags: FeedbackTagCountsSchema.parse({}),
	};
}

function percentile(sorted: number[], p: number): number | undefined {
	if (!sorted.length) return undefined;
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return Math.round(sorted[idx] * 10) / 10;
}

function ratioPct(numerator: number, denominator: number): number | null {
	if (denominator <= 0) return null;
	return Math.round((numerator / denominator) * 1000) / 10;
}

function windowDurationSeconds(window: HealthWindowKey): number {
	if (window === '1h') return 3600;
	if (window === '7d') return 7 * 86_400;
	return 86_400;
}

export class TelemetryService {
	private readonly salt: string;
	private readonly instanceHash: HashedId;
	private readonly platformVersion: string;
	private readonly trailsDropped: () => number;
	private readonly lastByWorkspace = new Map<string, TelemetryEnvelope>();

	// Bounded in-process structural counters (no PII, no record payloads, no user IDs).
	private apiRequestsTotal = 0;
	private api5xxCount = 0;
	private apiLatencies: number[] = [];
	private rateLimitSignedInPeakPct = 0;
	private rateLimitSignedInHits = 0;
	private rateLimitAnonPeakPct = 0;
	private rateLimitAnonHits = 0;
	private readonly byWorkspace = new Map<string, WorkspaceRuntimeCounters>();

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		opts: TelemetryServiceOptions = {},
	) {
		this.salt = opts.salt ?? randomBytes(32).toString('hex');
		this.platformVersion = opts.platformVersion ?? '0.1.0';
		this.trailsDropped = opts.trailsDropped ?? (() => 0);
		this.instanceHash = this.hashId('instance', opts.instanceId ?? `${host.name}:default`);

		host.jobs.handle(TELEMETRY_ROLLUP_JOB, async () => {
			await this.runHourlyRollups();
		});
	}

	/** Schedule the hourly rollup job across API tasks. Safe to call when telemetry is `off` (job is a no-op). */
	async start(): Promise<void> {
		await this.host.jobs.schedule(TELEMETRY_ROLLUP_JOB, '5 * * * *');
	}

	/** Active host-level telemetry mode; `'off'` when the port is absent or disabled. */
	get hostMode(): TelemetryMode {
		return this.host.telemetry?.mode ?? 'off';
	}

	/** Deterministic, non-reversible HMAC-SHA256 identifier matching `HashedId` (`hmac_<32 hex chars>`). */
	hashId(scope: 'instance' | 'workspace', rawId: string): HashedId {
		const hex = createHmac('sha256', this.salt).update(`${scope}:${rawId}`).digest('hex').slice(0, 32);
		return `hmac_${hex}`;
	}

	private requireAdmin(p: Principal): void {
		if (!isAdmin(p) || !p.memberId || p.apiKey) {
			throw new ProblemError('forbidden', 'Only workspace admins can inspect or change telemetry settings.');
		}
	}

	private workspaceCounters(workspaceId: string): WorkspaceRuntimeCounters {
		let c = this.byWorkspace.get(workspaceId);
		if (!c) {
			if (this.byWorkspace.size >= MAX_WORKSPACE_COUNTERS) {
				const oldest = this.byWorkspace.keys().next().value;
				if (oldest !== undefined) this.byWorkspace.delete(oldest);
			}
			c = emptyWorkspaceCounters();
			this.byWorkspace.set(workspaceId, c);
		}
		return c;
	}

	private async workspaceModeOf(workspaceId: string): Promise<WorkspaceTelemetryMode> {
		const row = await this.db
			.systemRead('telemetry-workspace-settings')
			.run((tx) => tx.selectFrom('workspaces').select('settings').where('id', '=', workspaceId).executeTakeFirst());
		return telemetrySettingsOf(row?.settings).mode;
	}

	private rememberPayload(workspaceId: string, envelope: TelemetryEnvelope): void {
		if (this.lastByWorkspace.has(workspaceId)) this.lastByWorkspace.delete(workspaceId);
		else if (this.lastByWorkspace.size >= MAX_CACHED_PAYLOADS) {
			const oldest = this.lastByWorkspace.keys().next().value;
			if (oldest !== undefined) this.lastByWorkspace.delete(oldest);
		}
		this.lastByWorkspace.set(workspaceId, envelope);
	}

	// ---------------------------------------------------------------------------------------------
	// In-process structural observers (always populate local Admin Health & Headroom; forward metrics
	// only when hostMode !== 'off')
	// ---------------------------------------------------------------------------------------------

	/** Observe one API/MCP request's surface, HTTP status and latency (never URLs, headers or bodies). */
	observeApiRequest(obs: ApiObservation): void {
		const ms = Math.max(0, Math.round(obs.durationMs * 10) / 10);
		this.apiRequestsTotal += 1;
		if (obs.status >= 500) this.api5xxCount += 1;
		if (this.apiLatencies.length >= MAX_LATENCY_SAMPLES) this.apiLatencies.shift();
		this.apiLatencies.push(ms);

		this.recordMetric({
			name: 'api.request.duration_ms',
			value: ms,
			unit: 'ms',
			tags: { surface: obs.surface },
		});
		if (obs.status >= 500) {
			this.recordMetric({
				name: 'api.request.error_5xx',
				value: 1,
				unit: 'count',
				tags: { surface: obs.surface },
			});
		}
	}

	/** Observe rate-limit headroom utilization and 429 hits (never caller IPs or credentials). */
	observeRateLimit(obs: RateLimitObservation): void {
		const pct = obs.limit > 0 ? Math.round((obs.count / obs.limit) * 100) : 0;
		if (obs.callerKind === 'signed_in') {
			if (pct > this.rateLimitSignedInPeakPct) this.rateLimitSignedInPeakPct = pct;
			if (obs.hit) this.rateLimitSignedInHits += 1;
		} else {
			if (pct > this.rateLimitAnonPeakPct) this.rateLimitAnonPeakPct = pct;
			if (obs.hit) this.rateLimitAnonHits += 1;
		}
		if (pct >= 70) {
			this.recordMetric({
				name: 'api.rate_limit.peak_pct',
				value: pct,
				unit: 'pct',
				tags: { callerKind: obs.callerKind },
			});
		}
		if (obs.hit) {
			this.recordMetric({
				name: 'api.rate_limit.hit',
				value: 1,
				unit: 'count',
				tags: { callerKind: obs.callerKind },
			});
		}
	}

	/** Observe structural metadata from one finished Studio assistant turn (never prompts or replies). */
	observeAssistantTurn(obs: AssistantTurnObservation): void {
		const c = this.workspaceCounters(obs.workspaceId);
		if (obs.rounds > c.aiMaxRoundsPeak) c.aiMaxRoundsPeak = obs.rounds;
		if (obs.hitMaxRounds) c.aiMaxRoundsHitCount += 1;
		if (obs.stopReason === 'max_tokens') c.aiMaxTokensTruncations += 1;
		if (obs.stopReason === 'refusal') c.aiPlanRefusals += 1;
		if (obs.consecutiveToolErrorsPeak >= 3) c.aiToolErrorLoops += 1;

		this.recordMetric({
			name: 'assistant.turn.rounds',
			value: obs.rounds,
			unit: 'count',
			tags: { surface: 'studio' },
		});
		if (obs.stopReason === 'max_tokens') {
			this.recordMetric({
				name: 'assistant.turn.max_tokens',
				value: 1,
				unit: 'count',
				tags: { surface: 'studio' },
			});
		}
		if (obs.consecutiveToolErrorsPeak >= 3) {
			this.recordMetric({
				name: 'assistant.turn.tool_error_loop',
				value: 1,
				unit: 'count',
				tags: { surface: 'studio' },
			});
		}
	}

	/** Record one optional structured feedback tag (fixed enum only; never free-form text). */
	observeFeedbackTag(p: Principal, input: unknown): { recorded: TelemetryFeedbackTag } {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can record feedback.');
		const rawTag = (input as { tag?: unknown } | null | undefined)?.tag;
		const parsed = TelemetryFeedbackTagSchema.safeParse(rawTag);
		if (!parsed.success) {
			throw validationProblem(
				[{ path: 'tag', code: 'invalid', message: 'Choose a valid feedback tag.' }],
				'That feedback tag is not recognised.',
			);
		}
		const c = this.workspaceCounters(p.workspaceId);
		c.feedbackTags[parsed.data] += 1;
		return { recorded: parsed.data };
	}

	/** Observe an initiated connector OAuth / sign-in flow (never credentials or URLs). */
	observeConnectorStart(workspaceId: string): void {
		this.workspaceCounters(workspaceId).connectorConnectsStarted += 1;
	}

	/** Observe an upstream connector rate-limit response (`rate_limited`). */
	observeConnectorRateLimit(
		workspaceId: string,
		connectorKind:
			| 'salesforce'
			| 'google_sheets'
			| 'airtable'
			| 'snowflake'
			| 'supabase'
			| 'rest'
			| 'code'
			| 'other' = 'other',
	): void {
		this.workspaceCounters(workspaceId).connectorRateLimits += 1;
		this.recordMetric({
			name: 'connector.rate_limited',
			value: 1,
			unit: 'count',
			tags: { connectorKind },
		});
	}

	/** Observe a failed customer code build (function/connector/component). */
	observeBuildFailure(workspaceId: string): void {
		this.workspaceCounters(workspaceId).buildFailures += 1;
	}

	// ---------------------------------------------------------------------------------------------
	// Workspace Admin settings & payload inspection
	// ---------------------------------------------------------------------------------------------

	/** Current telemetry posture and last sanitized payload for a workspace (workspace admins only). */
	async status(p: Principal): Promise<TelemetryStatus> {
		this.requireAdmin(p);
		const row = await this.db
			.forWorkspace(p, 'read-telemetry-settings')
			.run((tx) =>
				tx.selectFrom('workspaces').select('settings').where('id', '=', p.workspaceId).executeTakeFirstOrThrow(),
			);
		const workspaceMode = telemetrySettingsOf(row.settings).mode;
		const effectiveMode = effectiveTelemetryMode(this.hostMode, workspaceMode);
		return {
			hostMode: this.hostMode,
			workspaceMode,
			effectiveMode,
			lastPayload: effectiveMode === 'off' ? null : (this.lastByWorkspace.get(p.workspaceId) ?? null),
		};
	}

	/**
	 * Update a workspace's telemetry preference (`'operational'` or `'outcomes'`, admins only).
	 * Switching down to `'operational'` immediately prevents product outcome and friction rollups from leaving this
	 * workspace and clears any cached tier-2 payload preview.
	 */
	async setWorkspaceSettings(p: Principal, input: unknown): Promise<TelemetryStatus> {
		this.requireAdmin(p);
		const parsed = WorkspaceTelemetrySettings.safeParse(input ?? {});
		if (!parsed.success) {
			throw validationProblem(
				parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })),
				"Choose 'operational' or 'outcomes' for workspace telemetry.",
			);
		}
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('settings')
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			await tx
				.updateTable('workspaces')
				.set({ settings: JSON.stringify({ ...row.settings, telemetry: parsed.data }) as never })
				.where('id', '=', p.workspaceId)
				.execute();
			await audit(tx, p, {
				action: 'workspace.telemetry',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { mode: parsed.data.mode },
			});
		});
		if (parsed.data.mode === 'operational') {
			const cached = this.lastByWorkspace.get(p.workspaceId);
			if (cached?.tier === 'outcomes') this.lastByWorkspace.delete(p.workspaceId);
		}
		return this.status(p);
	}

	// ---------------------------------------------------------------------------------------------
	// Local-first Postgres Rollup Aggregator (works even when outbound telemetry is 'off')
	// ---------------------------------------------------------------------------------------------

	/**
	 * Compute a live Health, Outcomes, Friction & Headroom snapshot for a workspace (admins only).
	 * Runs strictly inside the instance via RLS-scoped queries — works identically when outbound telemetry is `'off'`.
	 */
	async workspaceHealth(p: Principal, windowKey: HealthWindowKey = '24h'): Promise<WorkspaceHealthReport> {
		this.requireAdmin(p);
		const durationSeconds = windowDurationSeconds(windowKey);
		const now = this.host.clock.now();
		const since = new Date(now.getTime() - durationSeconds * 1000);
		return this.aggregateWorkspace(p.workspaceId, since, durationSeconds, p);
	}

	private async aggregateWorkspace(
		workspaceId: string,
		since: Date,
		durationSeconds: number,
		principal?: Principal,
	): Promise<WorkspaceHealthReport> {
		const now = this.host.clock.now();
		const d7Since = new Date(now.getTime() - 7 * 86_400_000);
		const d30Since = new Date(now.getTime() - 30 * 86_400_000);

		const queryDb = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
			principal
				? this.db.forWorkspace(principal, 'telemetry-health').run(fn)
				: this.db.systemRead('telemetry-rollup').run(fn);

		const dbData = await queryDb(async (tx) => {
			const buildsStartedRow = await tx
				.selectFrom('assistant_conversations')
				.select(sql<number>`count(*)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('created_at', '>=', since)
				.executeTakeFirst();
			const buildsPublishedRow = await tx
				.selectFrom('app_versions')
				.select(sql<number>`count(*)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('created_at', '>=', since)
				.executeTakeFirst();
			const appsPublishedRow = await tx
				.selectFrom('app_live')
				.select(sql<number>`count(distinct app_id)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.executeTakeFirst();
			const ttfpaRows = await tx
				.selectFrom('app_versions')
				.innerJoin('definitions', (join) =>
					join
						.onRef('definitions.workspace_id', '=', 'app_versions.workspace_id')
						.onRef('definitions.id', '=', 'app_versions.app_id'),
				)
				.select(
					sql<number>`greatest(0, extract(epoch from (app_versions.created_at - definitions.created_at)))::float8`.as(
						'sec',
					),
				)
				.where('app_versions.workspace_id', '=', workspaceId)
				.where('app_versions.number', '=', 1)
				.where('app_versions.created_at', '>=', since)
				.execute();
			const trailOutcomeRows = await tx
				.selectFrom('record_trails')
				.select(['outcome', sql<number>`count(*)::int`.as('n')])
				.where('workspace_id', '=', workspaceId)
				.where('started_at', '>=', since)
				.groupBy('outcome')
				.execute();
			const retryBurstRes = await sql<{ n: number }>`
				select count(*)::int as n from (
					select principal, stopped_at, date_trunc('minute', started_at) as bucket
					from record_trails
					where workspace_id = ${workspaceId}
						and started_at >= ${since}
						and outcome in ('refused', 'conflict')
						and stopped_at is not null
					group by principal, stopped_at, date_trunc('minute', started_at)
					having count(*) >= 3
				) bursts
			`.execute(tx);
			const activeAppsD7Row = await tx
				.selectFrom('record_trails')
				.select(sql<number>`count(distinct app)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('started_at', '>=', d7Since)
				.where('app', '!=', '')
				.where('principal_kind', 'in', ['member', 'guest', 'public', 'apiKey'])
				.executeTakeFirst();
			const activeAppsD30Row = await tx
				.selectFrom('record_trails')
				.select(sql<number>`count(distinct app)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('started_at', '>=', d30Since)
				.where('app', '!=', '')
				.where('principal_kind', 'in', ['member', 'guest', 'public', 'apiKey'])
				.executeTakeFirst();
			const proposalRows = await tx
				.selectFrom('proposals')
				.select(['status', sql<number>`count(*)::int`.as('n')])
				.where('workspace_id', '=', workspaceId)
				.where('created_at', '>=', since)
				.groupBy('status')
				.execute();
			const connectionsCompletedRow = await tx
				.selectFrom('connections')
				.select(sql<number>`count(*)::int`.as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('status', '=', 'active')
				.where('created_at', '>=', since)
				.executeTakeFirst();
			const probeRows = await tx
				.selectFrom('connector_probes')
				.select(['ok', sql<number>`count(*)::int`.as('n')])
				.where('workspace_id', '=', workspaceId)
				.where('at', '>=', since)
				.groupBy('ok')
				.execute();
			const rapidRollbackRes = await sql<{ n: number }>`
				select count(*)::int as n
				from audit_log rb
				where rb.workspace_id = ${workspaceId}
					and rb.action = 'app.rollback'
					and rb.at >= ${since}
					and exists (
						select 1 from audit_log pub
						where pub.workspace_id = rb.workspace_id
							and pub.action = 'app.publish'
							and pub.target_id = rb.target_id
							and pub.at <= rb.at
							and pub.at >= rb.at - interval '15 minutes'
					)
			`.execute(tx);
			const failedFunctionRows = await tx
				.selectFrom('function_runs')
				.select('error')
				.where('workspace_id', '=', workspaceId)
				.where('status', '=', 'failed')
				.where('started_at', '>=', since)
				.limit(500)
				.execute();

			return {
				buildsStarted: Number(buildsStartedRow?.n ?? 0),
				buildsPublished: Number(buildsPublishedRow?.n ?? 0),
				appsPublishedTotal: Number(appsPublishedRow?.n ?? 0),
				ttfpaSeconds: ttfpaRows.map((r) => Number(r.sec)).filter((n) => Number.isFinite(n) && n >= 0),
				trailOutcomeRows,
				saveRetryBursts: Number(retryBurstRes.rows[0]?.n ?? 0),
				appsActiveD7: Number(activeAppsD7Row?.n ?? 0),
				appsActiveD30: Number(activeAppsD30Row?.n ?? 0),
				proposalRows,
				connectionsCompleted: Number(connectionsCompletedRow?.n ?? 0),
				probeRows,
				rapidRollbacks: Number(rapidRollbackRes.rows[0]?.n ?? 0),
				failedFunctionRows,
			};
		});

		// System-level operational counters (abandoned OAuth states + pg-boss queue health), degraded safely to 0.
		const connectorOauthAbandons = await this.db
			.systemRead('telemetry-oauth-abandons')
			.run((tx) =>
				tx
					.selectFrom('connection_states')
					.select(sql<number>`count(*)::int`.as('n'))
					.where('workspace_id', '=', workspaceId)
					.where('expires_at', '<=', now)
					.where('expires_at', '>=', since)
					.executeTakeFirst(),
			)
			.then((r) => Number(r?.n ?? 0))
			.catch(() => 0);

		const jobHealth = await this.db
			.systemRead('telemetry-pgboss-health')
			.run(async (tx) => {
				const failed = await sql<{ n: number }>`
					select count(*)::int as n from pgboss.job
					where state = 'failed' and completed_on >= ${since}
				`.execute(tx);
				const lag = await sql<{ lag: number | null }>`
					select max(extract(epoch from (now() - start_after)))::float8 as lag
					from pgboss.job
					where state = 'created' and start_after <= now()
				`.execute(tx);
				return {
					failedJobs: Number(failed.rows[0]?.n ?? 0),
					jobQueueMaxLagSec: Math.max(0, Math.round(Number(lag.rows[0]?.lag ?? 0) * 10) / 10),
				};
			})
			.catch(() => ({ failedJobs: 0, jobQueueMaxLagSec: 0 }));

		const trailCounts = { ok: 0, refused: 0, conflict: 0, error: 0 };
		for (const row of dbData.trailOutcomeRows) {
			if (row.outcome in trailCounts) {
				trailCounts[row.outcome as keyof typeof trailCounts] = Number(row.n ?? 0);
			}
		}

		let mcpCreated = 0;
		let mcpConfirmed = 0;
		let mcpDismissed = 0;
		let mcpExpired = 0;
		for (const row of dbData.proposalRows) {
			const n = Number(row.n ?? 0);
			mcpCreated += n;
			if (row.status === 'confirmed') mcpConfirmed += n;
			else if (row.status === 'dismissed') mcpDismissed += n;
			else if (row.status === 'expired') mcpExpired += n;
		}

		let probesPassed = 0;
		let probesFailed = 0;
		for (const row of dbData.probeRows) {
			if (row.ok) probesPassed += Number(row.n ?? 0);
			else probesFailed += Number(row.n ?? 0);
		}

		let functionTimeouts = 0;
		let functionEgressBlocks = 0;
		for (const row of dbData.failedFunctionRows) {
			const msg = (row.error ?? '').toLowerCase();
			if (msg.includes('timed out') || msg.includes('timeout')) functionTimeouts += 1;
			if (msg.includes('egress') || msg.includes('host is not allowed') || msg.includes('not permitted'))
				functionEgressBlocks += 1;
		}

		const wsCounters = this.byWorkspace.get(workspaceId) ?? emptyWorkspaceCounters();
		const hasFeedback = Object.values(wsCounters.feedbackTags).some((n) => n > 0);
		const sortedLatencies = [...this.apiLatencies].sort((a, b) => a - b);
		const sortedTtfpa = [...dbData.ttfpaSeconds].sort((a, b) => a - b);
		const ttfpaMedianSec = percentile(sortedTtfpa, 50);

		const outcomes: OutcomeRollup = {
			...emptyOutcomeRollup(),
			buildsStarted: dbData.buildsStarted,
			buildsPublished: dbData.buildsPublished,
			...(ttfpaMedianSec !== undefined ? { ttfpaMedianSec } : {}),
			appsPublishedTotal: dbData.appsPublishedTotal,
			appsActiveNonBuilderD7: dbData.appsActiveD7,
			appsActiveNonBuilderD30: dbData.appsActiveD30,
			mcpProposalsCreated: mcpCreated,
			mcpProposalsConfirmed: mcpConfirmed,
			mcpProposalsDismissed: mcpDismissed,
			mcpProposalsExpired: mcpExpired,
			connectorConnectsStarted: wsCounters.connectorConnectsStarted,
			connectorConnectsCompleted: dbData.connectionsCompleted,
		};

		const friction: FrictionRollup = {
			...emptyFrictionRollup(),
			aiToolErrorLoops: wsCounters.aiToolErrorLoops,
			aiPlanRefusals: wsCounters.aiPlanRefusals,
			rapidRollbacks: dbData.rapidRollbacks,
			trailPassed: trailCounts.ok,
			trailRefused: trailCounts.refused,
			trailConflict: trailCounts.conflict,
			trailError: trailCounts.error,
			saveRetryBursts: dbData.saveRetryBursts,
			connectorOauthAbandons,
			...(hasFeedback ? { feedbackTags: { ...wsCounters.feedbackTags } } : {}),
		};

		const headroom: HeadroomRollup = {
			...emptyHeadroomRollup(),
			rateLimitSignedInPeakPct: this.rateLimitSignedInPeakPct,
			rateLimitSignedInHits: this.rateLimitSignedInHits,
			rateLimitAnonPeakPct: this.rateLimitAnonPeakPct,
			rateLimitAnonHits: this.rateLimitAnonHits,
			aiMaxRoundsPeak: wsCounters.aiMaxRoundsPeak,
			aiMaxRoundsHitCount: wsCounters.aiMaxRoundsHitCount,
			aiMaxTokensTruncations: wsCounters.aiMaxTokensTruncations,
			jobQueueMaxLagSec: jobHealth.jobQueueMaxLagSec,
			failedJobs: jobHealth.failedJobs,
			functionTimeouts,
			functionEgressBlocks,
			connectorRateLimits: wsCounters.connectorRateLimits,
			buildFailures: wsCounters.buildFailures,
		};

		const p50 = percentile(sortedLatencies, 50);
		const p95 = percentile(sortedLatencies, 95);
		const p99 = percentile(sortedLatencies, 99);
		const health: HealthRollup = {
			...emptyHealthRollup(),
			apiRequestsTotal: this.apiRequestsTotal,
			api5xxCount: this.api5xxCount,
			...(p50 !== undefined ? { apiLatencyP50Ms: p50 } : {}),
			...(p95 !== undefined ? { apiLatencyP95Ms: p95 } : {}),
			...(p99 !== undefined ? { apiLatencyP99Ms: p99 } : {}),
			trailsDropped: this.trailsDropped(),
			connectorProbesPassed: probesPassed,
			connectorProbesFailed: probesFailed,
		};

		const totalTrails = trailCounts.ok + trailCounts.refused + trailCounts.conflict + trailCounts.error;
		const decidedProposals = mcpConfirmed + mcpDismissed + mcpExpired;
		const totalProbes = probesPassed + probesFailed;

		return {
			window: { start: since.toISOString().replace(/\.\d{3}Z$/, 'Z'), durationSeconds },
			outcomes,
			friction,
			headroom,
			health,
			summary: {
				saveSuccessPct: ratioPct(trailCounts.ok, totalTrails),
				proposalAcceptancePct: ratioPct(mcpConfirmed, decidedProposals),
				connectorHealthPct: ratioPct(probesPassed, totalProbes),
				apiErrorRatePct: ratioPct(this.api5xxCount, this.apiRequestsTotal),
			},
		};
	}

	/**
	 * Hourly scheduled job: aggregates the previous hour for every workspace and emits sanitized envelopes through
	 * `Host.telemetry`, honoring both the host kill switch and each workspace's opt-down preference.
	 * Returns the number of envelopes emitted (`0` immediately when `hostMode === 'off'`).
	 */
	async runHourlyRollups(): Promise<number> {
		if (this.hostMode === 'off' || !this.host.telemetry) return 0;
		const now = this.host.clock.now();
		const since = new Date(now.getTime() - 3600_000);
		const workspaces = await this.db
			.systemRead('telemetry-list-workspaces')
			.run((tx) => tx.selectFrom('workspaces').select(['id', 'settings']).execute());

		let emitted = 0;
		for (const ws of workspaces) {
			const report = await this.aggregateWorkspace(ws.id, since, 3600);
			const workspaceMode = telemetrySettingsOf(ws.settings).mode;
			const envelope = this.prepareWorkspaceRollup(ws.id, workspaceMode, {
				window: report.window,
				outcomes: report.outcomes,
				friction: report.friction,
				headroom: report.headroom,
				health: report.health,
			});
			if (!envelope) continue;
			this.rememberPayload(ws.id, envelope);
			await this.host.telemetry.emitRollup(envelope);
			emitted += 1;
		}
		return emitted;
	}

	// ---------------------------------------------------------------------------------------------
	// Envelope preparation & emission
	// ---------------------------------------------------------------------------------------------

	/**
	 * Build and strictly validate a `sharable.telemetry.v1` rollup envelope for one workspace, honoring both host and
	 * workspace modes. Returns `null` when effective telemetry is `'off'`.
	 */
	prepareWorkspaceRollup(
		workspaceId: string,
		workspaceMode: WorkspaceTelemetryMode,
		input: WorkspaceRollupInput,
	): TelemetryEnvelope | null {
		const effective = effectiveTelemetryMode(this.hostMode, workspaceMode);
		if (effective === 'off') return null;

		const base = {
			schema: TELEMETRY_SCHEMA_VERSION,
			window: input.window,
			instanceHash: this.instanceHash,
			workspaceHash: this.hashId('workspace', workspaceId),
			platformVersion: this.platformVersion,
			hostKind: this.host.name,
			headroom: { ...emptyHeadroomRollup(), ...(input.headroom ?? {}) },
			health: { ...emptyHealthRollup(), ...(input.health ?? {}) },
		};

		if (effective === 'operational') {
			return parseTelemetryEnvelope({ ...base, tier: 'operational' });
		}

		return parseTelemetryEnvelope({
			...base,
			tier: 'outcomes',
			outcomes: { ...emptyOutcomeRollup(), ...(input.outcomes ?? {}) },
			friction: { ...emptyFrictionRollup(), ...(input.friction ?? {}) },
		});
	}

	/**
	 * Prepare and emit a workspace rollup through `Host.telemetry`.
	 * Short-circuits immediately with zero database reads or network calls when host telemetry is `'off'`.
	 */
	async emitWorkspaceRollup(workspaceId: string, input: WorkspaceRollupInput): Promise<TelemetryEnvelope | null> {
		if (this.hostMode === 'off' || !this.host.telemetry) return null;
		const workspaceMode = await this.workspaceModeOf(workspaceId);
		const envelope = this.prepareWorkspaceRollup(workspaceId, workspaceMode, input);
		if (!envelope) return null;
		this.rememberPayload(workspaceId, envelope);
		await this.host.telemetry.emitRollup(envelope);
		return envelope;
	}

	/**
	 * Forward one strictly allowlisted operational/headroom metric to `Host.telemetry`.
	 * Drops immediately without validation overhead when neither Sharable telemetry nor an operator OTLP sink is active.
	 */
	recordMetric(metric: TelemetryMetric): void {
		const sink = this.host.telemetry;
		if (!sink?.recordMetric || (this.hostMode === 'off' && !sink.hasMetricsSink)) return;
		sink.recordMetric(parseTelemetryMetric(metric));
	}
}
