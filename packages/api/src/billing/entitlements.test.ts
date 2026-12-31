import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { bootstrapStripeCatalog } from './bootstrap.ts';
import { STRIPE_PRICE_SPECS } from './catalog.ts';
import { evaluateEntitlements, resolveEffectivePlan } from './entitlements.ts';

describe('billing entitlements evaluation', () => {
	it('treats self-hosted instances (billingEnabled=false) as unmetered', () => {
		const ent = evaluateEntitlements(undefined, false);
		expect(ent.mode).toBe('self_hosted');
		expect(ent.billingEnabled).toBe(false);
		expect(ent.maxBuilders).toBeNull();
		expect(ent.maxWorkspaceUsers).toBeNull();
		expect(ent.maxApps).toBeNull();
		expect(ent.maxConnectors).toBeNull();
		expect(ent.ssoScim).toBe(true);
		expect(ent.showSharableBadge).toBe(false);
		expect(ent.dataRulesAndSandboxes).toBe(true);
		expect(ent.connectors.enterprise).toBe(true);
		expect(ent.includedApiRequestsPerMonth).toBeNull();
	});

	it('enforces Free tier limits in cloud mode', () => {
		const ent = evaluateEntitlements(undefined, true);
		expect(ent.mode).toBe('cloud');
		expect(ent.effectivePlan).toBe('free');
		expect(ent.maxBuilders).toBe(1);
		expect(ent.maxWorkspaceUsers).toBe(5);
		expect(ent.maxApps).toBe(3);
		expect(ent.maxConnectors).toBe(1);
		expect(ent.includedApiRequestsPerMonth).toBe(50_000);
		expect(ent.customDomains).toBe(false);
		expect(ent.showSharableBadge).toBe(true);
		expect(ent.githubSync).toBe(false);
		expect(ent.webhooks).toBe(false);
		expect(ent.ssoScim).toBe(false);
		expect(ent.dataRulesAndSandboxes).toBe(false);
		expect(ent.sharedOrgLibrary).toBe(false);
		expect(ent.connectors).toEqual({ standard: false, enterprise: false });
	});

	it('evaluates Pro tier with add-ons in cloud mode', () => {
		const ent = evaluateEntitlements(
			{
				plan: 'pro',
				status: 'trialing',
				extraBuilders: 5, // ignored on Pro
				addons: { payments_flat: true, email_25k: 2, sms_starter: true, sms_growth: false },
			},
			true,
		);
		expect(ent.effectivePlan).toBe('pro');
		expect(ent.maxBuilders).toBe(3);
		expect(ent.maxWorkspaceUsers).toBeNull();
		expect(ent.maxApps).toBeNull();
		expect(ent.maxConnectors).toBeNull();
		expect(ent.customDomains).toBe(true);
		expect(ent.showSharableBadge).toBe(false);
		expect(ent.githubSync).toBe(true);
		expect(ent.webhooks).toBe(true);
		expect(ent.ssoScim).toBe(false);
		expect(ent.dataRulesAndSandboxes).toBe(false);
		expect(ent.connectors).toEqual({ standard: true, enterprise: false });
		expect(ent.includedApiRequestsPerMonth).toBe(500_000);
		expect(ent.includedEmailsPerMonth).toBe(51_000);
		expect(ent.includedSmsPerMonth).toBe(1_000);
		expect(ent.paymentsFlatCap).toBe(true);
	});

	it('evaluates Business tier with extra builders and SMS Growth', () => {
		const ent = evaluateEntitlements(
			{
				plan: 'business',
				status: 'active',
				extraBuilders: 4,
				addons: { payments_flat: false, email_25k: 1, sms_starter: false, sms_growth: true },
			},
			true,
		);
		expect(ent.effectivePlan).toBe('business');
		expect(ent.maxBuilders).toBe(19);
		expect(ent.ssoScim).toBe(true);
		expect(ent.auditLogDays).toBe(90);
		expect(ent.dataRulesAndSandboxes).toBe(true);
		expect(ent.localRuntimeAgents).toBe(1);
		expect(ent.sharedOrgLibrary).toBe(true);
		expect(ent.connectors).toEqual({ standard: true, enterprise: true });
		expect(ent.includedApiRequestsPerMonth).toBe(2_500_000);
		expect(ent.includedEmailsPerMonth).toBe(35_000);
		expect(ent.includedSmsPerMonth).toBe(5_000);
	});

	it('evaluates Enterprise tier with unlimited capacities and compliance flags', () => {
		const ent = evaluateEntitlements(
			{
				plan: 'enterprise',
				status: 'active',
				extraBuilders: 0,
				addons: { payments_flat: false, email_25k: 0, sms_starter: false, sms_growth: false },
			},
			true,
		);
		expect(ent.effectivePlan).toBe('enterprise');
		expect(ent.maxBuilders).toBeNull();
		expect(ent.localRuntimeAgents).toBeNull();
		expect(ent.auditLogDays).toBeNull();
		expect(ent.enterpriseCompliance).toBe(true);
		expect(ent.paymentsFlatCap).toBe(true);
		expect(ent.includedApiRequestsPerMonth).toBeNull();
	});

	it('reverts canceled or unpaid paid plans to Free', () => {
		expect(resolveEffectivePlan({ plan: 'pro', status: 'canceled' })).toBe('free');
		expect(resolveEffectivePlan({ plan: 'business', status: 'unpaid' })).toBe('free');
		expect(resolveEffectivePlan({ plan: 'pro', status: 'past_due' })).toBe('pro');
		expect(resolveEffectivePlan({ plan: 'business', status: 'trialing' })).toBe('business');
	});
});

