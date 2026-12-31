/**
 * Sharable platform subscription catalog (4-tier pricing & recurring service add-ons).
 * Strictly platform subscriptions & built-in service add-ons (no Stripe Connect).
 */
import type { BillingInterval, BillingPlan } from '@sharablework/database';

export const TRIAL_PERIOD_DAYS = 14;

export type PaidPlan = 'pro' | 'business';

export type AddonKey = 'extra_builders' | 'payments_flat' | 'email_25k' | 'sms_starter' | 'sms_growth';

export type StripePriceKey =
	| 'pro_monthly'
	| 'pro_annual'
	| 'business_monthly'
	| 'business_annual'
	| 'addon_extra_builder'
	| 'addon_payments_flat'
	| 'addon_email_25k'
	| 'addon_sms_starter'
	| 'addon_sms_growth';

export interface StripePriceSpec {
	key: StripePriceKey;
	envVar: string;
	lookupKey: string;
	productKey: string;
	productName: string;
	productDescription: string;
	unitAmountCents: number;
	currency: 'usd';
	interval: 'month' | 'year';
	plan?: PaidPlan;
	billingInterval?: BillingInterval;
	addon?: AddonKey;
}

export const STRIPE_PRICE_SPECS: readonly StripePriceSpec[] = [
	{
		key: 'pro_monthly',
		envVar: 'STRIPE_PRICE_PRO_MONTHLY',
		lookupKey: 'sharable_pro_monthly',
		productKey: 'pro',
		productName: 'Sharable Pro',
		productDescription:
			'3 builders, unlimited internal app users & apps, 500K fair-use API requests/mo, external frontend OAuth/CORS, custom domains, standard connectors, GitHub sync, webhooks, 1,000 emails/mo.',
		unitAmountCents: 2_900,
		currency: 'usd',
		interval: 'month',
		plan: 'pro',
		billingInterval: 'monthly',
	},
	{
		key: 'pro_annual',
		envVar: 'STRIPE_PRICE_PRO_ANNUAL',
		lookupKey: 'sharable_pro_annual',
		productKey: 'pro',
		productName: 'Sharable Pro',
		productDescription:
			'3 builders, unlimited internal app users & apps, 500K fair-use API requests/mo, external frontend OAuth/CORS, custom domains, standard connectors, GitHub sync, webhooks, 1,000 emails/mo.',
		unitAmountCents: 28_800,
		currency: 'usd',
		interval: 'year',
		plan: 'pro',
		billingInterval: 'annual',
	},
	{
		key: 'business_monthly',
		envVar: 'STRIPE_PRICE_BUSINESS_MONTHLY',
		lookupKey: 'sharable_business_monthly',
		productKey: 'business',
		productName: 'Sharable Business',
		productDescription:
			'15 builders, unlimited internal app users, 2.5M fair-use API requests/mo, SAML/OIDC SSO & SCIM 2.0 (No SSO Tax), 90-day audit log, Workspace Data rules, PII masking, sandboxes, Salesforce & Snowflake, Shared Org Library, 10,000 emails/mo (Local Runtime Agent: Early Access / Roadmap).',
		unitAmountCents: 12_900,
		currency: 'usd',
		interval: 'month',
		plan: 'business',
		billingInterval: 'monthly',
	},
	{
		key: 'business_annual',
		envVar: 'STRIPE_PRICE_BUSINESS_ANNUAL',
		lookupKey: 'sharable_business_annual',
		productKey: 'business',
		productName: 'Sharable Business',
		productDescription:
			'15 builders, unlimited internal app users, 2.5M fair-use API requests/mo, SAML/OIDC SSO & SCIM 2.0 (No SSO Tax), 90-day audit log, Workspace Data rules, PII masking, sandboxes, Salesforce & Snowflake, Shared Org Library, 10,000 emails/mo (Local Runtime Agent: Early Access / Roadmap).',
		unitAmountCents: 118_800,
		currency: 'usd',
		interval: 'year',
		plan: 'business',
		billingInterval: 'annual',
	},
	{
		key: 'addon_extra_builder',
		envVar: 'STRIPE_PRICE_ADDON_EXTRA_BUILDER',
		lookupKey: 'sharable_addon_extra_builder',
		productKey: 'addon_extra_builder',
		productName: 'Sharable Extra Builder',
		productDescription: 'Additional builder seat on Business ($10/mo per extra builder).',
		unitAmountCents: 1_000,
		currency: 'usd',
		interval: 'month',
		addon: 'extra_builders',
	},
	{
		key: 'addon_payments_flat',
		envVar: 'STRIPE_PRICE_ADDON_PAYMENTS_FLAT',
		lookupKey: 'sharable_addon_payments_flat',
		productKey: 'addon_payments_flat',
		productName: 'Sharable Payments Flat Cap',
		productDescription: '0% Sharable platform fee on app payments ($29/mo flat).',
		unitAmountCents: 2_900,
		currency: 'usd',
		interval: 'month',
		addon: 'payments_flat',
	},
	{
		key: 'addon_email_25k',
		envVar: 'STRIPE_PRICE_ADDON_EMAIL_25K',
		lookupKey: 'sharable_addon_email_25k',
		productKey: 'addon_email_25k',
		productName: 'Sharable Extra Email Pack (25K/mo)',
		productDescription: 'Additional 25,000 outbound emails per month ($10/mo per pack).',
		unitAmountCents: 1_000,
		currency: 'usd',
		interval: 'month',
		addon: 'email_25k',
	},
	{
		key: 'addon_sms_starter',
		envVar: 'STRIPE_PRICE_ADDON_SMS_STARTER',
		lookupKey: 'sharable_addon_sms_starter',
		productKey: 'addon_sms_starter',
		productName: 'Sharable SMS Starter (1,000/mo)',
		productDescription: '1,000 outbound SMS messages per month ($15/mo).',
		unitAmountCents: 1_500,
		currency: 'usd',
		interval: 'month',
		addon: 'sms_starter',
	},
	{
		key: 'addon_sms_growth',
		envVar: 'STRIPE_PRICE_ADDON_SMS_GROWTH',
		lookupKey: 'sharable_addon_sms_growth',
		productKey: 'addon_sms_growth',
		productName: 'Sharable SMS Growth (5,000/mo)',
		productDescription: '5,000 outbound SMS messages per month ($49/mo).',
		unitAmountCents: 4_900,
		currency: 'usd',
		interval: 'month',
		addon: 'sms_growth',
	},
] as const;

