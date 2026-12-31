// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Platform telemetry contract & kill-switch integration tests (ADR 0002, TELEMETRY.md):
 * - Default local/test host (`mode: 'off'`) emits zero rollups or metrics.
 * - Hosted `outcomes` mode emits strictly schema-validated rollups with HMAC-hashed IDs and exposes `lastPayload`
 *   to workspace admins via `GET /api/admin/v1/w/:ws/telemetry`.
 * - Workspace admins can switch off `outcomes` down to `operational` via `PUT /api/admin/v1/w/:ws/telemetry`
 *   (audited in `audit_log`), stripping `outcomes` and `friction` from all subsequent rollups.
 * - Non-admin members cannot read or modify telemetry settings (403).
 */
import { createRecordingTelemetry } from '@sharablework/platform-local';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

const WINDOW = { start: '2026-12-21T14:00:00Z', durationSeconds: 3600 };

describe('platform telemetry — self-hosted kill switch (default off)', () => {
	let env: TestEnv;
	let admin: Client;
	let wsSlug: string;
	let wsId: string;

	beforeAll(async () => {
		env = await startTestEnv({ ops: { operatorEmails: ['selfhost-admin@example.com'] } });
		admin = await signUp(env, 'selfhost-admin@example.com', 'Sam Selfhost');
		const meRes = (await admin.request('GET', '/api/me')).body;
		expect(meRes.isPlatformAdmin).toBe(true);
		const me = meRes.workspaces[0];
		wsSlug = me.slug;
		wsId = me.id;
	}, 120_000);

	afterAll(async () => {
		await env?.stop();
	});

	it('defaults host telemetry to off and emits nothing outbound', async () => {
		expect(env.server.core.telemetry.hostMode).toBe('off');

		const emitted = await env.server.core.telemetry.emitWorkspaceRollup(wsId, {
			window: WINDOW,
			outcomes: { buildsStarted: 3, buildsPublished: 2 },
			friction: { aiToolErrorLoops: 1 },
			headroom: { rateLimitSignedInPeakPct: 50 },
			health: { apiRequestsTotal: 100 },
		});
		expect(emitted).toBeNull();

		const status = await admin.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry`);
		expect(status.status).toBe(200);
		expect(status.body).toEqual({
			hostMode: 'off',
			workspaceMode: 'outcomes',
			effectiveMode: 'off',
			lastPayload: null,
		});

		expect(await env.server.core.telemetry.runHourlyRollups()).toBe(0);
	});

	it('still powers local Admin Health & Headroom and enum-only feedback when outbound telemetry is off', async () => {
		const { seedCrm } = await import('@sharablework/api');
		const principal = await env.server.core.workspaces.principalFor(admin.userId, wsSlug);
		await seedCrm(env.server.core, principal);
		const pub = await admin.request('POST', `/api/admin/v1/w/${wsSlug}/apps/crm/publish`, { note: 'v1' });
		expect(pub.status).toBeLessThan(300);

		// Drive one passing read trail and three consecutive refused write trails (triggers saveRetryBursts).
		const listRes = await admin.request('GET', `/api/w/${wsSlug}/apps/crm/v1/deal?limit=1`);
		expect(listRes.status).toBe(200);
		for (let i = 0; i < 3; i++) {
			const badWrite = await admin.request('POST', `/api/w/${wsSlug}/apps/crm/v1/deal`, { amount: -100 });
			expect(badWrite.status).toBe(422);
		}
		await env.server.core.trails.flush();

		// Publish a v2 and immediately roll back to v1 (< 15 min) to verify rapidRollbacks detection.
		const pub2 = await admin.request('POST', `/api/admin/v1/w/${wsSlug}/apps/crm/publish`, { note: 'v2' });
		expect(pub2.status).toBeLessThan(300);
		const rb = await admin.request('POST', `/api/admin/v1/w/${wsSlug}/apps/crm/rollback`, { number: 1 });
		expect(rb.status).toBeLessThan(300);

		// Record a valid structured feedback tag and verify invalid/free-text tags are rejected.
		const goodTag = await admin.request('POST', `/api/admin/v1/w/${wsSlug}/telemetry/feedback`, { tag: 'too_slow' });
		expect(goodTag.status).toBe(201);
		expect(goodTag.body).toEqual({ recorded: 'too_slow' });

		const badTag = await admin.request('POST', `/api/admin/v1/w/${wsSlug}/telemetry/feedback`, {
			tag: 'customer free text pii@example.com',
		});
		expect(badTag.status).toBe(422);

		const health = await admin.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry/health?window=1h`);
		expect(health.status).toBe(200);
		expect(health.body.window.durationSeconds).toBe(3600);
		expect(health.body.outcomes.appsPublishedTotal).toBeGreaterThanOrEqual(1);
		expect(health.body.outcomes.buildsPublished).toBeGreaterThanOrEqual(2);
		expect(health.body.outcomes.ttfpaMedianSec).toBeGreaterThanOrEqual(0);
		expect(health.body.friction.trailPassed).toBeGreaterThanOrEqual(1);
		expect(health.body.friction.trailRefused).toBeGreaterThanOrEqual(3);
		expect(health.body.friction.saveRetryBursts).toBeGreaterThanOrEqual(1);
		expect(health.body.friction.rapidRollbacks).toBeGreaterThanOrEqual(1);
		expect(health.body.friction.feedbackTags.too_slow).toBe(1);
		expect(health.body.health.apiRequestsTotal).toBeGreaterThan(0);
		expect(health.body.health.apiLatencyP95Ms).toBeGreaterThanOrEqual(0);
		expect(health.body.summary.saveSuccessPct).toBeTypeOf('number');
	});
});

