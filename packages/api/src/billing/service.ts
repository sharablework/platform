/**
 * Stripe platform billing service: status, Checkout sessions (with 14-day once-per-workspace trial),
 * Billing Portal sessions, recurring add-on management, and idempotent Stripe webhook synchronization.
 */
import type { Core } from '@sharablework/core';
import {
	type BillingAddons,
	type BillingInterval,
	type BillingPlan,
	type BillingStatus,
	EMPTY_BILLING_ADDONS,
	getWorkspaceBilling,
	getWorkspaceBillingByCustomerId,
	getWorkspaceBillingBySubscriptionId,
	recordStripeWebhookEvent,
	type Tx,
	upsertWorkspaceBilling,
	type WorkspaceBillingRecord,
} from '@sharablework/database';
import { isAdmin, type Principal, ProblemError } from '@sharablework/metadata';
import type Stripe from 'stripe';
import {
	ADDON_CATALOG,
	type AddonKey,
	type PaidPlan,
	PLAN_CATALOG,
	PRICE_SPEC_BY_KEY,
	priceKeyForAddon,
	priceKeyForPlan,
	TRIAL_PERIOD_DAYS,
} from './catalog.ts';
import { type BillingConfig, createStripeClient, PriceResolver } from './config.ts';
import {
	evaluateEntitlements,
	getWorkspaceUsage,
	type WorkspaceEntitlements,
	type WorkspaceUsage,
} from './entitlements.ts';

export interface BillingStatusResponse {
	billingEnabled: boolean;
	mode: 'cloud' | 'self_hosted';
	canManage: boolean;
	plan: BillingPlan;
	billingInterval: BillingInterval | null;
	status: BillingStatus;
	trial: {
		eligible: boolean;
		active: boolean;
		endsAt: string | null;
		usedAt: string | null;
		daysRemaining: number | null;
	};
	currentPeriodEnd: string | null;
	cancelAtPeriodEnd: boolean;
	hasSubscription: boolean;
	hasCustomer: boolean;
	extraBuilders: number;
	addons: BillingAddons;
	entitlements: WorkspaceEntitlements;
	usage: WorkspaceUsage;
	catalog: {
		plans: typeof PLAN_CATALOG;
		addons: typeof ADDON_CATALOG;
	};
}

export interface CheckoutInput {
	plan: PaidPlan;
	billingInterval: BillingInterval;
}

export interface UpdateAddonsInput {
	extra_builders?: number;
	payments_flat?: boolean;
	email_25k?: number;
	sms_starter?: boolean;
	sms_growth?: boolean;
}

export interface BillingPrincipal extends Principal {
	workspaceSlug: string;
}

function asId(ref: string | { id: string } | null | undefined): string | null {
	if (!ref) return null;
	return typeof ref === 'string' ? ref : ref.id;
}

function parsePlan(v: unknown): PaidPlan | undefined {
	return v === 'pro' || v === 'business' ? v : undefined;
}

function parseInterval(v: unknown): BillingInterval | undefined {
	return v === 'monthly' || v === 'annual' ? v : undefined;
}

function subscriptionPeriodEnd(sub: Stripe.Subscription): Date | null {
	let maxEpoch = 0;
	for (const item of sub.items?.data ?? []) {
		if (typeof item.current_period_end === 'number' && item.current_period_end > maxEpoch) {
			maxEpoch = item.current_period_end;
		}
	}
	// Support legacy Stripe API payloads where current_period_end lived on the Subscription object directly.
	const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
	if (typeof legacy === 'number' && legacy > maxEpoch) maxEpoch = legacy;
	return maxEpoch > 0 ? new Date(maxEpoch * 1000) : null;
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
	const fromParent = asId(invoice.parent?.subscription_details?.subscription);
	if (fromParent) return fromParent;
	const legacy = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
	return asId(legacy);
}

export class BillingService {
	readonly enabled: boolean;
	private readonly stripe: Stripe | undefined;
	private readonly webhookSecret: string | undefined;
	private readonly prices: PriceResolver;