export const PRICE_SPEC_BY_KEY: Record<StripePriceKey, StripePriceSpec> = Object.fromEntries(
	STRIPE_PRICE_SPECS.map((s) => [s.key, s]),
) as Record<StripePriceKey, StripePriceSpec>;

export const PRICE_SPEC_BY_LOOKUP_KEY: Record<string, StripePriceSpec> = Object.fromEntries(
	STRIPE_PRICE_SPECS.map((s) => [s.lookupKey, s]),
);

export function priceKeyForPlan(plan: PaidPlan, interval: BillingInterval): StripePriceKey {
	if (plan === 'pro') return interval === 'annual' ? 'pro_annual' : 'pro_monthly';
	return interval === 'annual' ? 'business_annual' : 'business_monthly';
}

export function priceKeyForAddon(addon: AddonKey): StripePriceKey {
	switch (addon) {
		case 'extra_builders':
			return 'addon_extra_builder';
		case 'payments_flat':
			return 'addon_payments_flat';
		case 'email_25k':
			return 'addon_email_25k';
		case 'sms_starter':
			return 'addon_sms_starter';
		case 'sms_growth':
			return 'addon_sms_growth';
	}
}

export interface PlanCatalogEntry {
	id: BillingPlan;
	name: string;
	tagline: string;
	monthlyPriceUsd: number | null;
	annualMonthlyPriceUsd: number | null;
	annualTotalUsd: number | null;
	trialDays: number;
	highlights: string[];
}

