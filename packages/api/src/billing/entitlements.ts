/**
 * Central entitlements evaluation & plan enforcement helpers.
 *
 * Self-host (`FSL-1.1-ALv2`) guarantee: when `billingEnabled` is `false` (no `STRIPE_SECRET_KEY`),
 * every workspace is treated as self-hosted and unmetered — no plan limit or feature check ever blocks.
 */
import {
	type BillingAddons,
	type BillingPlan,
	type BillingStatus,
	type Db,
	EMPTY_BILLING_ADDONS,
	getWorkspaceBilling,
	type WorkspaceBillingRecord,
} from '@sharablework/database';
import { ProblemError, type WorkspaceRole } from '@sharablework/metadata';
import { BUSINESS_ONLY_CONNECTORS, PRO_ONLY_CONNECTORS } from './catalog.ts';

export interface WorkspaceEntitlements {
	mode: 'cloud' | 'self_hosted';
	billingEnabled: boolean;
	effectivePlan: BillingPlan;
	/** `null` means unlimited. */
	maxBuilders: number | null;
	/** `null` means unlimited. */
	maxWorkspaceUsers: number | null;
	/** `null` means unlimited. */
	maxApps: number | null;
	/** `null` means unlimited. */
	maxConnectors: number | null;
	/** Connector tiers allowed on this workspace. */
	connectors: {
		standard: boolean;
		enterprise: boolean;
	};
	customDomains: boolean;
	showSharableBadge: boolean;
	githubSync: boolean;
	webhooks: boolean;
	ssoScim: boolean;
	/** `null` means custom/unlimited retention. */
	auditLogDays: number | null;
	dataRulesAndSandboxes: boolean;
	/** `null` means unlimited. */
	localRuntimeAgents: number | null;
	sharedOrgLibrary: boolean;
	/** `null` means custom/unlimited. */
	includedApiRequestsPerMonth: number | null;
	/** `null` means custom/unlimited. */
	includedEmailsPerMonth: number | null;
	includedSmsPerMonth: number;
	paymentsFlatCap: boolean;
	enterpriseCompliance: boolean;
}

export interface WorkspaceUsage {
	builders: number;
	workspaceUsers: number;
	apps: number;
	connectors: number;
}

const ACTIVE_SUBSCRIPTION_STATUSES = new Set<BillingStatus>(['active', 'trialing', 'past_due']);

/** Resolve the effective plan taking subscription status into account. */
export function resolveEffectivePlan(billing?: Pick<WorkspaceBillingRecord, 'plan' | 'status'>): BillingPlan {
	if (!billing) return 'free';
	if (billing.plan === 'free') return 'free';
	if (billing.plan === 'enterprise') return billing.status === 'canceled' ? 'free' : 'enterprise';
	return ACTIVE_SUBSCRIPTION_STATUSES.has(billing.status) ? billing.plan : 'free';
}

