/**
 * Idempotent Stripe catalog bootstrap: creates or looks up Sharable Products and Prices
 * via deterministic `lookup_key`s and returns the resolved `STRIPE_PRICE_*` env mapping.
 */
import type Stripe from 'stripe';
import { STRIPE_PRICE_SPECS, type StripePriceSpec } from './catalog.ts';

export interface BootstrapPriceResult {
	key: StripePriceSpec['key'];
	envVar: string;
	lookupKey: string;
	productId: string;
	priceId: string;
	created: boolean;
}

export async function bootstrapStripeCatalog(stripe: Stripe): Promise<BootstrapPriceResult[]> {
	// Load existing active products to match by metadata.sharable_product.
	const productByKey = new Map<string, string>();
	for await (const product of stripe.products.list({ active: true, limit: 100 })) {
		const k = product.metadata?.sharable_product;
		if (k && !productByKey.has(k)) productByKey.set(k, product.id);
	}

	const ensureProduct = async (spec: StripePriceSpec): Promise<string> => {
		const existing = productByKey.get(spec.productKey);
		if (existing) return existing;
		const created = await stripe.products.create({
			name: spec.productName,
			description: spec.productDescription,
			metadata: { sharable_product: spec.productKey },
		});
		productByKey.set(spec.productKey, created.id);
		return created.id;
	};

	const results: BootstrapPriceResult[] = [];
	for (const spec of STRIPE_PRICE_SPECS) {
		const found = await stripe.prices.list({
			lookup_keys: [spec.lookupKey],
			active: true,
			limit: 1,
		});
		const existing = found.data[0];
		if (
			existing &&
			existing.unit_amount === spec.unitAmountCents &&
			existing.currency === spec.currency &&
			existing.recurring?.interval === spec.interval
		) {
			const productId = typeof existing.product === 'string' ? existing.product : existing.product.id;
			results.push({
				key: spec.key,
				envVar: spec.envVar,
				lookupKey: spec.lookupKey,
				productId,
				priceId: existing.id,
				created: false,
			});
			continue;
		}
		const productId = await ensureProduct(spec);
		const created = await stripe.prices.create({
			product: productId,
			unit_amount: spec.unitAmountCents,
			currency: spec.currency,
			recurring: { interval: spec.interval },
			lookup_key: spec.lookupKey,
			transfer_lookup_key: true,
			metadata: {
				sharable_price_key: spec.key,
				...(spec.plan ? { sharable_plan: spec.plan } : {}),
				...(spec.billingInterval ? { sharable_billing_interval: spec.billingInterval } : {}),
				...(spec.addon ? { sharable_addon: spec.addon } : {}),
			},
		});
		results.push({
			key: spec.key,
			envVar: spec.envVar,
			lookupKey: spec.lookupKey,
			productId,
			priceId: created.id,
			created: true,
		});
	}
	return results;
}