export const PLAN_CATALOG: readonly PlanCatalogEntry[] = [
	{
		id: 'free',
		name: 'Free',
		tagline: 'For solo makers shipping governed AI-built apps on real data',
		monthlyPriceUsd: 0,
		annualMonthlyPriceUsd: 0,
		annualTotalUsd: 0,
		trialDays: 0,
		highlights: [
			'1 builder · up to 5 workspace users',
			'Up to 3 apps (zero-code blocks + external SPA frontends)',
			'50K fair-use API requests/mo',
			'1 live/synced connector (Sheets, Airtable, REST)',
		],
	},
	{
		id: 'pro',
		name: 'Pro',
		tagline: 'For teams shipping Lovable, v0, Bolt, Cursor & zero-code apps',
		monthlyPriceUsd: 29,
		annualMonthlyPriceUsd: 24,
		annualTotalUsd: 288,
		trialDays: TRIAL_PERIOD_DAYS,
		highlights: [
			'3 builders',
			'Unlimited internal app users & unlimited apps',
			'500K fair-use API requests/mo',
			'Custom domains & external SPA OAuth 2.1 PKCE',
			'Standard connectors (Supabase, Sheets, Airtable, Stripe, Shopify, HubSpot, REST)',
			'GitHub YAML sync, webhooks & 1,000 emails/mo',
		],
	},
	{
		id: 'business',
		name: 'Business',
		tagline: 'For governed company workspaces — enterprise security with No SSO Tax',
		monthlyPriceUsd: 129,
		annualMonthlyPriceUsd: 99,
		annualTotalUsd: 1_188,
		trialDays: TRIAL_PERIOD_DAYS,
		highlights: [
			'15 builders (+ $10/mo per extra builder)',
			'Unlimited internal app users & unlimited apps',
			'2.5M fair-use API requests/mo',
			'SAML/OIDC SSO & SCIM 2.0 included (No SSO Tax)',
			'90-day audit log, Workspace Data rules, PII masking & sandboxes',
			'Salesforce & Snowflake connectors + Shared Org Library',
			'10,000 emails/mo included',
			'Local Runtime Agent (Early Access / Roadmap)',
		],
	},
	{
		id: 'enterprise',
		name: 'Enterprise Governance',
		tagline: 'Custom governance starting at $30K/yr ($2,500/mo) for org-wide AI app fleets',
		monthlyPriceUsd: null,
		annualMonthlyPriceUsd: null,
		annualTotalUsd: null,
		trialDays: 0,
		highlights: [
			'Cross-builder fleet governance & multi-workspace policy inheritance',
			'Custom API throughput & unlimited builders/workspaces',
			'SIEM export, custom retention & HIPAA BAA',
			'Dedicated VPC / BYOC cells & customer-managed KMS keys',
			'Local Runtime Agents (Early Access / Roadmap)',
		],
	},
];

export interface AddonCatalogEntry {
	key: AddonKey;
	name: string;
	description: string;
	monthlyPriceUsd: number;
	unitLabel: string;
	kind: 'quantity' | 'boolean';
	plans: readonly PaidPlan[];
}

export const ADDON_CATALOG: readonly AddonCatalogEntry[] = [
	{
		key: 'extra_builders',
		name: 'Extra Builder Seats',
		description: 'Add builders beyond the 15 included on Business.',
		monthlyPriceUsd: 10,
		unitLabel: '/builder/mo',
		kind: 'quantity',
		plans: ['business'],
	},
	{
		key: 'payments_flat',
		name: 'Payments Flat Cap',
		description: '0% Sharable platform fee on customer payments.',
		monthlyPriceUsd: 29,
		unitLabel: '/mo',
		kind: 'boolean',
		plans: ['pro', 'business'],
	},
	{
		key: 'email_25k',
		name: 'Extra Email Pack',
		description: 'Add 25,000 outbound emails/mo per pack.',
		monthlyPriceUsd: 10,
		unitLabel: '/25K emails/mo',
		kind: 'quantity',
		plans: ['pro', 'business'],
	},
	{
		key: 'sms_starter',
		name: 'SMS Starter',
		description: '1,000 outbound SMS messages per month.',
		monthlyPriceUsd: 15,
		unitLabel: '/mo',
		kind: 'boolean',
		plans: ['pro', 'business'],
	},
	{
		key: 'sms_growth',
		name: 'SMS Growth',
		description: '5,000 outbound SMS messages per month.',
		monthlyPriceUsd: 49,
		unitLabel: '/mo',
		kind: 'boolean',
		plans: ['pro', 'business'],
	},
];

/** Connectors restricted to Business & Enterprise tiers. */
export const BUSINESS_ONLY_CONNECTORS = new Set(['salesforce', 'snowflake']);

/** Connectors restricted to Pro and above (unavailable on Free). */
export const PRO_ONLY_CONNECTORS = new Set(['stripe', 'shopify', 'hubspot', 'supabase']);