describe('Stripe catalog bootstrap idempotency', () => {
	it('creates products and 9 prices once and reuses them on subsequent runs', async () => {
		const products: Array<{ id: string; name: string; metadata: Record<string, string> }> = [];
		const prices: Array<{
			id: string;
			product: string;
			unit_amount: number;
			currency: string;
			recurring: { interval: string };
			lookup_key: string;
		}> = [];

		const fakeStripe = {
			products: {
				list: () => ({
					async *[Symbol.asyncIterator]() {
						for (const p of products) yield p;
					},
				}),
				create: async (params: { name: string; metadata?: Record<string, string> }) => {
					const prod = { id: `prod_${products.length + 1}`, name: params.name, metadata: params.metadata ?? {} };
					products.push(prod);
					return prod;
				},
			},
			prices: {
				list: async (params: { lookup_keys?: string[] }) => {
					const lk = params.lookup_keys?.[0];
					return { data: prices.filter((p) => p.lookup_key === lk) };
				},
				create: async (params: {
					product: string;
					unit_amount: number;
					currency: string;
					recurring: { interval: string };
					lookup_key: string;
				}) => {
					const price = {
						id: `price_${prices.length + 1}`,
						product: params.product,
						unit_amount: params.unit_amount,
						currency: params.currency,
						recurring: params.recurring,
						lookup_key: params.lookup_key,
					};
					prices.push(price);
					return price;
				},
			},
		} as unknown as Stripe;

		const first = await bootstrapStripeCatalog(fakeStripe);
		expect(first).toHaveLength(STRIPE_PRICE_SPECS.length);
		expect(first.every((r) => r.created)).toBe(true);
		expect(products).toHaveLength(7); // Pro, Business, + 5 add-ons
		expect(prices).toHaveLength(9);

		const second = await bootstrapStripeCatalog(fakeStripe);
		expect(second).toHaveLength(STRIPE_PRICE_SPECS.length);
		expect(second.every((r) => !r.created)).toBe(true);
		expect(second.map((r) => r.priceId)).toEqual(first.map((r) => r.priceId));
		expect(products).toHaveLength(7);
		expect(prices).toHaveLength(9);
	});
});
