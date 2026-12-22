/**
 * Platform Stripe billing integration tests (real Postgres + RLS + Hono HTTP routes + Stripe HMAC webhook verification):
 * - Self-host unmetered mode when STRIPE_SECRET_KEY is unset
 * - Cloud RBAC (owner/admin read, owner-only mutations)
 * - Checkout session creation + 14-day free trial granted strictly once per workspace
 * - Raw-body Stripe webhook signature verification + strict idempotency (`stripe_webhook_events`)
 * - Subscription lifecycle sync (`checkout.session.completed`, `customer.subscription.*`, `invoice.payment_failed`)
 * - Recurring add-on management (`extra_builders`, `payments_flat`, `email_25k`, `sms_starter`, `sms_growth`)
 * - Plan entitlement enforcement across Free, Pro, and Business
 */
import { type BillingConfig, createStripeClient, type StripePriceMap } from '@sharablework/api';
import { emptyApp } from '@sharablework/metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

function appBody(slug: string, name: string, ownerMemberId: string) {
	const { id: _id, ...rest } = emptyApp({ slug, name, owner: ownerMemberId });
	return rest;
}

const TEST_WEBHOOK_SECRET = 'whsec_test_sharable_billing_secret_12345';
const TEST_PRICES: StripePriceMap = {
	pro_monthly: 'price_pro_monthly',
	pro_annual: 'price_pro_annual',
	business_monthly: 'price_business_monthly',
	business_annual: 'price_business_annual',
	addon_extra_builder: 'price_addon_extra_builder',
	addon_payments_flat: 'price_addon_payments_flat',
	addon_email_25k: 'price_addon_email_25k',
	addon_sms_starter: 'price_addon_sms_starter',
	addon_sms_growth: 'price_addon_sms_growth',
};

interface FakeSubItem {
	id: string;
	price: { id: string; lookup_key: string | null; recurring: { interval: 'month' | 'year' } };
	quantity: number;
	current_period_end: number;
}

interface FakeSub {
	id: string;
	object: 'subscription';
	customer: string;
	status: string;
	trial_end: number | null;
	cancel_at_period_end: boolean;
	metadata: Record<string, string>;
	items: { data: FakeSubItem[] };
}

function createFakeStripe() {
	const realStripe = createStripeClient('sk_test_fake_local_key_for_webhooks');
	const checkoutCalls: Array<Record<string, unknown>> = [];
	const portalCalls: Array<Record<string, unknown>> = [];
	const subs = new Map<string, FakeSub>();
	let customerSeq = 0;
	let itemSeq = 0;

	const stripe = {
		webhooks: realStripe.webhooks,
		customers: {
			create: async (params: Record<string, unknown>) => ({
				id: `cus_test_${++customerSeq}`,
				...params,
			}),
		},
		checkout: {
			sessions: {
				create: async (params: Record<string, unknown>) => {
					checkoutCalls.push(params);
					return {
						id: `cs_test_${checkoutCalls.length}`,
						url: `https://checkout.stripe.test/session/${checkoutCalls.length}`,
					};
				},
			},
		},
		billingPortal: {
			sessions: {
				create: async (params: Record<string, unknown>) => {
					portalCalls.push(params);
					return {
						id: `bps_test_${portalCalls.length}`,
						url: `https://billing.stripe.test/portal/${portalCalls.length}`,
					};
				},
			},
		},
		subscriptions: {
			retrieve: async (id: string) => {
				const s = subs.get(id);
				if (!s) throw new Error(`No fake subscription ${id}`);
				return structuredClone(s);
			},
			update: async (
				id: string,
				params: { items?: Array<{ id?: string; price?: string; quantity?: number; deleted?: boolean }> },
			) => {
				const s = subs.get(id);
				if (!s) throw new Error(`No fake subscription ${id}`);
				for (const mod of params.items ?? []) {
					if (mod.deleted && mod.id) {
						s.items.data = s.items.data.filter((it) => it.id !== mod.id);
					} else if (mod.id) {
						const existing = s.items.data.find((it) => it.id === mod.id);
						if (existing && mod.quantity !== undefined) existing.quantity = mod.quantity;
					} else if (mod.price) {
						s.items.data.push({
							id: `si_test_${++itemSeq}`,
							price: { id: mod.price, lookup_key: null, recurring: { interval: 'month' } },
							quantity: mod.quantity ?? 1,
							current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400,
						});
					}
				}
				return structuredClone(s);
			},
		},
	} as unknown as NonNullable<BillingConfig['stripe']>;

	return { stripe, checkoutCalls, portalCalls, subs, realStripe };
}

