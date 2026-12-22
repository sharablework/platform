/**
 * Repository helpers and types for platform subscription billing (`workspace_billing`)
 * and Stripe webhook idempotency (`stripe_webhook_events`).
 */
import { type Selectable, sql } from 'kysely';
import type { WorkspaceBillingTable } from './schema.ts';
import type { Tx } from './scoped.ts';

export const BILLING_PLANS = ['free', 'pro', 'business', 'enterprise'] as const;
export type BillingPlan = (typeof BILLING_PLANS)[number];

export const BILLING_INTERVALS = ['monthly', 'annual'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export type BillingStatus =
	| 'active'
	| 'trialing'
	| 'past_due'
	| 'canceled'
	| 'incomplete'
	| 'incomplete_expired'
	| 'unpaid'
	| 'paused';

export interface BillingAddons {
	payments_flat: boolean;
	email_25k: number;
	sms_starter: boolean;
	sms_growth: boolean;
}

export const EMPTY_BILLING_ADDONS: BillingAddons = {
	payments_flat: false,
	email_25k: 0,
	sms_starter: false,
	sms_growth: false,
};

export interface WorkspaceBillingRecord {
	workspaceId: string;
	stripeCustomerId: string | null;
	stripeSubscriptionId: string | null;
	plan: BillingPlan;
	billingInterval: BillingInterval | null;
	status: BillingStatus;
	trialEndsAt: Date | null;
	trialUsedAt: Date | null;
	currentPeriodEnd: Date | null;
	cancelAtPeriodEnd: boolean;
	extraBuilders: number;
	addons: BillingAddons;
	createdAt: Date;
	updatedAt: Date;
}

export interface UpsertWorkspaceBillingInput {
	workspaceId: string;
	stripeCustomerId?: string | null;
	stripeSubscriptionId?: string | null;
	plan?: BillingPlan;
	billingInterval?: BillingInterval | null;
	status?: BillingStatus;
	trialEndsAt?: Date | null;
	/** Once set, `trialUsedAt` is preserved across updates so a workspace only gets the 14-day trial once. */
	trialUsedAt?: Date | null;
	currentPeriodEnd?: Date | null;
	cancelAtPeriodEnd?: boolean;
	extraBuilders?: number;
	addons?: Partial<BillingAddons>;
}

export function normalizeBillingAddons(raw: unknown): BillingAddons {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_BILLING_ADDONS };
	const obj = raw as Record<string, unknown>;
	const emailCount =
		typeof obj.email_25k === 'number' && Number.isFinite(obj.email_25k) ? Math.max(0, Math.floor(obj.email_25k)) : 0;
	const smsGrowth = obj.sms_growth === true;
	const smsStarter = !smsGrowth && obj.sms_starter === true;
	return {
		payments_flat: obj.payments_flat === true,
		email_25k: emailCount,
		sms_starter: smsStarter,
		sms_growth: smsGrowth,
	};
}

