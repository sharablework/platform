/**
 * Hono routes for platform subscription billing (`/api/w/:ws/billing/*`)
 * and Stripe webhooks (`/api/webhooks/stripe`).
 */
import { ProblemError } from '@sharablework/metadata';
import type { Hono } from 'hono';
import { type Env, jsonBody } from '../context.ts';
import type { PaidPlan } from './catalog.ts';
import type { BillingService, UpdateAddonsInput } from './service.ts';

export function mountWorkspaceBillingRoutes(ws: Hono<Env>, billing: BillingService): void {
	ws.get('/billing', async (c) => {
		const res = await billing.getStatus(c.get('principal'));
		return c.json(res, 200, { 'cache-control': 'no-store' });
	});

	ws.post('/billing/checkout', async (c) => {
		const body = await jsonBody(c);
		const plan = body.plan;
		const rawInterval = body.billingInterval ?? body.billing;
		if (plan !== 'pro' && plan !== 'business') {
			throw new ProblemError('validation', "Choose a paid plan: 'pro' or 'business'.");
		}
		if (rawInterval !== 'annual' && rawInterval !== 'monthly') {
			throw new ProblemError('validation', "Choose a billing interval: 'annual' or 'monthly'.");
		}
		const user = c.get('user');
		const res = await billing.createCheckout(
			c.get('principal'),
			{ email: user.email, name: user.name },
			{ plan: plan as PaidPlan, billingInterval: rawInterval },
		);
		return c.json(res);
	});

	ws.post('/billing/portal', async (c) => {
		const res = await billing.createPortal(c.get('principal'));
		return c.json(res);
	});

	ws.post('/billing/addons', async (c) => {
		const body = await jsonBody(c);
		const input: UpdateAddonsInput = {};
		if (body.extra_builders !== undefined) {
			if (typeof body.extra_builders !== 'number') {
				throw new ProblemError('validation', "'extra_builders' must be a number.");
			}
			input.extra_builders = body.extra_builders;
		}
		if (body.payments_flat !== undefined) {
			if (typeof body.payments_flat !== 'boolean') {
				throw new ProblemError('validation', "'payments_flat' must be a boolean.");
			}
			input.payments_flat = body.payments_flat;
		}
		if (body.email_25k !== undefined) {
			if (typeof body.email_25k !== 'number') {
				throw new ProblemError('validation', "'email_25k' must be a number.");
			}
			input.email_25k = body.email_25k;
		}
		if (body.sms_starter !== undefined) {
			if (typeof body.sms_starter !== 'boolean') {
				throw new ProblemError('validation', "'sms_starter' must be a boolean.");
			}
			input.sms_starter = body.sms_starter;
		}
		if (body.sms_growth !== undefined) {
			if (typeof body.sms_growth !== 'boolean') {
				throw new ProblemError('validation', "'sms_growth' must be a boolean.");
			}
			input.sms_growth = body.sms_growth;
		}
		const res = await billing.updateAddons(c.get('principal'), input);
		return c.json(res);
	});
}

export function mountStripeWebhookRoute(app: Hono<Env>, billing: BillingService): void {
	// Raw body signature verification before any JSON parsing.
	app.post('/api/webhooks/stripe', async (c) => {
		const rawBody = await c.req.text();
		const signature = c.req.header('stripe-signature');
		const res = await billing.handleWebhook(rawBody, signature);
		return c.json(res);
	});
}
