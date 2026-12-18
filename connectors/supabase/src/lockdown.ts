/**
 * Generates an idempotent SQL lockdown migration for a customer's Supabase Postgres database.
 *
 * Once Sharable governs reads and writes server-side through `@sharablework/connector-supabase` (using the encrypted
 * `service_role` credential inside KMS), direct browser access through Supabase's public `anon` key is no longer
 * needed. Running this SQL closes CVE-2025-48757 style exposures immediately with zero data movement and zero
 * downtime for Sharable apps.
 */

export interface LockdownOptions {
	/** Tables in `public` to lock down. */
	tables: string[];
	/** Also revoke direct PostgREST access from `authenticated` (recommended when Sharable replaces the old frontend). */
	revokeAuthenticated?: boolean;
	/** Optional list of known permissive policies to drop explicitly before locking down. */
	dropPolicies?: { table: string; name: string }[];
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export function generateSupabaseLockdownSql(opts: LockdownOptions): string {
	const tables = [...new Set(opts.tables.map((t) => t.trim()).filter(Boolean))].sort();
	const lines: string[] = [
		'-- ============================================================================',
		'-- Sharable Supabase Lockdown Migration',
		'-- Keeps all your data in place in Supabase while closing direct public access.',
		'-- Sharable server-side access (service_role in KMS) continues working with',
		'-- zero downtime through Sharable’s governed Data Plane.',
		'-- ============================================================================',
		'BEGIN;',
		'',
	];

	if (opts.dropPolicies?.length) {
		lines.push('-- 1. Drop overly permissive policies detected by the scanner');
		for (const p of opts.dropPolicies) {
			lines.push(`DROP POLICY IF EXISTS ${quoteIdent(p.name)} ON public.${quoteIdent(p.table)};`);
		}
		lines.push('');
	}

	lines.push('-- 2. Enforce Row Level Security and revoke direct anonymous PostgREST grants');
	for (const table of tables) {
		const q = `public.${quoteIdent(table)}`;
		lines.push(`ALTER TABLE ${q} ENABLE ROW LEVEL SECURITY;`);
		lines.push(`REVOKE ALL ON TABLE ${q} FROM anon;`);
		if (opts.revokeAuthenticated) {
			lines.push(`REVOKE ALL ON TABLE ${q} FROM authenticated;`);
		}
		lines.push('');
	}

	lines.push('COMMIT;');
	return lines.join('\n');
}