	constructor(
		private readonly core: Core,
		private readonly webUrl: string,
		config: BillingConfig,
	) {
		this.enabled = config.enabled;
		this.webhookSecret = config.webhookSecret;
		this.stripe = config.stripe ?? (config.secretKey ? createStripeClient(config.secretKey) : undefined);
		this.prices = new PriceResolver(this.stripe, config.prices);
	}

	private requireEnabled(): Stripe {
		if (!this.enabled || !this.stripe) {
			throw new ProblemError(
				'unavailable',
				'Stripe billing is not enabled on this self-hosted instance. All features are unmetered.',
			);
		}
		return this.stripe;
	}

	private requireReader(p: BillingPrincipal): void {
		if (!isAdmin(p)) {
			throw new ProblemError('forbidden', 'Only workspace owners and admins can view billing settings.');
		}
	}

	private requireOwner(p: BillingPrincipal): void {
		if (p.workspaceRole !== 'owner') {
			throw new ProblemError('forbidden', 'Only workspace owners can manage billing and subscriptions.');
		}
	}

	private buildStatusResponse(
		p: BillingPrincipal,
		record: WorkspaceBillingRecord | undefined,
		usage: WorkspaceUsage,
	): BillingStatusResponse {
		const entitlements = evaluateEntitlements(record, this.enabled);
		const plan: BillingPlan = this.enabled ? (record?.plan ?? 'free') : 'enterprise';
		const status: BillingStatus = this.enabled ? (record?.status ?? 'active') : 'active';
		const hasSubscription = Boolean(record?.stripeSubscriptionId && status !== 'canceled');
		const trialActive = this.enabled && status === 'trialing';
		const trialEndsAt = record?.trialEndsAt ?? null;
		const trialUsedAt = record?.trialUsedAt ?? null;
		const trialEligible = this.enabled && !trialUsedAt && !hasSubscription && plan === 'free';
		const daysRemaining =
			trialActive && trialEndsAt
				? Math.max(0, Math.ceil((trialEndsAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)))
				: null;

		return {
			billingEnabled: this.enabled,
			mode: this.enabled ? 'cloud' : 'self_hosted',
			canManage: p.workspaceRole === 'owner',
			plan,
			billingInterval: this.enabled ? (record?.billingInterval ?? null) : null,
			status,
			trial: {
				eligible: trialEligible,
				active: trialActive,
				endsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
				usedAt: trialUsedAt ? trialUsedAt.toISOString() : null,
				daysRemaining,
			},
			currentPeriodEnd: record?.currentPeriodEnd ? record.currentPeriodEnd.toISOString() : null,
			cancelAtPeriodEnd: Boolean(record?.cancelAtPeriodEnd),
			hasSubscription,
			hasCustomer: Boolean(record?.stripeCustomerId),
			extraBuilders: record?.extraBuilders ?? 0,
			addons: record?.addons ?? { ...EMPTY_BILLING_ADDONS },
			entitlements,
			usage,
			catalog: {
				plans: PLAN_CATALOG,
				addons: ADDON_CATALOG,
			},
		};
	}

	async getStatus(p: BillingPrincipal): Promise<BillingStatusResponse> {
		this.requireReader(p);
		const [record, usage] = await Promise.all([
			this.core.db
				.forWorkspace({ workspaceId: p.workspaceId }, 'billing-read')
				.run((tx) => getWorkspaceBilling(tx, p.workspaceId)),
			getWorkspaceUsage(this.core.db, p.workspaceId),
		]);
		return this.buildStatusResponse(p, record, usage);
	}