function toRecord(row: Selectable<WorkspaceBillingTable>): WorkspaceBillingRecord {
	return {
		workspaceId: row.workspace_id,
		stripeCustomerId: row.stripe_customer_id,
		stripeSubscriptionId: row.stripe_subscription_id,
		plan: row.plan,
		billingInterval: row.billing_interval,
		status: row.status as BillingStatus,
		trialEndsAt: row.trial_ends_at,
		trialUsedAt: row.trial_used_at,
		currentPeriodEnd: row.current_period_end,
		cancelAtPeriodEnd: row.cancel_at_period_end,
		extraBuilders: row.extra_builders,
		addons: normalizeBillingAddons(row.addons),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export async function getWorkspaceBilling(tx: Tx, workspaceId: string): Promise<WorkspaceBillingRecord | undefined> {
	const row = await tx
		.selectFrom('workspace_billing')
		.selectAll()
		.where('workspace_id', '=', workspaceId)
		.executeTakeFirst();
	return row ? toRecord(row) : undefined;
}

export async function getWorkspaceBillingByCustomerId(
	tx: Tx,
	stripeCustomerId: string,
): Promise<WorkspaceBillingRecord | undefined> {
	const row = await tx
		.selectFrom('workspace_billing')
		.selectAll()
		.where('stripe_customer_id', '=', stripeCustomerId)
		.executeTakeFirst();
	return row ? toRecord(row) : undefined;
}

export async function getWorkspaceBillingBySubscriptionId(
	tx: Tx,
	stripeSubscriptionId: string,
): Promise<WorkspaceBillingRecord | undefined> {
	const row = await tx
		.selectFrom('workspace_billing')
		.selectAll()
		.where('stripe_subscription_id', '=', stripeSubscriptionId)
		.executeTakeFirst();
	return row ? toRecord(row) : undefined;
}

/**
 * Create or update a workspace's billing row. Existing `trial_used_at` is never cleared once set,
 * guaranteeing that a workspace only receives the 14-day free trial once.
 */
export async function upsertWorkspaceBilling(
	tx: Tx,
	input: UpsertWorkspaceBillingInput,
): Promise<WorkspaceBillingRecord> {
	const existing = await getWorkspaceBilling(tx, input.workspaceId);
	const mergedAddons =
		input.addons !== undefined
			? normalizeBillingAddons({ ...(existing?.addons ?? EMPTY_BILLING_ADDONS), ...input.addons })
			: (existing?.addons ?? { ...EMPTY_BILLING_ADDONS });
	const nextCustomerId =
		input.stripeCustomerId !== undefined ? input.stripeCustomerId : (existing?.stripeCustomerId ?? null);
	const nextSubscriptionId =
		input.stripeSubscriptionId !== undefined ? input.stripeSubscriptionId : (existing?.stripeSubscriptionId ?? null);
	const nextPlan = input.plan ?? existing?.plan ?? 'free';
	const nextInterval =
		input.billingInterval !== undefined ? input.billingInterval : (existing?.billingInterval ?? null);
	const nextStatus = input.status ?? existing?.status ?? 'active';
	const nextTrialEndsAt = input.trialEndsAt !== undefined ? input.trialEndsAt : (existing?.trialEndsAt ?? null);
	// Never wipe an existing trial_used_at timestamp.
	const nextTrialUsedAt = existing?.trialUsedAt ?? input.trialUsedAt ?? null;
	const nextPeriodEnd =
		input.currentPeriodEnd !== undefined ? input.currentPeriodEnd : (existing?.currentPeriodEnd ?? null);
	const nextCancelAtPeriodEnd =
		input.cancelAtPeriodEnd !== undefined ? input.cancelAtPeriodEnd : (existing?.cancelAtPeriodEnd ?? false);
	const nextExtraBuilders =
		input.extraBuilders !== undefined ? Math.max(0, Math.floor(input.extraBuilders)) : (existing?.extraBuilders ?? 0);
	const now = new Date();

	const row = await tx
		.insertInto('workspace_billing')
		.values({
			workspace_id: input.workspaceId,
			stripe_customer_id: nextCustomerId,
			stripe_subscription_id: nextSubscriptionId,
			plan: nextPlan,
			billing_interval: nextInterval,
			status: nextStatus,
			trial_ends_at: nextTrialEndsAt,
			trial_used_at: nextTrialUsedAt,
			current_period_end: nextPeriodEnd,
			cancel_at_period_end: nextCancelAtPeriodEnd,
			extra_builders: nextExtraBuilders,
			addons: JSON.stringify(mergedAddons),
			created_at: now,
			updated_at: now,
		})
		.onConflict((oc) =>
			oc.column('workspace_id').doUpdateSet({
				stripe_customer_id: nextCustomerId,
				stripe_subscription_id: nextSubscriptionId,
				plan: nextPlan,
				billing_interval: nextInterval,
				status: nextStatus,
				trial_ends_at: nextTrialEndsAt,
				trial_used_at: sql`coalesce(workspace_billing.trial_used_at, ${nextTrialUsedAt})`,
				current_period_end: nextPeriodEnd,
				cancel_at_period_end: nextCancelAtPeriodEnd,
				extra_builders: nextExtraBuilders,
				addons: JSON.stringify(mergedAddons),
				updated_at: now,
			}),
		)
		.returningAll()
		.executeTakeFirstOrThrow();

	return toRecord(row);
}

/**
 * Atomically record a Stripe webhook event ID for idempotency.
 * Returns `true` if this is the first time seeing `eventId` (caller should process it),
 * or `false` if it was already recorded (caller should skip processing).
 */
export async function recordStripeWebhookEvent(tx: Tx, eventId: string, type: string): Promise<boolean> {
	const inserted = await tx
		.insertInto('stripe_webhook_events')
		.values({
			event_id: eventId,
			type,
			received_at: new Date(),
		})
		.onConflict((oc) => oc.column('event_id').doNothing())
		.returning('event_id')
		.executeTakeFirst();
	return Boolean(inserted);
}