/** Pure entitlement evaluation from billing state & whether Stripe billing is enabled on this host. */
export function evaluateEntitlements(
	billing: Pick<WorkspaceBillingRecord, 'plan' | 'status' | 'extraBuilders' | 'addons'> | undefined,
	billingEnabled: boolean,
): WorkspaceEntitlements {
	if (!billingEnabled) {
		return {
			mode: 'self_hosted',
			billingEnabled: false,
			effectivePlan: 'enterprise',
			maxBuilders: null,
			maxWorkspaceUsers: null,
			maxApps: null,
			maxConnectors: null,
			connectors: { standard: true, enterprise: true },
			customDomains: true,
			showSharableBadge: false,
			githubSync: true,
			webhooks: true,
			ssoScim: true,
			auditLogDays: null,
			dataRulesAndSandboxes: true,
			localRuntimeAgents: null,
			sharedOrgLibrary: true,
			includedApiRequestsPerMonth: null,
			includedEmailsPerMonth: null,
			includedSmsPerMonth: 0,
			paymentsFlatCap: true,
			enterpriseCompliance: true,
		};
	}

	const plan = resolveEffectivePlan(billing);
	const addons: BillingAddons = plan === 'free' ? EMPTY_BILLING_ADDONS : (billing?.addons ?? EMPTY_BILLING_ADDONS);
	const extraBuilders = plan === 'business' ? Math.max(0, billing?.extraBuilders ?? 0) : 0;
	const extraEmails = (addons.email_25k ?? 0) * 25_000;
	const smsPerMonth = addons.sms_growth ? 5_000 : addons.sms_starter ? 1_000 : 0;

	switch (plan) {
		case 'free':
			return {
				mode: 'cloud',
				billingEnabled: true,
				effectivePlan: 'free',
				maxBuilders: 1,
				maxWorkspaceUsers: 5,
				maxApps: 3,
				maxConnectors: 1,
				connectors: { standard: false, enterprise: false },
				customDomains: false,
				showSharableBadge: true,
				githubSync: false,
				webhooks: false,
				ssoScim: false,
				auditLogDays: 7,
				dataRulesAndSandboxes: false,
				localRuntimeAgents: 0,
				sharedOrgLibrary: false,
				includedApiRequestsPerMonth: 50_000,
				includedEmailsPerMonth: 0,
				includedSmsPerMonth: 0,
				paymentsFlatCap: false,
				enterpriseCompliance: false,
			};
		case 'pro':
			return {
				mode: 'cloud',
				billingEnabled: true,
				effectivePlan: 'pro',
				maxBuilders: 3,
				maxWorkspaceUsers: null,
				maxApps: null,
				maxConnectors: null,
				connectors: { standard: true, enterprise: false },
				customDomains: true,
				showSharableBadge: false,
				githubSync: true,
				webhooks: true,
				ssoScim: false,
				auditLogDays: 30,
				dataRulesAndSandboxes: false,
				localRuntimeAgents: 0,
				sharedOrgLibrary: false,
				includedApiRequestsPerMonth: 500_000,
				includedEmailsPerMonth: 1_000 + extraEmails,
				includedSmsPerMonth: smsPerMonth,
				paymentsFlatCap: addons.payments_flat,
				enterpriseCompliance: false,
			};
		case 'business':
			return {
				mode: 'cloud',
				billingEnabled: true,
				effectivePlan: 'business',
				maxBuilders: 15 + extraBuilders,
				maxWorkspaceUsers: null,
				maxApps: null,
				maxConnectors: null,
				connectors: { standard: true, enterprise: true },
				customDomains: true,
				showSharableBadge: false,
				githubSync: true,
				webhooks: true,
				ssoScim: true,
				auditLogDays: 90,
				dataRulesAndSandboxes: true,
				localRuntimeAgents: 1,
				sharedOrgLibrary: true,
				includedApiRequestsPerMonth: 2_500_000,
				includedEmailsPerMonth: 10_000 + extraEmails,
				includedSmsPerMonth: smsPerMonth,
				paymentsFlatCap: addons.payments_flat,
				enterpriseCompliance: false,
			};
		case 'enterprise':
			return {
				mode: 'cloud',
				billingEnabled: true,
				effectivePlan: 'enterprise',
				maxBuilders: null,
				maxWorkspaceUsers: null,
				maxApps: null,
				maxConnectors: null,
				connectors: { standard: true, enterprise: true },
				customDomains: true,
				showSharableBadge: false,
				githubSync: true,
				webhooks: true,
				ssoScim: true,
				auditLogDays: null,
				dataRulesAndSandboxes: true,
				localRuntimeAgents: null,
				sharedOrgLibrary: true,
				includedApiRequestsPerMonth: null,
				includedEmailsPerMonth: null,
				includedSmsPerMonth: smsPerMonth,
				paymentsFlatCap: true,
				enterpriseCompliance: true,
			};
	}
}

/** Load the workspace's current entitlements from Postgres (or unmetered defaults when self-hosted). */
export async function getWorkspaceEntitlements(
	db: Db,
	workspaceId: string,
	billingEnabled: boolean,
): Promise<WorkspaceEntitlements> {
	if (!billingEnabled) return evaluateEntitlements(undefined, false);
	const record = await db
		.forWorkspace({ workspaceId }, 'billing-entitlements')
		.run((tx) => getWorkspaceBilling(tx, workspaceId));
	return evaluateEntitlements(record, true);
}

