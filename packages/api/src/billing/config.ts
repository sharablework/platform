/**
 * Stripe billing environment configuration and lazy price ID resolver.
 *
 * When `STRIPE_SECRET_KEY` is unset, `billingEnabled` is `false` and the server runs in unmetered self-hosted mode.
 */
import { ProblemError } from '@sharablework/metadata';
import Stripe from 'stripe';
import { PRICE_SPEC_BY_KEY, STRIPE_PRICE_SPECS, type StripePriceKey } from './catalog.ts';

export type StripePriceMap = Partial<Record<StripePriceKey, string>>;

export interface BillingConfig {
	enabled: boolean;
	secretKey?: string;
	webhookSecret?: string;
	prices: StripePriceMap;
	/** Optional pre-built Stripe client (for tests). */
	stripe?: Stripe;
}

export function billingConfigFromEnv(env: Record<string, string | undefined> = process.env): BillingConfig {
	const secretKey = env.STRIPE_SECRET_KEY?.trim() || undefined;
	const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() || undefined;
	const prices: StripePriceMap = {};
	for (const spec of STRIPE_PRICE_SPECS) {
		const v = env[spec.envVar]?.trim();
		if (v) prices[spec.key] = v;
	}
	return {
		enabled: Boolean(secretKey),
		...(secretKey ? { secretKey } : {}),
		...(webhookSecret ? { webhookSecret } : {}),
		prices,
	};
}

export function createStripeClient(secretKey: string): Stripe {
	return new Stripe(secretKey, {
		appInfo: { name: 'Sharable Platform', url: 'https://sharable.work' },
	});
}

/**
 * Resolves a Stripe Price ID for a catalog key, checking explicit `STRIPE_PRICE_*` env vars first and
 * falling back to Stripe `lookup_key` lookup with in-memory caching.
 */
export class PriceResolver {
	private readonly cache = new Map<StripePriceKey, string>();
	private readonly reverse = new Map<string, StripePriceKey>();

	constructor(
		private readonly stripe: Stripe | undefined,
		initial: StripePriceMap,
	) {
		for (const [k, id] of Object.entries(initial) as [StripePriceKey, string | undefined][]) {
			if (id) {
				this.cache.set(k, id);
				this.reverse.set(id, k);
			}
		}
	}

	/** Reverse-lookup a catalog key from a Stripe Price ID or lookup_key. */
	identifyPrice(priceId: string | undefined, lookupKey?: string | null): StripePriceKey | undefined {
		if (priceId) {
			const hit = this.reverse.get(priceId);
			if (hit) return hit;
		}
		if (lookupKey) {
			const spec = STRIPE_PRICE_SPECS.find((s) => s.lookupKey === lookupKey);
			if (spec) return spec.key;
		}
		return undefined;
	}

	async resolve(key: StripePriceKey): Promise<string> {
		const cached = this.cache.get(key);
		if (cached) return cached;
		const spec = PRICE_SPEC_BY_KEY[key];
		if (!this.stripe) {
			throw new ProblemError('unavailable', `Stripe price '${spec.envVar}' is not configured.`);
		}
		const found = await this.stripe.prices.list({
			lookup_keys: [spec.lookupKey],
			active: true,
			limit: 1,
		});
		const price = found.data[0];
		if (!price) {
			throw new ProblemError(
				'unavailable',
				`Stripe price '${spec.lookupKey}' was not found. Run 'pnpm stripe:bootstrap' or set ${spec.envVar}.`,
			);
		}
		this.cache.set(key, price.id);
		this.reverse.set(price.id, key);
		return price.id;
	}
}
