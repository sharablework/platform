/**
 * Integration smoke test for `@sharablework/database` migrations against real Postgres 17 (ADR 0004 — Phase 5).
 * Verifies every registered migration applied, re-running `migrate()` is idempotent, and RLS is forced.
 */
import { createKysely, createPool, MIGRATIONS, migrate } from '@sharablework/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestEnv, type TestEnv } from '../src/index.ts';

describe('database migrations smoke & idempotency', () => {
	let env: TestEnv;

	beforeAll(async () => {
		env = await startTestEnv();
	});

	afterAll(async () => {
		await env?.stop();
	});

	it('records all migrations, is idempotent on re-run, and forces RLS on sharable_migrations', async () => {
		const pool = createPool(env.config.ownerUrl, 2);
		const db = createKysely(pool);
		try {
			const recorded = await pool.query<{ id: number; name: string }>(
				'select id, name from sharable_migrations order by id asc',
			);
			expect(recorded.rows).toHaveLength(MIGRATIONS.length);
			expect(recorded.rows.map((r) => r.name)).toEqual(MIGRATIONS.map((m) => m.name));

			// Re-running migrate() on an already-migrated database must apply 0 new migrations.
			const secondRun = await migrate(db, env.config);
			expect(secondRun).toEqual([]);

			// RLS must be both enabled and forced on sharable_migrations.
			const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
				"select relrowsecurity, relforcerowsecurity from pg_class where relname = 'sharable_migrations'",
			);
			expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
		} finally {
			await db.destroy();
		}
	});
});