/** Count current workspace usage against plan quotas (builders, workspace users, apps, connectors). */
export async function getWorkspaceUsage(db: Db, workspaceId: string): Promise<WorkspaceUsage> {
	return db.forWorkspace({ workspaceId }, 'billing-usage').run(async (tx) => {
		const [members, apps, connectors] = await Promise.all([
			tx.selectFrom('members').select(['role']).where('workspace_id', '=', workspaceId).execute(),
			tx
				.selectFrom('definitions')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('kind', '=', 'app')
				.where('archived_at', 'is', null)
				.executeTakeFirst(),
			tx
				.selectFrom('connections')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('status', '!=', 'retired')
				.executeTakeFirst(),
		]);
		const builders = members.filter((m) => m.role === 'owner' || m.role === 'admin' || m.role === 'builder').length;
		return {
			builders,
			workspaceUsers: members.length,
			apps: Number(apps?.n ?? 0),
			connectors: Number(connectors?.n ?? 0),
		};
	});
}

export function isBuilderRole(role: WorkspaceRole | string): boolean {
	return role === 'owner' || role === 'admin' || role === 'builder';
}

export async function assertCanCreateApp(
	db: Db,
	workspaceId: string,
	appName: string,
	billingEnabled: boolean,
): Promise<void> {
	if (!billingEnabled) return;
	const existing = await db
		.forWorkspace({ workspaceId }, 'billing-app-check')
		.run((tx) =>
			tx
				.selectFrom('definitions')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('kind', '=', 'app')
				.where('name', '=', appName)
				.where('archived_at', 'is', null)
				.executeTakeFirst(),
		);
	if (existing) return; // Updating an existing app is always allowed.
	const [ent, usage] = await Promise.all([
		getWorkspaceEntitlements(db, workspaceId, true),
		getWorkspaceUsage(db, workspaceId),
	]);
	if (ent.maxApps !== null && usage.apps >= ent.maxApps) {
		throw new ProblemError(
			'forbidden',
			`Your ${planDisplayName(ent.effectivePlan)} plan includes up to ${ent.maxApps} apps. Upgrade to Pro in Workspace Billing for unlimited apps.`,
		);
	}
}

export async function assertCanAddMember(
	db: Db,
	workspaceId: string,
	role: WorkspaceRole,
	billingEnabled: boolean,
): Promise<void> {
	if (!billingEnabled) return;
	const [ent, usage] = await Promise.all([
		getWorkspaceEntitlements(db, workspaceId, true),
		getWorkspaceUsage(db, workspaceId),
	]);
	if (ent.maxWorkspaceUsers !== null && usage.workspaceUsers >= ent.maxWorkspaceUsers) {
		throw new ProblemError(
			'forbidden',
			`Your ${planDisplayName(ent.effectivePlan)} plan includes up to ${ent.maxWorkspaceUsers} workspace users. Upgrade to Pro in Workspace Billing for unlimited users.`,
		);
	}
	if (isBuilderRole(role) && ent.maxBuilders !== null && usage.builders >= ent.maxBuilders) {
		const hint =
			ent.effectivePlan === 'business'
				? 'Add extra builder seats ($10/mo each) in Workspace Billing.'
				: 'Upgrade your plan in Workspace Billing to add more builders.';
		throw new ProblemError(
			'forbidden',
			`Your ${planDisplayName(ent.effectivePlan)} plan includes ${ent.maxBuilders} builder ${ent.maxBuilders === 1 ? 'seat' : 'seats'}. ${hint}`,
		);
	}
}

