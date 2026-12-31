// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * End-to-end In-Place Supabase Migration test:
 * 1. Verifies a signed handoff token from `shareablework-scanner` (`GET /api/migrate/handoff`).
 * 2. Analyzes live Supabase tables (`POST /api/admin/v1/w/:ws/migrations/analyze`).
 * 3. Executes the migration (`POST /api/admin/v1/w/:ws/migrations/execute`) binding `customers` and `invoices`
 *    in place via `@sharablework/connector-supabase` (zero data copied) and validating the generated Sharable app.
 * 4. Reads and writes live Supabase rows directly through Sharable's governed Data API.
 */
import { connectorsPort, fakeSupabaseHandle } from '@sharablework/api/connectors';
import { type MigrationHandoff, signScannerHandoffToken } from '@sharablework/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const handle = fakeSupabaseHandle();
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

const SAMPLE_HANDOFF: MigrationHandoff = {
	version: 1,
	issuedAt: Math.floor(Date.now() / 1000) - 10,
	expiresAt: Math.floor(Date.now() / 1000) + 3600,
	scanId: 'scan_e2e_1',
	target: 'https://acme-crm.lovable.app',
	appName: 'Acme Sales CRM',
	platform: 'lovable-vite',
	sourceKind: 'lovable',
	supabaseUrl: 'https://acme-demo.supabase.co',
	tables: [
		{ name: 'customers', columns: ['id', 'company', 'email', 'plan', 'annual_revenue'], rlsEnabled: false },
		{ name: 'invoices', columns: ['id', 'customer_id', 'amount', 'status'], rlsEnabled: true },
	],
	routes: ['/', '/customers', '/invoices'],
	edgeFunctions: ['ai-assistant'],
	grade: 'F',
	score: 22,
	findingSummary: {
		critical: 2,
		high: 1,
		medium: 0,
		topRuleIds: ['SUPABASE_UNAUTH_TABLE_READ', 'LIVE_DB_RLS_DISABLED', 'EDGE_FN_VERIFY_JWT_DISABLED'],
	},
};

beforeAll(async () => {
	env = await startTestEnv({ host: { connectors: connectorsPort(new Map([['supabase', handle]])) } });
	maker = await signUp(env, 'founder@acme.example', 'Pat Founder');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('In-place Supabase migration from scanner handoff', () => {
	let handoffToken: string;
	let connectionId: string;
	let appSlug: string;

	it('verifies a signed scanner handoff token before connecting', async () => {
		handoffToken = signScannerHandoffToken(SAMPLE_HANDOFF);
		const res = await ok(maker.request('GET', `/api/migrate/handoff?token=${encodeURIComponent(handoffToken)}`));
		expect(res.handoff.scanId).toBe('scan_e2e_1');
		expect(res.blueprint.appName).toBe('Acme Sales CRM');
		expect(res.blueprint.securityUpgrades.length).toBeGreaterThanOrEqual(2);
		expect(res.blueprint.lockdownSql).toContain('REVOKE ALL ON TABLE public."customers" FROM anon;');
	});

	it('analyzes live Supabase tables in place via connectors/supabase', async () => {
		const res = await ok(
			maker.request('POST', admin('/migrations/analyze'), {
				handoffToken,
				supabaseUrl: 'https://acme-demo.supabase.co',
				serviceRoleKey: 'fake-supabase-service-role',
			}),
		);
		expect(res.connectionId).toBeTruthy();
		connectionId = res.connectionId;
		expect(res.blueprint.tables.map((t: any) => t.nativeName).sort()).toEqual(['customers', 'invoices']);
	});

	it('executes migration, validates draft app, serves live Supabase records through Data API, and returns Lockdown SQL', async () => {
		const res = await ok(
			maker.request('POST', admin('/migrations/execute'), {
				handoffToken,
				connectionId,
				appName: 'Acme Sales CRM',
				tables: ['customers', 'invoices'],
				audience: 'workspace',
			}),
		);
		expect(res.validation.ok).toBe(true);
		expect(res.installedTables).toHaveLength(2);
		expect(res.lockdownSql).toContain('ALTER TABLE public."customers" ENABLE ROW LEVEL SECURITY;');
		expect(res.lockdownSql).toContain('REVOKE ALL ON TABLE public."customers" FROM anon;');
		appSlug = res.appSlug;

		// Read existing Supabase rows live through Sharable's governed preview Data API (zero data copied!)
		const list = await ok(maker.request('GET', `/api/w/${ws}/apps/${appSlug}/preview/v1/customers`));
		expect(list.items.length).toBe(4);
		expect(list.items.map((r: any) => r.company)).toContain('Acme Corp');

		// Write through Sharable's Data Plane directly into Supabase in place!
		const created = await ok(
			maker.request('POST', `/api/w/${ws}/apps/${appSlug}/preview/v1/customers`, {
				company: 'Sharable Beta Co',
				email: 'beta@sharable.work',
				plan: 'enterprise',
				annual_revenue: 75000,
			}),
		);
		expect(created.company).toBe('Sharable Beta Co');

		const after = await ok(maker.request('GET', `/api/w/${ws}/apps/${appSlug}/preview/v1/customers`));
		expect(after.items.length).toBe(5);
	});

	it('supports backend mode migration: auto-provisions external frontend CORS + OAuth 2.1 PKCE client alongside Lockdown SQL', async () => {
		const backendHandoff = signScannerHandoffToken({ ...SAMPLE_HANDOFF, mode: 'backend' });
		const inspected = await ok(
			maker.request('GET', `/api/migrate/handoff?token=${encodeURIComponent(backendHandoff)}`),
		);
		expect(inspected.handoff.mode).toBe('backend');

		const res = await ok(
			maker.request('POST', admin('/migrations/execute'), {
				handoffToken: backendHandoff,
				connectionId,
				appName: 'Acme Lovable Backend',
				tables: ['customers'],
				audience: 'workspace',
				mode: 'backend',
				frontendOrigin: 'https://acme-crm.lovable.app',
			}),
		);
		expect(res.mode).toBe('backend');
		expect(res.externalFrontend?.oauthClientId).toMatch(/^spa_/);
		expect(res.externalFrontend?.allowedOrigins).toContain('https://acme-crm.lovable.app');
		expect(res.externalFrontend?.openApiUrl).toContain('/openapi.json');
		expect(res.lockdownSql).toContain('REVOKE ALL ON TABLE public."customers" FROM anon;');
	});
});
