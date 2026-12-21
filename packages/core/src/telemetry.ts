/**
 * Privacy-preserving platform telemetry service (ADR 0002, TELEMETRY.md).
 *
 * Single auditable entry point in `core` for:
 * - Workspace admin telemetry preferences (`workspaces.settings.telemetry`, audited in `audit_log`),
 * - Salted HMAC-SHA256 hashing of instance and workspace identifiers (never raw IDs, slugs, or emails),
 * - Strict envelope preparation and downgrade enforcement (`off` → nothing, `operational` → strips `outcomes`/`friction`),
 * - Bounded in-memory cache of the last sanitized payload emitted per workspace so workspace admins can inspect
 *   exactly what leaves their workspace.
 *
 * Imports no HTTP clients or vendor analytics SDKs: outbound delivery goes solely through `Host.telemetry`.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	effectiveTelemetryMode,
	emptyFrictionRollup,
	emptyHeadroomRollup,
	emptyHealthRollup,
	emptyOutcomeRollup,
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
	type TelemetryMetric,
	type TelemetryMode,
	type TelemetryWindow,
	telemetrySettingsOf,
	validationProblem,
	type WorkspaceTelemetryMode,
	WorkspaceTelemetrySettings,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';

export interface TelemetryServiceOptions {
	/** Stable identifier for this Sharable cell/instance; hashed before emission. */
	instanceId?: string;
	/** Secret salt for HMAC-SHA256 hashing of instance and workspace IDs; generated per process if omitted. */
	salt?: string;
	/** Semver version of this platform build (default `'0.1.0'`). */
	platformVersion?: string;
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

const MAX_CACHED_PAYLOADS = 500;

export class TelemetryService {
	private readonly salt: string;
	private readonly instanceHash: HashedId;
	private readonly platformVersion: string;
	private readonly lastByWorkspace = new Map<string, TelemetryEnvelope>();

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		opts: TelemetryServiceOptions = {},
	) {
		this.salt = opts.salt ?? randomBytes(32).toString('hex');
		this.platformVersion = opts.platformVersion ?? '0.1.0';
		this.instanceHash = this.hashId('instance', opts.instanceId ?? `${host.name}:default`);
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
	 * Drops immediately without validation overhead when host telemetry is `'off'`.
	 */
	recordMetric(metric: TelemetryMetric): void {
		if (this.hostMode === 'off' || !this.host.telemetry?.recordMetric) return;
		this.host.telemetry.recordMetric(parseTelemetryMetric(metric));
	}
}
