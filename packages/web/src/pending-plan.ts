/**
 * Persists a plan selection arriving from `https://sharable.work/pricing`
 * (`?plan=<pro|business>&billing=<annual|monthly>` or `?intent=enterprise`) across sign-up / sign-in
 * so the owner lands directly on `/w/:ws/workspace/billing` ready to start their 14-day free trial.
 * Mirrors `pending-prompt.ts` and `pending-handoff.ts`.
 */
const KEY = 'sharable.pendingPlan';
const DAY = 24 * 60 * 60 * 1000;

export type PendingPlanTier = 'pro' | 'business';
export type PendingBillingInterval = 'annual' | 'monthly';

export interface PendingPlanIntent {
	plan?: PendingPlanTier;
	billing?: PendingBillingInterval;
	intent?: 'enterprise';
}

/** Read `?plan=`, `?billing=`, and `?intent=enterprise` from a URL query string. */
export function readQueryPlan(search: string): PendingPlanIntent | undefined {
	const params = new URLSearchParams(search);
	const rawIntent = params.get('intent')?.trim().toLowerCase();
	if (rawIntent === 'enterprise') {
		return { intent: 'enterprise' };
	}
	const rawPlan = params.get('plan')?.trim().toLowerCase();
	if (rawPlan !== 'pro' && rawPlan !== 'business') return undefined;
	const rawBilling = params.get('billing')?.trim().toLowerCase();
	const billing: PendingBillingInterval = rawBilling === 'monthly' ? 'monthly' : 'annual';
	return { plan: rawPlan, billing };
}

/** Return the URL with `plan`, `billing`, and `intent` removed (preserving UTM and other params), or `undefined`. */
export function stripQueryPlan(loc: { pathname: string; search: string; hash: string }): string | undefined {
	const params = new URLSearchParams(loc.search);
	if (!params.has('plan') && !params.has('billing') && !params.has('intent')) return undefined;
	params.delete('plan');
	params.delete('billing');
	params.delete('intent');
	const qs = params.toString();
	return `${loc.pathname}${qs ? `?${qs}` : ''}${loc.hash}`;
}

export function savePendingPlan(intent: PendingPlanIntent): void {
	if (!intent.plan && intent.intent !== 'enterprise') return;
	try {
		localStorage.setItem(KEY, JSON.stringify({ ...intent, at: Date.now() }));
	} catch {
		// Private browsing or storage disabled.
	}
}

export function readPendingPlan(): PendingPlanIntent | undefined {
	try {
		const raw = localStorage.getItem(KEY);
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as PendingPlanIntent & { at?: number };
		if (!parsed.at || Date.now() - parsed.at > DAY) {
			localStorage.removeItem(KEY);
			return undefined;
		}
		if (parsed.intent === 'enterprise') return { intent: 'enterprise' };
		if (parsed.plan === 'pro' || parsed.plan === 'business') {
			return {
				plan: parsed.plan,
				billing: parsed.billing === 'monthly' ? 'monthly' : 'annual',
			};
		}
		localStorage.removeItem(KEY);
		return undefined;
	} catch {
		return undefined;
	}
}

export function clearPendingPlan(): void {
	try {
		localStorage.removeItem(KEY);
	} catch {
		// Nothing kept.
	}
}

/** Build the workspace billing destination URL preserving the captured plan/billing/intent query params. */
export function buildBillingTargetUrl(workspaceSlug: string, intent: PendingPlanIntent): string {
	const params = new URLSearchParams();
	if (intent.intent === 'enterprise') {
		params.set('intent', 'enterprise');
	} else if (intent.plan) {
		params.set('plan', intent.plan);
		if (intent.billing) params.set('billing', intent.billing);
	}
	const qs = params.toString();
	return `/w/${workspaceSlug}/workspace/billing${qs ? `?${qs}` : ''}`;
}

export function describePendingPlan(intent: PendingPlanIntent): { title: string; subtitle: string } {
	if (intent.intent === 'enterprise') {
		return {
			title: 'Sharable Enterprise',
			subtitle: 'Sign in to open your workspace billing page and connect with our team.',
		};
	}
	const tier = intent.plan === 'business' ? 'Business' : 'Pro';
	const cycle = intent.billing === 'monthly' ? 'monthly billing' : 'annual billing';
	return {
		title: `14-day free trial of Sharable ${tier}`,
		subtitle: `Selected with ${cycle}. You will land on workspace billing right after signing in.`,
	};
}