	async createCheckout(
		p: BillingPrincipal,
		user: { email: string; name: string },
		input: CheckoutInput,
	): Promise<{ url: string; kind: 'checkout' | 'portal'; trialApplied: boolean }> {
		this.requireOwner(p);
		const stripe = this.requireEnabled();
		const returnUrl = `${this.webUrl}/w/${p.workspaceSlug}/workspace/billing`;

		const existing = await this.core.db
			.forWorkspace({ workspaceId: p.workspaceId }, 'billing-checkout-read')
			.run((tx) => getWorkspaceBilling(tx, p.workspaceId));

		// If the workspace already has an active/trialing/past_due Stripe subscription, route through the Billing Portal
		// so Stripe safely manages upgrades, downgrades, and proration without creating duplicate subscriptions.
		if (
			existing?.stripeSubscriptionId &&
			existing.stripeCustomerId &&
			existing.status !== 'canceled' &&
			existing.status !== 'incomplete_expired'
		) {
			let portalUrl: string;
			try {
				const session = await stripe.billingPortal.sessions.create({
					customer: existing.stripeCustomerId,
					return_url: returnUrl,
					flow_data: {
						type: 'subscription_update',
						subscription_update: { subscription: existing.stripeSubscriptionId },
					},
				});
				portalUrl = session.url;
			} catch {
				const session = await stripe.billingPortal.sessions.create({
					customer: existing.stripeCustomerId,
					return_url: returnUrl,
				});
				portalUrl = session.url;
			}
			return { url: portalUrl, kind: 'portal', trialApplied: false };
		}

		let customerId = existing?.stripeCustomerId ?? null;
		if (!customerId) {
			const ws = await this.core.db
				.forWorkspace({ workspaceId: p.workspaceId }, 'billing-ws-name')
				.run((tx) =>
					tx.selectFrom('workspaces').select(['name', 'slug']).where('id', '=', p.workspaceId).executeTakeFirst(),
				);
			const customer = await stripe.customers.create({
				email: user.email,
				name: ws?.name ?? user.name,
				metadata: {
					workspaceId: p.workspaceId,
					workspaceSlug: ws?.slug ?? p.workspaceSlug,
				},
			});
			customerId = customer.id;
			await this.core.db.writeAs({ workspaceId: p.workspaceId }).run((tx) =>
				upsertWorkspaceBilling(tx, {
					workspaceId: p.workspaceId,
					stripeCustomerId: customerId,
				}),
			);
		}

		const priceId = await this.prices.resolve(priceKeyForPlan(input.plan, input.billingInterval));
		const trialApplied = !existing?.trialUsedAt;

		const session = await stripe.checkout.sessions.create({
			mode: 'subscription',
			customer: customerId,
			client_reference_id: p.workspaceId,
			allow_promotion_codes: true,
			line_items: [{ price: priceId, quantity: 1 }],
			metadata: {
				workspaceId: p.workspaceId,
				plan: input.plan,
				billingInterval: input.billingInterval,
			},
			subscription_data: {
				...(trialApplied ? { trial_period_days: TRIAL_PERIOD_DAYS } : {}),
				metadata: {
					workspaceId: p.workspaceId,
					plan: input.plan,
					billingInterval: input.billingInterval,
				},
			},
			success_url: `${returnUrl}?checkout=success`,
			cancel_url: `${returnUrl}?checkout=canceled`,
		});

		if (!session.url) {
			throw new ProblemError('internal', 'Stripe Checkout did not return a redirect URL.');
		}
		return { url: session.url, kind: 'checkout', trialApplied };
	}

	async createPortal(p: BillingPrincipal): Promise<{ url: string }> {
		this.requireOwner(p);
		const stripe = this.requireEnabled();
		const existing = await this.core.db
			.forWorkspace({ workspaceId: p.workspaceId }, 'billing-portal-read')
			.run((tx) => getWorkspaceBilling(tx, p.workspaceId));

		if (!existing?.stripeCustomerId) {
			throw new ProblemError(
				'badRequest',
				'This workspace does not have a Stripe billing account yet. Start a Pro or Business trial first.',
			);
		}

		const session = await stripe.billingPortal.sessions.create({
			customer: existing.stripeCustomerId,
			return_url: `${this.webUrl}/w/${p.workspaceSlug}/workspace/billing`,
		});
		return { url: session.url };
	}

