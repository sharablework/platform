/**
 * Direct unit & structural integrity tests for `@sharablework/database` (ADR 0004 — Phase 5).
 * Runs without Docker in `pnpm test:unit`.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	databaseConfigFromEnv,
	EMPTY_BILLING_ADDONS,
	MIGRATIONS,
	normalizeBillingAddons,
	withCredentials,
} from './index.ts';

describe('database migration registry integrity', () => {
	it('registers every migration file in src/migrations/ in strict sequential order with unique names', () => {
		const dir = join(import.meta.dirname, 'migrations');
		const files = readdirSync(dir)
			.filter((f) => /^\d{4}_.+\.ts$/.test(f))
			.sort();

		expect(files.length).toBeGreaterThan(0);
		expect(MIGRATIONS).toHaveLength(files.length);

		const seen = new Set<string>();
		MIGRATIONS.forEach((m, i) => {
			const expectedPrefix = `${String(i + 1).padStart(4, '0')}_`;
			expect(
				m.name.startsWith(expectedPrefix),
				`migration #${i + 1} name '${m.name}' should start with '${expectedPrefix}'`,
			).toBe(true);
			expect(files[i]).toBe(`${m.name}.ts`);
			expect(seen.has(m.name), `duplicate migration name '${m.name}'`).toBe(false);
			seen.add(m.name);
			expect(typeof m.up).toBe('function');
		});
	});
});

describe('database config & credentials helpers', () => {
	it('builds local defaults, honors DATABASE_URL, and assembles ECS split env vars cleanly', () => {
		const local = databaseConfigFromEnv({});
		expect(local.ownerUrl).toContain('localhost:54329/sharable');
		expect(local.appRole).toBe('sharable_app');
		expect(local.appUrl).toContain('sharable_app:sharable_app@localhost:54329/sharable');

		const ecs = databaseConfigFromEnv({
			SHARABLE_DB_HOST: 'db.internal',
			SHARABLE_DB_PORT: '5432',
			SHARABLE_DB_NAME: 'prod_db',
			SHARABLE_DB_OWNER_USER: 'owner',
			SHARABLE_DB_OWNER_PASSWORD: 'p@ss/word',
			SHARABLE_APP_DB_ROLE: 'app_user',
			SHARABLE_APP_DB_PASSWORD: 's#cret',
			SHARABLE_DB_SSLMODE: 'require',
		});
		expect(ecs.ownerUrl).toBe('postgres://owner:p%40ss%2Fword@db.internal:5432/prod_db?sslmode=require');
		expect(ecs.appUrl).toBe('postgres://app_user:s%23cret@db.internal:5432/prod_db?sslmode=require');
	});

	it('rewrites credentials safely with URL encoding in withCredentials', () => {
		const out = withCredentials('postgres://root:old@host:5432/db?sslmode=verify-full', 'app', 'a+b/c@d');
		expect(out).toBe('postgres://app:a%2Bb%2Fc%40d@host:5432/db?sslmode=verify-full');
	});
});

describe('database billing addon normalization', () => {
	it('returns defaults for malformed inputs, clamps email packs, and makes sms_growth supersede sms_starter', () => {
		expect(normalizeBillingAddons(null)).toEqual(EMPTY_BILLING_ADDONS);
		expect(normalizeBillingAddons([])).toEqual(EMPTY_BILLING_ADDONS);
		expect(
			normalizeBillingAddons({
				payments_flat: true,
				email_25k: 2.9,
				sms_starter: true,
				sms_growth: true,
			}),
		).toEqual({
			payments_flat: true,
			email_25k: 2,
			sms_starter: false,
			sms_growth: true,
		});
		expect(normalizeBillingAddons({ email_25k: -5, sms_starter: true })).toEqual({
			payments_flat: false,
			email_25k: 0,
			sms_starter: true,
			sms_growth: false,
		});
	});
});