describe('platform telemetry — hosted outcomes, admin opt-out & payload inspector', () => {
	const sink = createRecordingTelemetry('outcomes');
	let env: TestEnv;
	let owner: Client;
	let workspaceAdmin: Client;
	let member: Client;
	let wsSlug: string;
	let wsId: string;

	beforeAll(async () => {
		env = await startTestEnv({
			host: { telemetry: sink },
			ops: { operatorEmails: ['telemetry-owner@example.com'] },
		});
		owner = await signUp(env, 'telemetry-owner@example.com', 'Olivia Owner');
		workspaceAdmin = await signUp(env, 'workspace-admin@example.com', 'Wendy Admin');
		member = await signUp(env, 'telemetry-member@example.com', 'Max Member');
		const me = (await owner.request('GET', '/api/me')).body.workspaces[0];
		wsSlug = me.slug;
		wsId = me.id;
		const ownerPrincipal = await env.server.core.workspaces.principalFor(owner.userId, wsSlug);
		await env.server.core.workspaces.addMember(
			ownerPrincipal,
			{ id: workspaceAdmin.userId, email: 'workspace-admin@example.com', name: 'Wendy Admin' },
			'admin',
		);
		await env.server.core.workspaces.addMember(
			ownerPrincipal,
			{ id: member.userId, email: 'telemetry-member@example.com', name: 'Max Member' },
			'member',
		);
	}, 120_000);

	afterAll(async () => {
		await env?.stop();
	});

	it('emits sanitized tier-2 rollups with HMAC-hashed IDs and exposes lastPayload to admins', async () => {
		const emitted = await env.server.core.telemetry.emitWorkspaceRollup(wsId, {
			window: WINDOW,
			outcomes: { buildsStarted: 5, buildsPublished: 4, ttfpaMedianSec: 320 },
			friction: { rapidRollbacks: 1, trailPassed: 240, trailRefused: 12 },
			headroom: { rateLimitSignedInPeakPct: 62, aiMaxRoundsPeak: 24 },
			health: { apiRequestsTotal: 900, api5xxCount: 0 },
		});

		expect(emitted?.tier).toBe('outcomes');
		expect(sink.rollups).toHaveLength(1);
		const json = JSON.stringify(sink.rollups[0]);
		expect(json).not.toContain(wsId);
		expect(json).not.toContain(wsSlug);
		expect(json).not.toContain('telemetry-owner@example.com');
		expect(sink.rollups[0].workspaceHash).toMatch(/^hmac_[a-f0-9]{32}$/);
		expect(sink.rollups[0].instanceHash).toMatch(/^hmac_[a-f0-9]{32}$/);

		const res = await owner.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry`);
		expect(res.status).toBe(200);
		expect(res.body.hostMode).toBe('outcomes');
		expect(res.body.workspaceMode).toBe('outcomes');
		expect(res.body.effectiveMode).toBe('outcomes');
		expect(res.body.lastPayload).toEqual(sink.rollups[0]);
	});

	it('forbids non-operator workspace admins and members from viewing or changing platform operations telemetry', async () => {
		expect((await owner.request('GET', '/api/me')).body.isPlatformAdmin).toBe(true);
		expect((await workspaceAdmin.request('GET', '/api/me')).body.isPlatformAdmin).toBe(false);
		expect((await member.request('GET', '/api/me')).body.isPlatformAdmin).toBe(false);

		// A workspace admin not listed in SHARABLE_OPERATOR_EMAILS is blocked from platform operations endpoints.
		expect((await workspaceAdmin.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry`)).status).toBe(403);
		expect(
			(await workspaceAdmin.request('PUT', `/api/admin/v1/w/${wsSlug}/telemetry`, { mode: 'operational' })).status,
		).toBe(403);
		expect((await workspaceAdmin.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry/health?window=1h`)).status).toBe(
			403,
		);

		// Non-admin workspace members are also forbidden.
		expect((await member.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry`)).status).toBe(403);
		expect((await member.request('PUT', `/api/admin/v1/w/${wsSlug}/telemetry`, { mode: 'operational' })).status).toBe(
			403,
		);
		expect((await member.request('GET', `/api/admin/v1/w/${wsSlug}/telemetry/health?window=1h`)).status).toBe(403);
	});

	it('lets workspace admins switch off outcomes telemetry down to operational and audits the change', async () => {
		const updated = await owner.request('PUT', `/api/admin/v1/w/${wsSlug}/telemetry`, { mode: 'operational' });
		expect(updated.status).toBe(200);
		expect(updated.body).toEqual({
			hostMode: 'outcomes',
			workspaceMode: 'operational',
			effectiveMode: 'operational',
			// Previous tier-2 cached payload is cleared immediately on opt-down.
			lastPayload: null,
		});

		const emitted = await env.server.core.telemetry.emitWorkspaceRollup(wsId, {
			window: WINDOW,
			outcomes: { buildsStarted: 99, buildsPublished: 99 },
			friction: { aiToolErrorLoops: 42 },
			headroom: { rateLimitSignedInPeakPct: 71 },
			health: { apiRequestsTotal: 1500, api5xxCount: 1 },
		});

		expect(emitted?.tier).toBe('operational');
		expect(emitted).not.toHaveProperty('outcomes');
		expect(emitted).not.toHaveProperty('friction');
		expect(sink.rollups).toHaveLength(2);
		expect(sink.rollups[1].tier).toBe('operational');
		expect(sink.rollups[1].headroom.rateLimitSignedInPeakPct).toBe(71);

		const auditRows = await env.server.core.db
			.systemRead('check-telemetry-audit')
			.run((tx) =>
				tx
					.selectFrom('audit_log')
					.select(['action', 'detail'])
					.where('workspace_id', '=', wsId)
					.where('action', '=', 'workspace.telemetry')
					.execute(),
			);
		expect(auditRows).toHaveLength(1);
		expect(auditRows[0].detail).toEqual({ mode: 'operational' });
	});

	it('records strictly validated operational metrics through the port', () => {
		const before = sink.metrics.length;
		env.server.core.telemetry.recordMetric({
			name: 'api.rate_limit.peak_pct',
			value: 84,
			unit: 'pct',
			tags: { surface: 'data_api', callerKind: 'signed_in' },
		});
		expect(sink.metrics.length).toBe(before + 1);
		expect(sink.metrics.at(-1)?.name).toBe('api.rate_limit.peak_pct');
	});

	it('aggregates and emits hourly rollups honoring workspace opt-down', async () => {
		const before = sink.rollups.length;
		const count = await env.server.core.telemetry.runHourlyRollups();
		expect(count).toBeGreaterThanOrEqual(1);
		expect(sink.rollups.length).toBe(before + count);
		const ownerRollup = sink.rollups
			.slice(before)
			.find((r) => r.workspaceHash === env.server.core.telemetry.hashId('workspace', wsId));
		expect(ownerRollup).toBeDefined();
		// Owner opted down to operational earlier in this suite; rollup must strip outcomes/friction.
		expect(ownerRollup?.tier).toBe('operational');
		expect(ownerRollup).not.toHaveProperty('outcomes');
		expect(ownerRollup).not.toHaveProperty('friction');
	});
});
