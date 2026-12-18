/**
 * Pre-flight Migration Blueprint & Gap Analyzer: inspects a scanned vibe-coded app and/or a live Supabase
 * catalog and explains in plain English what ports declaratively (in place on Supabase), which security
 * issues are automatically eliminated, what manual steps remain, and the exact Supabase Lockdown SQL.
 */

import { humanize, suggestClassification, toApiName } from '@sharablework/metadata';
import type { MigrationHandoff } from './handoff.ts';
import { generateSupabaseLockdownSql } from './lockdown.ts';

export interface BlueprintTable {
	nativeName: string;
	targetName: string;
	label: string;
	storage: 'live';
	columns: { name: string; type: string; sensitiveLabels: string[] }[];
	suggestedViews: ('list' | 'board' | 'detail' | 'form')[];
	boardGroupField?: string;
	rlsPreviouslyDisabled?: boolean;
}

export interface SecurityUpgrade {
	ruleId: string;
	title: string;
	howSharableFixesIt: string;
}

export interface MigrationGap {
	kind: 'auth' | 'edge-function' | 'storage' | 'secrets' | 'lovable-cloud';
	title: string;
	detail: string;
	action: string;
}

export interface MigrationBlueprint {
	appName: string;
	slug: string;
	platform: string;
	supabaseUrl?: string;
	recommendedAudience: 'workspace' | 'members' | 'private';
	tables: BlueprintTable[];
	securityUpgrades: SecurityUpgrade[];
	gaps: MigrationGap[];
	secretsChecklist: string[];
	lockdownSql: string;
	scanSummary?: {
		grade: string;
		score: number;
		critical: number;
		high: number;
		medium: number;
	};
}

const RULE_UPGRADES: Record<string, { title: string; fix: string }> = {
	SUPABASE_UNAUTH_TABLE_READ: {
		title: 'Unauthenticated public table reads (CVE-2025-48757)',
		fix: 'Sharable queries Supabase server-side through One Data Plane and enforces App Roles & Record Type scopes—letting you revoke direct `anon` PostgREST access with the generated Lockdown SQL.',
	},
	LIVE_DB_RLS_DISABLED: {
		title: 'Live database tables missing Row Level Security',
		fix: 'Generated Supabase Lockdown SQL enables RLS and revokes `anon` grants across every connected table with zero data movement.',
	},
	SQL_RLS_DISABLED: {
		title: 'SQL migrations missing Row Level Security',
		fix: 'Replaced with governed Sharable Record Type permissions and server-side Data Plane access.',
	},
	SQL_RLS_PERMISSIVE_TRUE: {
		title: 'Permissive `USING (true)` RLS policies',
		fix: 'Replaced with readable Sharable Record Type scopes and role rules enforced consistently across UI, API, and MCP.',
	},
	SECRET_SERVICE_ROLE_EXPOSED: {
		title: 'Supabase `service_role` key leaked in client code',
		fix: 'Sharable stores your rotated `service_role` key encrypted in KMS (`SecretsPort`) and never ships credentials to browsers.',
	},
	CLIENT_SIDE_ADMIN_CHECK: {
		title: 'Admin permissions checked in browser storage',
		fix: 'Sharable evaluates workspace and app roles strictly on the server for every screen, API call, and MCP tool.',
	},
	EDGE_FN_VERIFY_JWT_DISABLED: {
		title: 'Unauthenticated Edge Functions (`verify_jwt = false`)',
		fix: 'Sharable Functions declare explicit auth and capability grants and never expose unauthenticated admin routes.',
	},
	EDGE_FN_OPEN_AI_PROXY: {
		title: 'Unauthenticated AI proxy endpoint',
		fix: 'Sharable ships an authenticated App MCP server with write confirmation proposals and untrusted-content guards.',
	},
};

const STATUS_FIELD = /^(status|stage|state|phase|plan|priority)$/i;

function slugify(input: string): string {
	const s = input
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
	return s && /^[a-z0-9]/.test(s) ? s : 'migrated-app';
}

export interface AnalyzeBlueprintInput {
	appName?: string;
	slug?: string;
	supabaseUrl?: string;
	handoff?: MigrationHandoff;
	/** Live tables discovered from `connectors/supabase` catalog (preferred over handoff estimates when connected). */
	catalogTables?: {
		name: string;
		label: string;
		fields: { name: string; nativeName: string; type: string; labels?: string[]; hasOptions?: boolean }[];
	}[];
	revokeAuthenticatedOnLockdown?: boolean;
}

