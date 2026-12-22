/**
 * `pnpm stripe:bootstrap`: idempotently create or look up Sharable's Stripe Products and Prices
 * (Test or Live mode, matching `STRIPE_SECRET_KEY`) using deterministic `lookup_key`s and print
 * the resolved `STRIPE_PRICE_*` environment variables.
 */
import { bootstrapStripeCatalog, createStripeClient } from './billing/index.ts';

const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
if (!secretKey) {
	console.error('Error: STRIPE_SECRET_KEY must be set (Test sk_test_... or Live sk_live_...).');
	process.exit(1);
}

const mode = secretKey.startsWith('sk_live_') ? 'LIVE' : secretKey.startsWith('sk_test_') ? 'TEST' : 'CUSTOM';
const jsonMode = process.argv.includes('--json');

const stripe = createStripeClient(secretKey);
const results = await bootstrapStripeCatalog(stripe);

if (jsonMode) {
	const envMap = Object.fromEntries(results.map((r) => [r.envVar, r.priceId]));
	console.log(JSON.stringify({ mode, prices: envMap, items: results }, null, 2));
} else {
	console.log(`# Sharable Stripe catalog (${mode} mode)`);
	for (const r of results) {
		console.log(`# ${r.lookupKey} (${r.created ? 'created' : 'existing'}, product ${r.productId})`);
		console.log(`${r.envVar}=${r.priceId}`);
	}
}
