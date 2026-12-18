import type { CallContext } from '@sharablework/connector-sdk';
import { runContractSuite } from '@sharablework/connector-sdk/contract';
import { describe, expect, it } from 'vitest';
import { fakeSupabase } from './fake.ts';
import { generateSupabaseLockdownSql, normalizeSupabaseSite, supabaseConnector } from './index.ts';

const sb = supabaseConnector();
const fake = fakeSupabase();
const ctx = (): CallContext => ({ credential: { apiKey: fake.token, site: fake.host }, fetch: fake.fetch });

runContractSuite({
	connector: sb,
	context: ctx,
	object: 'customers',
	filterField: { name: 'plan', value: 'enterprise' },
});

describe('Supabase connector', () => {
	it('normalizes Supabase URLs and blocks arbitrary non-Supabase hosts', () => {
		expect(normalizeSupabaseSite('my-project')).toBe('my-project.supabase.co');
		expect(normalizeSupabaseSite('https://My-Proj.supabase.co/rest/v1')).toBe('my-proj.supabase.co');
		expect(() => normalizeSupabaseSite('https://evil.example.com')).toThrow(/Supabase project URL/);
		expect(() => normalizeSupabaseSite('evil.com/x?.supabase.co')).toThrow(/Supabase project URL/);
	});

	it('maps columns with sensitivity hints and supports live CRUD + aggregate push-down in place', async () => {
		const c = ctx();
		const [obj] = (await sb.catalog(c, { object: 'customers' })).objects;
		const byNative = Object.fromEntries((obj?.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(byNative.email?.type).toBe('email');
		expect(byNative.email?.classification?.labels).toContain('pii');
		expect(byNative.plan?.type).toBe('select');

		// Aggregate summary
		const agg = await sb.records.aggregate?.(c, {
			object: 'customers',
			groupBy: [{ field: 'plan' }],
			measures: [
				{ name: 'accounts', fn: 'count' },
				{ name: 'arr', fn: 'sum', field: 'annual_revenue' },
			],
			sort: [{ field: 'arr', direction: 'desc' }],
		});
		expect(agg?.[0]).toEqual({ plan: 'enterprise', accounts: 2, arr: 215000 });

		// Create -> Update -> Delete in place
		const created = await sb.records.create?.(c, {
			object: 'customers',
			records: [
				{ clientId: 'c1', values: { company: 'New Co', email: 'new@co.example', plan: 'pro', annual_revenue: 12000 } },
			],
		});
		expect(created?.[0]?.ok).toBe(true);
		const newId = created?.[0]?.id as string;

		const updated = await sb.records.update?.(c, {
			object: 'customers',
			records: [{ id: newId, values: { annual_revenue: 24000 } }],
		});
		expect(updated?.[0]?.ok).toBe(true);

		const got = await sb.records.get?.(c, { object: 'customers', ids: [newId], fields: ['company', 'annual_revenue'] });
		expect(got?.[0]?.values.annual_revenue).toBe(24000);

		const deleted = await sb.records.delete?.(c, { object: 'customers', ids: [newId] });
		expect(deleted?.[0]?.ok).toBe(true);
	});

	it('generates idempotent Supabase Lockdown SQL to close direct anon exposure', () => {
		const sql = generateSupabaseLockdownSql({
			tables: ['customers', 'invoices'],
			revokeAuthenticated: true,
			dropPolicies: [{ table: 'invoices', name: 'open_invoices' }],
		});
		expect(sql).toContain('DROP POLICY IF EXISTS "open_invoices" ON public."invoices";');
		expect(sql).toContain('ALTER TABLE public."customers" ENABLE ROW LEVEL SECURITY;');
		expect(sql).toContain('REVOKE ALL ON TABLE public."customers" FROM anon;');
		expect(sql).toContain('REVOKE ALL ON TABLE public."customers" FROM authenticated;');
	});

	it('quotes PostgREST filter values inside logical trees to prevent clause injection', async () => {
		const fake = fakeSupabase();
		let capturedUrl = '';
		const sb = supabaseConnector();
		const c = {
			credential: { site: fake.host, apiKey: fake.token },
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				capturedUrl = String(input);
				return fake.fetch(input, init);
			}) as typeof fetch,
		};
		await sb.records.query?.(c, {
			object: 'customers',
			fields: ['id', 'company', 'plan'],
			pageSize: 10,
			filter: {
				and: [
					{ field: 'plan', op: 'eq', value: 'enterprise' },
					{ field: 'company', op: 'eq', value: 'x),or(plan.eq.free' },
				],
			},
		});
		const params = new URL(capturedUrl).searchParams;
		expect(params.get('and')).toBe('(plan.eq."enterprise",company.eq."x),or(plan.eq.free")');
	});
});