async function sendSignedWebhook(
	env: TestEnv,
	realStripe: ReturnType<typeof createStripeClient>,
	event: Record<string, unknown>,
	opts: { secret?: string; omitSignature?: boolean } = {},
) {
	const payload = JSON.stringify(event);
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (!opts.omitSignature) {
		headers['stripe-signature'] = realStripe.webhooks.generateTestHeaderString({
			payload,
			secret: opts.secret ?? TEST_WEBHOOK_SECRET,
		});
	}
	const res = await env.server.app.request('/api/webhooks/stripe', {
		method: 'POST',
		headers,
		body: payload,
	});
	const text = await res.text();
	return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function firstWorkspace(client: Client): Promise<{ id: string; slug: string; memberId: string }> {
	const me = await client.request('GET', '/api/me');
	expect(me.status).toBe(200);
	return me.body.workspaces[0];
}

describe('self-hosted billing safety (STRIPE_SECRET_KEY unset)', () => {
	let env: TestEnv;
	let owner: Client;
	let ws: { id: string; slug: string; memberId: string };

	beforeAll(async () => {
		env = await startTestEnv({ billing: { enabled: false, prices: {} } });
		owner = await signUp(env, 'selfhost@example.com', 'Self Hoster');
		ws = await firstWorkspace(owner);
	});

	afterAll(async () => {
		await env.stop();
	});

	it('reports self_hosted unmetered entitlements and never blocks app creation or sandboxes', async () => {
		const res = await owner.request('GET', `/api/w/${ws.slug}/billing`);
		expect(res.status).toBe(200);
		expect(res.body.billingEnabled).toBe(false);
		expect(res.body.mode).toBe('self_hosted');
		expect(res.body.entitlements.maxApps).toBeNull();
		expect(res.body.entitlements.maxBuilders).toBeNull();
		expect(res.body.entitlements.ssoScim).toBe(true);

		// Checkout clearly explains Stripe is disabled on self-hosted instances.
		const checkout = await owner.request('POST', `/api/w/${ws.slug}/billing/checkout`, {
			plan: 'pro',
			billingInterval: 'annual',
		});
		expect(checkout.status).toBe(503);

		// Creating 4 apps and a sandbox succeeds without friction.
		for (let i = 1; i <= 4; i++) {
			const put = await owner.request(
				'PUT',
				`/api/admin/v1/w/${ws.slug}/apps/app-${i}`,
				appBody(`app-${i}`, `App ${i}`, ws.memberId),
			);
			expect(put.status).toBe(201);
		}
		const sb = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/environments`, { name: 'staging' });
		expect(sb.status).toBe(201);
	});
});

describe('Stripe cloud billing, webhooks, 14-day trial-once & entitlements', () => {
	let env: TestEnv;
	let fake: ReturnType<typeof createFakeStripe>;
	let owner: Client;
	let adminUser: Client;
	let memberUser: Client;
	let ws: { id: string; slug: string; memberId: string };

	beforeAll(async () => {
		fake = createFakeStripe();
		const billing: BillingConfig = {
			enabled: true,
			secretKey: 'sk_test_fake',
			webhookSecret: TEST_WEBHOOK_SECRET,
			prices: TEST_PRICES,
			stripe: fake.stripe,
		};
		env = await startTestEnv({ billing });
		owner = await signUp(env, 'owner@acme.test', 'Alice Owner');
		adminUser = await signUp(env, 'admin@acme.test', 'Bob Admin');
		memberUser = await signUp(env, 'member@acme.test', 'Carol Member');
		ws = await firstWorkspace(owner);

		// Add admin and member directly in DB so we can test RBAC cleanly on Free tier.
		await env.server.core.db.systemWrite('test-seed-members').run(async (tx) => {
			await tx
				.insertInto('members')
				.values([
					{
						id: 'mem_admin_test',
						workspace_id: ws.id,
						user_id: adminUser.userId,
						role: 'admin',
						display_name: 'Bob Admin',
						email: 'admin@acme.test',
					},
					{
						id: 'mem_member_test',
						workspace_id: ws.id,
						user_id: memberUser.userId,
						role: 'member',
						display_name: 'Carol Member',
						email: 'member@acme.test',
					},
				])
				.execute();
		});
	});

	afterAll(async () => {
		await env.stop();
	});

	it('enforces owner/admin read and owner-only mutation RBAC', async () => {
		const memberRead = await memberUser.request('GET', `/api/w/${ws.slug}/billing`);
		expect(memberRead.status).toBe(403);

		const adminRead = await adminUser.request('GET', `/api/w/${ws.slug}/billing`);
		expect(adminRead.status).toBe(200);
		expect(adminRead.body.canManage).toBe(false);
		expect(adminRead.body.plan).toBe('free');
		expect(adminRead.body.trial.eligible).toBe(true);

		const adminCheckout = await adminUser.request('POST', `/api/w/${ws.slug}/billing/checkout`, {
			plan: 'pro',
			billingInterval: 'annual',
		});
		expect(adminCheckout.status).toBe(403);

		const adminPortal = await adminUser.request('POST', `/api/w/${ws.slug}/billing/portal`, {});
		expect(adminPortal.status).toBe(403);

		const adminAddons = await adminUser.request('POST', `/api/w/${ws.slug}/billing/addons`, {
			payments_flat: true,
		});
		expect(adminAddons.status).toBe(403);
	});

	it('blocks Free-tier gated features and add-ons before upgrading', async () => {
		// Create 3 apps on Free -> ok; 4th app -> blocked with 403
		for (let i = 1; i <= 3; i++) {
			const put = await owner.request(
				'PUT',
				`/api/admin/v1/w/${ws.slug}/apps/free-app-${i}`,
				appBody(`free-app-${i}`, `Free App ${i}`, ws.memberId),
			);
			expect(put.status).toBe(201);
		}
		const fourth = await owner.request(
			'PUT',
			`/api/admin/v1/w/${ws.slug}/apps/free-app-4`,
			appBody('free-app-4', 'Free App 4', ws.memberId),
		);
		expect(fourth.status).toBe(403);
		expect(fourth.body.detail).toContain('up to 3 apps');

		// Updating an existing app on Free is still allowed.
		const updateExisting = await owner.request(
			'PUT',
			`/api/admin/v1/w/${ws.slug}/apps/free-app-1`,
			appBody('free-app-1', 'Free App 1 Updated', ws.memberId),
		);
		expect(updateExisting.status).toBe(200);

		// Salesforce connector blocked on Free
		const sf = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/connections/start`, {
			connector: 'salesforce',
		});
		expect(sf.status).toBe(403);
		expect(sf.body.detail).toContain('Business');

		// Sandboxes & SCIM blocked on Free
		const sb = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/environments`, { name: 'sandbox1' });
		expect(sb.status).toBe(403);
		const scim = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/scim-tokens`, { label: 'Okta' });
		expect(scim.status).toBe(403);

		// Add-ons blocked on Free
		const addon = await owner.request('POST', `/api/w/${ws.slug}/billing/addons`, { payments_flat: true });
		expect(addon.status).toBe(422);
		expect(addon.body.detail).toContain('Pro or Business');
	});

	it('creates first Checkout session with 14-day free trial and promo codes', async () => {
		const res = await owner.request('POST', `/api/w/${ws.slug}/billing/checkout`, {
			plan: 'pro',
			billingInterval: 'annual',
		});
		expect(res.status).toBe(200);
		expect(res.body.kind).toBe('checkout');
		expect(res.body.trialApplied).toBe(true);
		expect(res.body.url).toContain('checkout.stripe.test');

		const call = fake.checkoutCalls.at(-1)!;
		expect(call.mode).toBe('subscription');
		expect(call.client_reference_id).toBe(ws.id);
		expect(call.allow_promotion_codes).toBe(true);
		expect(call.metadata).toEqual({ workspaceId: ws.id, plan: 'pro', billingInterval: 'annual' });
		expect((call.subscription_data as { trial_period_days?: number }).trial_period_days).toBe(14);
	});

	it('verifies Stripe webhook signatures on raw body and enforces idempotency', async () => {
		const event = {
			id: 'evt_sig_test_1',
			object: 'event',
			type: 'customer.subscription.created',
			data: { object: {} },
		};
		const noSig = await sendSignedWebhook(env, fake.realStripe, event, { omitSignature: true });
		expect(noSig.status).toBe(400);

		const badSig = await sendSignedWebhook(env, fake.realStripe, event, { secret: 'whsec_wrong_secret' });
		expect(badSig.status).toBe(400);

		// Valid trial subscription created event
		const trialEnd = Math.floor(Date.now() / 1000) + 14 * 86_400;
		const periodEnd = trialEnd;
		const sub: FakeSub = {
			id: 'sub_pro_1',
			object: 'subscription',
			customer: 'cus_test_1',
			status: 'trialing',
			trial_end: trialEnd,
			cancel_at_period_end: false,
			metadata: { workspaceId: ws.id, plan: 'pro', billingInterval: 'annual' },
			items: {
				data: [
					{
						id: 'si_base_pro',
						price: { id: TEST_PRICES.pro_annual!, lookup_key: 'sharable_pro_annual', recurring: { interval: 'year' } },
						quantity: 1,
						current_period_end: periodEnd,
					},
				],
			},
		};
		fake.subs.set(sub.id, sub);

		const createdEvent = {
			id: 'evt_sub_created_1',
			object: 'event',
			type: 'customer.subscription.created',
			data: { object: sub },
		};
		const ok = await sendSignedWebhook(env, fake.realStripe, createdEvent);
		expect(ok.status).toBe(200);
		expect(ok.body).toEqual({ received: true });

		// Duplicate replay of exact same event_id must be ignored idempotently.
		const dup = await sendSignedWebhook(env, fake.realStripe, createdEvent);
		expect(dup.status).toBe(200);
		expect(dup.body).toEqual({ received: true, duplicate: true });

		// Workspace is now on Pro (trialing) with trial_used_at set and 4th app unlocked!
		const status = await owner.request('GET', `/api/w/${ws.slug}/billing`);
		expect(status.status).toBe(200);
		expect(status.body.plan).toBe('pro');
		expect(status.body.billingInterval).toBe('annual');
		expect(status.body.status).toBe('trialing');
		expect(status.body.trial.active).toBe(true);
		expect(status.body.trial.eligible).toBe(false);
		expect(status.body.trial.usedAt).toBeTruthy();
		expect(status.body.entitlements.maxApps).toBeNull();
		expect(status.body.entitlements.includedEmailsPerMonth).toBe(1_000);

		const fourth = await owner.request(
			'PUT',
			`/api/admin/v1/w/${ws.slug}/apps/free-app-4`,
			appBody('free-app-4', 'Free App 4', ws.memberId),
		);
		expect(fourth.status).toBe(201);

		// Extra builders still blocked on Pro
		const proExtraBuilder = await owner.request('POST', `/api/w/${ws.slug}/billing/addons`, {
			extra_builders: 2,
		});
		expect(proExtraBuilder.status).toBe(422);

		// Checkout while already subscribed routes through Billing Portal instead of creating a duplicate subscription.
		const switchRes = await owner.request('POST', `/api/w/${ws.slug}/billing/checkout`, {
			plan: 'business',
			billingInterval: 'monthly',
		});
		expect(switchRes.status).toBe(200);
		expect(switchRes.body.kind).toBe('portal');
		expect(switchRes.body.url).toContain('billing.stripe.test/portal');
	});

	it('syncs Business upgrade, manages recurring add-ons, handles payment failure, and enforces trial-once after cancel', async () => {
		const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86_400;
		const bizSub: FakeSub = {
			id: 'sub_pro_1',
			object: 'subscription',
			customer: 'cus_test_1',
			status: 'active',
			trial_end: null,
			cancel_at_period_end: false,
			metadata: { workspaceId: ws.id, plan: 'business', billingInterval: 'monthly' },
			items: {
				data: [
					{
						id: 'si_base_biz',
						price: {
							id: TEST_PRICES.business_monthly!,
							lookup_key: 'sharable_business_monthly',
							recurring: { interval: 'month' },
						},
						quantity: 1,
						current_period_end: periodEnd,
					},
				],
			},
		};
		fake.subs.set(bizSub.id, bizSub);

		const upgraded = await sendSignedWebhook(env, fake.realStripe, {
			id: 'evt_sub_updated_biz',
			object: 'event',
			type: 'customer.subscription.updated',
			data: { object: bizSub },
		});
		expect(upgraded.status).toBe(200);

		// Business unlocks sandboxes & SCIM tokens
		const sb = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/environments`, { name: 'sandbox1' });
		expect(sb.status).toBe(201);
		const scim = await owner.request('POST', `/api/admin/v1/w/${ws.slug}/scim-tokens`, { label: 'Okta' });
		expect(scim.status).toBe(201);

		// Add recurring add-ons via POST /api/w/:ws/billing/addons
		const addonsRes = await owner.request('POST', `/api/w/${ws.slug}/billing/addons`, {
			extra_builders: 3,
			payments_flat: true,
			email_25k: 2,
			sms_growth: true,
		});
		expect(addonsRes.status).toBe(200);
		expect(addonsRes.body.extraBuilders).toBe(3);
		expect(addonsRes.body.addons).toEqual({
			payments_flat: true,
			email_25k: 2,
			sms_starter: false,
			sms_growth: true,
		});
		expect(addonsRes.body.entitlements.maxBuilders).toBe(18); // 15 + 3
		expect(addonsRes.body.entitlements.includedEmailsPerMonth).toBe(60_000); // 10K + 2*25K
		expect(addonsRes.body.entitlements.includedSmsPerMonth).toBe(5_000);
		expect(addonsRes.body.entitlements.paymentsFlatCap).toBe(true);

		// Portal session works for owner
		const portalRes = await owner.request('POST', `/api/w/${ws.slug}/billing/portal`, {});
		expect(portalRes.status).toBe(200);
		expect(portalRes.body.url).toContain('billing.stripe.test/portal');

		// invoice.payment_failed marks past_due without erasing plan or trial_used_at
		const failedInv = await sendSignedWebhook(env, fake.realStripe, {
			id: 'evt_inv_failed_1',
			object: 'event',
			type: 'invoice.payment_failed',
			data: {
				object: {
					id: 'in_test_1',
					object: 'invoice',
					customer: 'cus_test_1',
					parent: { subscription_details: { subscription: 'sub_pro_1' } },
				},
			},
		});
		expect(failedInv.status).toBe(200);
		const pastDue = await owner.request('GET', `/api/w/${ws.slug}/billing`);
		expect(pastDue.body.status).toBe('past_due');
		expect(pastDue.body.plan).toBe('business');

		// customer.subscription.deleted reverts to Free & resets add-ons, while PRESERVING trial_used_at!
		const deleted = await sendSignedWebhook(env, fake.realStripe, {
			id: 'evt_sub_deleted_1',
			object: 'event',
			type: 'customer.subscription.deleted',
			data: { object: { ...bizSub, status: 'canceled' } },
		});
		expect(deleted.status).toBe(200);

		const afterCancel = await owner.request('GET', `/api/w/${ws.slug}/billing`);
		expect(afterCancel.body.plan).toBe('free');
		expect(afterCancel.body.status).toBe('canceled');
		expect(afterCancel.body.hasSubscription).toBe(false);
		expect(afterCancel.body.hasCustomer).toBe(true);
		expect(afterCancel.body.extraBuilders).toBe(0);
		expect(afterCancel.body.addons.payments_flat).toBe(false);
		expect(afterCancel.body.trial.usedAt).toBeTruthy();
		expect(afterCancel.body.trial.eligible).toBe(false);

		// Second Checkout after cancellation MUST NOT grant a second 14-day free trial!
		const secondCheckout = await owner.request('POST', `/api/w/${ws.slug}/billing/checkout`, {
			plan: 'pro',
			billingInterval: 'monthly',
		});
		expect(secondCheckout.status).toBe(200);
		expect(secondCheckout.body.kind).toBe('checkout');
		expect(secondCheckout.body.trialApplied).toBe(false);
		const secondCall = fake.checkoutCalls.at(-1)!;
		expect((secondCall.subscription_data as { trial_period_days?: number }).trial_period_days).toBeUndefined();
	});
});