	async updateAddons(p: BillingPrincipal, input: UpdateAddonsInput): Promise<BillingStatusResponse> {
		this.requireOwner(p);
		const stripe = this.requireEnabled();

		const existing = await this.core.db
			.forWorkspace({ workspaceId: p.workspaceId }, 'billing-addons-read')
			.run((tx) => getWorkspaceBilling(tx, p.workspaceId));

		if (
			!existing?.stripeSubscriptionId ||
			(existing.plan !== 'pro' && existing.plan !== 'business') ||
			(existing.status !== 'active' && existing.status !== 'trialing')
		) {
			throw new ProblemError(
				'validation',
				'Recurring add-ons require an active Pro or Business subscription. Start a plan first.',
			);
		}

		if (input.sms_starter === true && input.sms_growth === true) {
			throw new ProblemError('validation', 'Choose either SMS Starter or SMS Growth, not both.');
		}

		const desired: Partial<Record<AddonKey, number>> = {};
		if (input.extra_builders !== undefined) {
			if (!Number.isInteger(input.extra_builders) || input.extra_builders < 0 || input.extra_builders > 500) {
				throw new ProblemError('validation', 'Extra builders must be a whole number between 0 and 500.');
			}
			if (input.extra_builders > 0 && existing.plan !== 'business') {
				throw new ProblemError('validation', 'Extra builder seats ($10/mo) are available on the Business plan.');
			}
			desired.extra_builders = input.extra_builders;
		}
		if (input.payments_flat !== undefined) {
			desired.payments_flat = input.payments_flat ? 1 : 0;
		}
		if (input.email_25k !== undefined) {
			if (!Number.isInteger(input.email_25k) || input.email_25k < 0 || input.email_25k > 100) {
				throw new ProblemError('validation', 'Extra email packs must be a whole number between 0 and 100.');
			}
			desired.email_25k = input.email_25k;
		}
		if (input.sms_starter !== undefined) {
			desired.sms_starter = input.sms_starter ? 1 : 0;
			if (input.sms_starter && input.sms_growth === undefined) desired.sms_growth = 0;
		}
		if (input.sms_growth !== undefined) {
			desired.sms_growth = input.sms_growth ? 1 : 0;
			if (input.sms_growth && input.sms_starter === undefined) desired.sms_starter = 0;
		}

		const requestedKeys = Object.keys(desired) as AddonKey[];
		if (requestedKeys.length === 0) {
			return this.getStatus(p);
		}

		const subscription = await stripe.subscriptions.retrieve(existing.stripeSubscriptionId, {
			expand: ['items.data.price'],
		});

		const itemUpdates: Stripe.SubscriptionUpdateParams.Item[] = [];
		for (const addonKey of requestedKeys) {
			const qty = desired[addonKey] ?? 0;
			const priceKey = priceKeyForAddon(addonKey);
			const targetPriceId = await this.prices.resolve(priceKey);
			const currentItem = subscription.items.data.find((item) => {
				const identified = this.prices.identifyPrice(item.price?.id, item.price?.lookup_key);
				return identified === priceKey || item.price?.id === targetPriceId;
			});

			if (qty === 0) {
				if (currentItem) {
					itemUpdates.push({ id: currentItem.id, deleted: true });
				}
			} else if (currentItem) {
				if ((currentItem.quantity ?? 1) !== qty) {
					itemUpdates.push({ id: currentItem.id, quantity: qty });
				}
			} else {
				itemUpdates.push({ price: targetPriceId, quantity: qty });
			}
		}

		let synced = subscription;
		if (itemUpdates.length > 0) {
			synced = await stripe.subscriptions.update(subscription.id, {
				items: itemUpdates,
				proration_behavior: 'create_prorations',
				expand: ['items.data.price'],
			});
		}

		const updatedRecord = await this.core.db
			.writeAs({ workspaceId: p.workspaceId })
			.run((tx) => this.syncSubscriptionRow(tx, p.workspaceId, synced));
		const usage = await getWorkspaceUsage(this.core.db, p.workspaceId);
		return this.buildStatusResponse(p, updatedRecord, usage);
	}

