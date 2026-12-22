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
			'3 builders, unlimited apps and app users, custom domains, standard connectors, GitHub sync, webhooks, 1,000 emails/mo.',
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
			'3 builders, unlimited apps and app users, custom domains, standard connectors, GitHub sync, webhooks, 1,000 emails/mo.',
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
			'15 builders, SSO & SCIM 2.0, 90-day audit log, Workspace Data rules, PII masking, sandboxes, Salesforce & Snowflake, 1 Local Runtime Agent, Shared Org Library, 10,000 emails/mo.',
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
			'15 builders, SSO & SCIM 2.0, 90-day audit log, Workspace Data rules, PII masking, sandboxes, Salesforce & Snowflake, 1 Local Runtime Agent, Shared Org Library, 10,000 emails/mo.',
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
		tagline: 'For solo makers trying Sharable on real data',
		monthlyPriceUsd: 0,
		annualMonthlyPriceUsd: 0,
		annualTotalUsd: 0,
		trialDays: 0,
		highlights: [
			'1 builder',
			'Up to 5 workspace users',
			'Up to 3 apps',
			'1 live/synced connector (Sheets, Airtable, REST)',
		],
	},
	{
		id: 'pro',
		name: 'Pro',
		tagline: 'For small teams shipping internal & client apps',
		monthlyPriceUsd: 29,
		annualMonthlyPriceUsd: 24,
		annualTotalUsd: 288,
		trialDays: TRIAL_PERIOD_DAYS,
		highlights: [
			'3 builders',
			'Unlimited app users & unlimited apps',
			'Custom domains',
			'Standard connectors (Sheets, Airtable, Stripe, Shopify, HubSpot, REST)',
			'GitHub YAML sync & webhooks',
			'1,000 emails/mo included',
		],
	},
	{
		id: 'business',
		name: 'Business',
		tagline: 'For governed company workspaces and enterprise connectors',
		monthlyPriceUsd: 129,
		annualMonthlyPriceUsd: 99,
		annualTotalUsd: 1_188,
		trialDays: TRIAL_PERIOD_DAYS,
		highlights: [
			'15 builders (+ $10/mo per extra builder)',
			'Unlimited app users & unlimited apps',
			'SAML/OIDC SSO & SCIM 2.0',
			'90-day audit log',
			'Workspace Data rules, PII masking & sandboxes',
			'Salesforce & Snowflake connectors',
			'1 Local Runtime Agent & Shared Org Library',
			'10,000 emails/mo included',
		],
	},
	{
		id: 'enterprise',
		name: 'Enterprise',
		tagline: 'For large organizations with custom security & residency needs',
		monthlyPriceUsd: null,
		annualMonthlyPriceUsd: null,
		annualTotalUsd: null,
		trialDays: 0,
		highlights: [
			'Unlimited builders & workspaces',
			'Unlimited Local Runtime Agents',
			'SIEM export, custom retention, data residency & BAA',
			'Dedicated cells & customer-managed KMS keys',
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