export function buildMigrationBlueprint(input: AnalyzeBlueprintInput): MigrationBlueprint {
	const handoff = input.handoff;
	const appName = input.appName?.trim() || handoff?.appName?.trim() || 'Migrated App';
	const slug = input.slug?.trim() || slugify(appName);
	const supabaseUrl = input.supabaseUrl ?? handoff?.supabaseUrl;
	const platform = handoff?.platform ?? 'supabase';

	const handoffRlsByTable = new Map((handoff?.tables ?? []).map((t) => [t.name.toLowerCase(), t.rlsEnabled]));

	// Prefer live catalog tables when connected; otherwise synthesize from scanner handoff metadata.
	const tables: BlueprintTable[] = [];
	if (input.catalogTables?.length) {
		for (const ct of input.catalogTables) {
			const cols = ct.fields.map((f) => ({
				name: f.nativeName,
				type: f.type,
				sensitiveLabels: f.labels ?? [],
			}));
			const boardField = ct.fields.find((f) => f.hasOptions && STATUS_FIELD.test(f.nativeName));
			tables.push({
				nativeName: ct.name,
				targetName: toApiName(ct.name),
				label: ct.label || humanize(ct.name),
				storage: 'live',
				columns: cols,
				suggestedViews: boardField ? ['list', 'board', 'detail', 'form'] : ['list', 'detail', 'form'],
				...(boardField ? { boardGroupField: boardField.name } : {}),
				rlsPreviouslyDisabled: handoffRlsByTable.get(ct.name.toLowerCase()) === false || undefined,
			});
		}
	} else if (handoff?.tables.length) {
		for (const ht of handoff.tables) {
			const cols = ht.columns.map((c) => {
				const cls = suggestClassification(toApiName(c), 'text');
				return { name: c, type: 'text', sensitiveLabels: cls.labels ?? [] };
			});
			tables.push({
				nativeName: ht.name,
				targetName: toApiName(ht.name),
				label: humanize(ht.name),
				storage: 'live',
				columns: cols,
				suggestedViews: ['list', 'detail', 'form'],
				rlsPreviouslyDisabled: ht.rlsEnabled === false || undefined,
			});
		}
	}

	const hasSensitive = tables.some((t) => t.columns.some((c) => c.sensitiveLabels.length > 0));
	const recommendedAudience: MigrationBlueprint['recommendedAudience'] = hasSensitive ? 'workspace' : 'workspace';

	// Map scanner findings into concrete Sharable security upgrades
	const securityUpgrades: SecurityUpgrade[] = [];
	const seenRules = new Set<string>();
	for (const ruleId of handoff?.findingSummary.topRuleIds ?? []) {
		if (seenRules.has(ruleId)) continue;
		seenRules.add(ruleId);
		const meta = RULE_UPGRADES[ruleId];
		if (meta) {
			securityUpgrades.push({ ruleId, title: meta.title, howSharableFixesIt: meta.fix });
		}
	}
	if (securityUpgrades.length === 0) {
		securityUpgrades.push({
			ruleId: 'ONE_DATA_PLANE',
			title: 'Governed in-place access on Supabase',
			howSharableFixesIt:
				'All UI screens, REST API endpoints, and App MCP tools route through Sharable’s One Data Plane with automatic PII classification, field masking, and audit trails.',
		});
	}

	// Honest, plain-English migration gaps
	const gaps: MigrationGap[] = [
		{
			kind: 'auth',
			title: 'End-user sign-in moves to Sharable authentication',
			detail:
				'Supabase Auth password hashes cannot be exported. Existing users sign in to your Sharable app with magic link, 6-digit email code, password, or your workspace SSO.',
			action: 'Invite your team or enable workspace access after previewing the migrated app.',
		},
	];

	const secretsChecklist: string[] = [];
	if (handoff?.edgeFunctions.length) {
		gaps.push({
			kind: 'edge-function',
			title: `${handoff.edgeFunctions.length} Edge Function${handoff.edgeFunctions.length === 1 ? '' : 's'} detected (${handoff.edgeFunctions.slice(0, 4).join(', ')})`,
			detail:
				'Simple CRUD endpoints are replaced automatically by Sharable’s Data API and App MCP. Custom webhook or third-party API functions can be recreated as governed Sharable Functions in Build with AI.',
			action:
				'Ask the Studio assistant to port any non-CRUD Edge Functions and add their secrets in Workspace Settings.',
		});
		for (const fn of handoff.edgeFunctions) {
			if (/stripe|billing|pay/i.test(fn)) secretsChecklist.push('STRIPE_SECRET_KEY');
			if (/email|mail|resend/i.test(fn)) secretsChecklist.push('RESEND_API_KEY');
			if (/slack/i.test(fn)) secretsChecklist.push('SLACK_WEBHOOK_URL');
			if (/ai|chat|openai/i.test(fn)) secretsChecklist.push('OPENAI_API_KEY');
		}
	}

	if (!supabaseUrl && handoff?.platform.startsWith('lovable')) {
		gaps.push({
			kind: 'lovable-cloud',
			title: 'Lovable Cloud built-in database transfer',
			detail:
				'If this project uses Lovable Cloud’s managed database rather than your own Supabase project, export your database from Lovable Cloud → Database → Settings and import it into your Supabase project first.',
			action: 'Connect your Supabase project URL and service_role key to keep all data in place.',
		});
	}

	const lockdownSql = generateSupabaseLockdownSql({
		tables: tables.map((t) => t.nativeName),
		revokeAuthenticated: input.revokeAuthenticatedOnLockdown ?? true,
	});

	return {
		appName,
		slug,
		platform,
		supabaseUrl,
		recommendedAudience,
		tables,
		securityUpgrades,
		gaps,
		secretsChecklist: [...new Set(secretsChecklist)],
		lockdownSql,
		...(handoff
			? {
					scanSummary: {
						grade: handoff.grade,
						score: handoff.score,
						critical: handoff.findingSummary.critical,
						high: handoff.findingSummary.high,
						medium: handoff.findingSummary.medium,
					},
				}
			: {}),
	};
}