	/** Verify raw Stripe webhook payload & signature, record idempotency key, and sync workspace_billing. */
	async handleWebhook(
		rawBody: string,
		signature: string | undefined,
	): Promise<{ received: true; duplicate?: boolean }> {
		const stripe = this.requireEnabled();
		if (!this.webhookSecret) {
			throw new ProblemError('unavailable', 'STRIPE_WEBHOOK_SECRET is not configured on this server.');
		}
		if (!signature) {
			throw new ProblemError('badRequest', 'Missing Stripe-Signature header.');
		}
		let event: Stripe.Event;
		try {
			event = stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
		} catch {
			throw new ProblemError('badRequest', 'Invalid Stripe webhook signature.');
		}

		// Pre-fetch subscription outside the DB transaction for checkout.session.completed when available.
		let checkoutSub: Stripe.Subscription | undefined;
		if (event.type === 'checkout.session.completed') {
			const session = event.data.object as Stripe.Checkout.Session;
			const subId = asId(session.subscription);
			if (subId) {
				try {
					checkoutSub = await stripe.subscriptions.retrieve(subId, { expand: ['items.data.price'] });
				} catch {
					// Graceful fallback: sync using checkout session metadata; subscription.created will follow.
				}
			}
		}

		const processed = await this.core.db.systemWrite('stripe-webhook').run(async (tx) => {
			const isNew = await recordStripeWebhookEvent(tx, event.id, event.type);
			if (!isNew) return false;

			switch (event.type) {
				case 'checkout.session.completed': {
					const session = event.data.object as Stripe.Checkout.Session;
					const workspaceId = session.client_reference_id ?? session.metadata?.workspaceId ?? null;
					const customerId = asId(session.customer);
					const subId = asId(session.subscription);
					const targetWsId =
						workspaceId ?? (customerId ? (await getWorkspaceBillingByCustomerId(tx, customerId))?.workspaceId : null);
					if (!targetWsId) break;

					if (checkoutSub) {
						await this.syncSubscriptionRow(tx, targetWsId, checkoutSub);
					} else {
						const plan = parsePlan(session.metadata?.plan);
						const billingInterval = parseInterval(session.metadata?.billingInterval);
						await upsertWorkspaceBilling(tx, {
							workspaceId: targetWsId,
							...(customerId ? { stripeCustomerId: customerId } : {}),
							...(subId ? { stripeSubscriptionId: subId } : {}),
							...(plan ? { plan } : {}),
							...(billingInterval ? { billingInterval } : {}),
						});
					}
					break;
				}
				case 'customer.subscription.created':
				case 'customer.subscription.updated': {
					const sub = event.data.object as Stripe.Subscription;
					const workspaceId = await this.resolveWorkspaceIdForSubscription(tx, sub);
					if (!workspaceId) break;
					await this.syncSubscriptionRow(tx, workspaceId, sub);
					break;
				}
				case 'customer.subscription.deleted': {
					const sub = event.data.object as Stripe.Subscription;
					const workspaceId = await this.resolveWorkspaceIdForSubscription(tx, sub);
					if (!workspaceId) break;
					const customerId = asId(sub.customer);
					await upsertWorkspaceBilling(tx, {
						workspaceId,
						...(customerId ? { stripeCustomerId: customerId } : {}),
						stripeSubscriptionId: null,
						plan: 'free',
						billingInterval: null,
						status: 'canceled',
						trialEndsAt: null,
						currentPeriodEnd: null,
						cancelAtPeriodEnd: false,
						extraBuilders: 0,
						addons: { ...EMPTY_BILLING_ADDONS },
					});
					break;
				}
				case 'invoice.payment_failed': {
					const invoice = event.data.object as Stripe.Invoice;
					const subId = invoiceSubscriptionId(invoice);
					const customerId = asId(invoice.customer);
					const existing =
						(subId ? await getWorkspaceBillingBySubscriptionId(tx, subId) : undefined) ??
						(customerId ? await getWorkspaceBillingByCustomerId(tx, customerId) : undefined);
					if (!existing) break;
					await upsertWorkspaceBilling(tx, {
						workspaceId: existing.workspaceId,
						status: 'past_due',
					});
					break;
				}
				default:
					break;
			}
			return true;
		});

		return processed ? { received: true } : { received: true, duplicate: true };
	}

