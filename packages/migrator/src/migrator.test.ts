import { describe, expect, it } from 'vitest';
import { buildMigrationBlueprint } from './blueprint.ts';
import { type MigrationHandoff, signScannerHandoffToken, verifyScannerHandoffToken } from './handoff.ts';

const SAMPLE_HANDOFF: MigrationHandoff = {
	version: 1,
	issuedAt: Math.floor(Date.now() / 1000) - 30,
	expiresAt: Math.floor(Date.now() / 1000) + 3600,
	scanId: 'scan_123',
	target: 'https://acme-crm.lovable.app',
	appName: 'Acme Sales CRM',
	platform: 'lovable-vite',
	sourceKind: 'lovable',
	supabaseUrl: 'https://acme-demo.supabase.co',
	tables: [
		{ name: 'customers', columns: ['id', 'email', 'phone', 'annual_revenue'], rlsEnabled: false },
		{ name: 'invoices', columns: ['id', 'customer_id', 'amount', 'status'], rlsEnabled: true },
	],
	routes: ['/', '/customers', '/admin'],
	edgeFunctions: ['ai-assistant', 'stripe-webhook'],
	grade: 'F',
	score: 18,
	findingSummary: {
		critical: 3,
		high: 2,
		medium: 1,
		topRuleIds: ['SUPABASE_UNAUTH_TABLE_READ', 'LIVE_DB_RLS_DISABLED', 'EDGE_FN_VERIFY_JWT_DISABLED'],
	},
};

describe('@sharablework/migrator', () => {
	it('verifies valid signed scanner handoff tokens and rejects tampered or expired tokens', () => {
		const token = signScannerHandoffToken(SAMPLE_HANDOFF, 'test-secret');
		const ok = verifyScannerHandoffToken(token, 'test-secret');
		expect(ok?.scanId).toBe('scan_123');
		expect(ok?.supabaseUrl).toBe('https://acme-demo.supabase.co');

		expect(verifyScannerHandoffToken(token, 'wrong-secret')).toBeNull();
		const expired = signScannerHandoffToken({ ...SAMPLE_HANDOFF, expiresAt: 100 }, 'test-secret');
		expect(verifyScannerHandoffToken(expired, 'test-secret')).toBeNull();
	});

	it('builds an in-place Supabase Migration Blueprint with security upgrades, honest gaps, secrets checklist, and Lockdown SQL', () => {
		const bp = buildMigrationBlueprint({ handoff: SAMPLE_HANDOFF });
		expect(bp.slug).toBe('acme-sales-crm');
		expect(bp.tables).toHaveLength(2);
		expect(bp.tables[0].storage).toBe('live');
		expect(bp.tables[0].rlsPreviouslyDisabled).toBe(true);
		expect(bp.securityUpgrades.map((u) => u.ruleId)).toContain('SUPABASE_UNAUTH_TABLE_READ');
		expect(bp.gaps.map((g) => g.kind)).toContain('auth');
		expect(bp.gaps.map((g) => g.kind)).toContain('edge-function');
		expect(bp.secretsChecklist).toContain('STRIPE_SECRET_KEY');
		expect(bp.secretsChecklist).toContain('OPENAI_API_KEY');
		expect(bp.lockdownSql).toContain('ALTER TABLE public."customers" ENABLE ROW LEVEL SECURITY;');
		expect(bp.lockdownSql).toContain('REVOKE ALL ON TABLE public."customers" FROM anon;');
	});
});