export async function assertCanSetMemberRole(
	db: Db,
	workspaceId: string,
	memberId: string,
	nextRole: WorkspaceRole,
	billingEnabled: boolean,
): Promise<void> {
	if (!billingEnabled || !isBuilderRole(nextRole)) return;
	const current = await db
		.forWorkspace({ workspaceId }, 'billing-role-check')
		.run((tx) =>
			tx
				.selectFrom('members')
				.select('role')
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', memberId)
				.executeTakeFirst(),
		);
	if (current && isBuilderRole(current.role)) return; // Already occupying a builder seat.
	const [ent, usage] = await Promise.all([
		getWorkspaceEntitlements(db, workspaceId, true),
		getWorkspaceUsage(db, workspaceId),
	]);
	if (ent.maxBuilders !== null && usage.builders >= ent.maxBuilders) {
		const hint =
			ent.effectivePlan === 'business'
				? 'Add extra builder seats ($10/mo each) in Workspace Billing.'
				: 'Upgrade your plan in Workspace Billing to add more builders.';
		throw new ProblemError(
			'forbidden',
			`Your ${planDisplayName(ent.effectivePlan)} plan includes ${ent.maxBuilders} builder ${ent.maxBuilders === 1 ? 'seat' : 'seats'}. ${hint}`,
		);
	}
}

export async function assertCanConnect(
	db: Db,
	workspaceId: string,
	connector: string,
	billingEnabled: boolean,
): Promise<void> {
	if (!billingEnabled) return;
	const normalized = connector.trim().toLowerCase();
	const [ent, usage] = await Promise.all([
		getWorkspaceEntitlements(db, workspaceId, true),
		getWorkspaceUsage(db, workspaceId),
	]);
	if (BUSINESS_ONLY_CONNECTORS.has(normalized) && !ent.connectors.enterprise) {
		throw new ProblemError(
			'forbidden',
			`The ${connector} connector requires the Business or Enterprise plan. Upgrade in Workspace Billing to connect it.`,
		);
	}
	if (PRO_ONLY_CONNECTORS.has(normalized) && !ent.connectors.standard) {
		throw new ProblemError(
			'forbidden',
			`The ${connector} connector requires the Pro plan or higher. Upgrade in Workspace Billing to connect it.`,
		);
	}
	if (ent.maxConnectors !== null && usage.connectors >= ent.maxConnectors) {
		throw new ProblemError(
			'forbidden',
			`Your ${planDisplayName(ent.effectivePlan)} plan includes ${ent.maxConnectors} live/synced connector. Upgrade to Pro in Workspace Billing for unlimited connectors.`,
		);
	}
}

export type GatedFeature =
	| 'customDomains'
	| 'githubSync'
	| 'webhooks'
	| 'ssoScim'
	| 'dataRulesAndSandboxes'
	| 'sharedOrgLibrary';

const FEATURE_META: Record<GatedFeature, { label: string; requiredPlan: string }> = {
	customDomains: { label: 'Custom domains', requiredPlan: 'Pro' },
	githubSync: { label: 'GitHub YAML sync', requiredPlan: 'Pro' },
	webhooks: { label: 'Webhooks', requiredPlan: 'Pro' },
	ssoScim: { label: 'SAML/OIDC SSO & SCIM 2.0', requiredPlan: 'Business' },
	dataRulesAndSandboxes: { label: 'Workspace Data rules, PII masking & sandboxes', requiredPlan: 'Business' },
	sharedOrgLibrary: { label: 'Shared Org Library', requiredPlan: 'Business' },
};

export async function assertFeatureAllowed(
	db: Db,
	workspaceId: string,
	feature: GatedFeature,
	billingEnabled: boolean,
): Promise<void> {
	if (!billingEnabled) return;
	const ent = await getWorkspaceEntitlements(db, workspaceId, true);
	if (!ent[feature]) {
		const meta = FEATURE_META[feature];
		throw new ProblemError(
			'forbidden',
			`${meta.label} requires the ${meta.requiredPlan} plan or higher. Upgrade in Workspace Billing to enable it.`,
		);
	}
}

export function planDisplayName(plan: BillingPlan): string {
	switch (plan) {
		case 'free':
			return 'Free';
		case 'pro':
			return 'Pro';
		case 'business':
			return 'Business';
		case 'enterprise':
			return 'Enterprise';
	}
}