	private async resolveWorkspaceIdForSubscription(tx: Tx, sub: Stripe.Subscription): Promise<string | null> {
		if (sub.metadata?.workspaceId) return sub.metadata.workspaceId;
		const bySub = await getWorkspaceBillingBySubscriptionId(tx, sub.id);
		if (bySub) return bySub.workspaceId;
		const customerId = asId(sub.customer);
		if (customerId) {
			const byCustomer = await getWorkspaceBillingByCustomerId(tx, customerId);
			if (byCustomer) return byCustomer.workspaceId;
		}
		return null;
	}

	private async syncSubscriptionRow(
		tx: Tx,
		workspaceId: string,
		sub: Stripe.Subscription,
	): Promise<WorkspaceBillingRecord> {
		const customerId = asId(sub.customer);
		const status = sub.status as BillingStatus;
		const isCanceled = status === 'canceled' || status === 'incomplete_expired';

		let plan: BillingPlan | undefined = parsePlan(sub.metadata?.plan);
		let billingInterval: BillingInterval | undefined = parseInterval(sub.metadata?.billingInterval);
		let extraBuilders = 0;
		const addons: BillingAddons = { ...EMPTY_BILLING_ADDONS };

		for (const item of sub.items?.data ?? []) {
			const price = item.price;
			const identified = this.prices.identifyPrice(price?.id, price?.lookup_key);
			const qty = Math.max(0, item.quantity ?? 1);
			if (identified) {
				const spec = PRICE_SPEC_BY_KEY[identified];
				if (spec.plan) {
					plan = spec.plan;
					billingInterval = spec.billingInterval;
				} else if (spec.addon === 'extra_builders') {
					extraBuilders = qty;
				} else if (spec.addon === 'payments_flat') {
					addons.payments_flat = qty > 0;
				} else if (spec.addon === 'email_25k') {
					addons.email_25k = qty;
				} else if (spec.addon === 'sms_starter') {
					addons.sms_starter = qty > 0;
				} else if (spec.addon === 'sms_growth') {
					addons.sms_growth = qty > 0;
				}
			} else if (!billingInterval && price?.recurring?.interval) {
				billingInterval = price.recurring.interval === 'year' ? 'annual' : 'monthly';
			}
		}

		// Ensure mutually exclusive SMS packs prefer growth if both ever appear.
		if (addons.sms_growth) addons.sms_starter = false;

		const trialEndsAt = typeof sub.trial_end === 'number' ? new Date(sub.trial_end * 1000) : null;
		const usedTrial = status === 'trialing' || typeof sub.trial_end === 'number';
		const periodEnd = subscriptionPeriodEnd(sub);

		return upsertWorkspaceBilling(tx, {
			workspaceId,
			...(customerId ? { stripeCustomerId: customerId } : {}),
			stripeSubscriptionId: isCanceled ? null : sub.id,
			plan: isCanceled ? 'free' : (plan ?? 'pro'),
			billingInterval: isCanceled ? null : (billingInterval ?? null),
			status,
			trialEndsAt: isCanceled ? null : trialEndsAt,
			...(usedTrial ? { trialUsedAt: new Date() } : {}),
			currentPeriodEnd: isCanceled ? null : periodEnd,
			cancelAtPeriodEnd: isCanceled ? false : Boolean(sub.cancel_at_period_end),
			extraBuilders: isCanceled ? 0 : extraBuilders,
			addons: isCanceled ? { ...EMPTY_BILLING_ADDONS } : addons,
		});
	}
}
