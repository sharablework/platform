/**
 * Vitest globalSetup (ADR 0004 — Phase 5):
 * Starts ONE shared `postgres:17-alpine` container for the entire Vitest run, migrates a template database
 * (`sharable_template`) once, and publishes `SHARABLE_TEST_PG_ADMIN_URL` so every `startTestEnv()` clones a
 * clean isolated database in ~25 ms instead of booting 80 separate Docker containers.
 *
 * Skips booting Docker when the CLI invocation targets only non-integration paths (e.g. `publish-packages.yml`).
 */
import { migrateAuth } from '@sharablework/api';
import { createKysely, createPool, type DatabaseConfig, migrate, withCredentials } from '@sharablework/database';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

const TEMPLATE_DB = 'sharable_template';

function needsPostgresPool(): boolean {
	if (process.env.SHARABLE_NO_PG_POOL === '1') return false;
	const rawArgs = process.argv.slice(2);
	const pathArgs: string[] = [];
	for (let i = 0; i < rawArgs.length; i++) {
		const a = rawArgs[i];
		if (a === 'run' || a === 'watch' || a === 'vitest') continue;
		if (a.startsWith('-')) {
			// Skip flag value for flags that take an argument.
			if (['-c', '--config', '--exclude', '-t', '--testNamePattern', '--reporter', '--project'].includes(a)) i++;
			continue;
		}
		pathArgs.push(a);
	}
	// Full `pnpm test` has no path args → needs the pool.
	if (pathArgs.length === 0) return true;
	// Targeted runs only need the pool if they include `packages/test` (and not solely static files).
	return pathArgs.some(
		(p) =>
			p.includes('packages/test') &&
			!p.endsWith('architecture.test.ts') &&
			!p.endsWith('security-hardening.test.ts') &&
			!p.endsWith('conformance-matrix.test.ts'),
	);
}

function replaceDbName(uri: string, dbName: string): string {
	const u = new URL(uri);
	u.pathname = `/${dbName}`;
	return u.toString();
}

export default async function setup(): Promise<() => Promise<void>> {
	if (!needsPostgresPool()) return async () => {};

	const container: StartedPostgreSqlContainer = await new PostgreSqlContainer('postgres:17-alpine')
		.withDatabase('postgres')
		.withUsername('sharable')
		.withPassword('sharable')
		.withCommand([
			'postgres',
			'-c',
			'max_connections=300',
			'-c',
			'fsync=off',
			'-c',
			'synchronous_commit=off',
			'-c',
			'full_page_writes=off',
		])
		.start();

	const adminUrl = container.getConnectionUri();
	const adminPool = createPool(adminUrl, 2);
	try {
		await adminPool.query(`CREATE DATABASE "${TEMPLATE_DB}" OWNER sharable`);
		const templateUrl = replaceDbName(adminUrl, TEMPLATE_DB);
		const templateConfig: DatabaseConfig = {
			ownerUrl: templateUrl,
			appRole: 'sharable_app',
			appPassword: 'sharable_app',
			appUrl: withCredentials(templateUrl, 'sharable_app', 'sharable_app'),
		};
		const tplPool = createPool(templateUrl, 2);
		const tplDb = createKysely(tplPool);
		await migrate(tplDb, templateConfig);
		await migrateAuth(tplPool, templateConfig.appRole);
		await tplDb.destroy();

		// Ensure no open sessions remain on the template DB before workers clone it.
		await adminPool.query(
			`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
			[TEMPLATE_DB],
		);
	} finally {
		await adminPool.end();
	}

	process.env.SHARABLE_TEST_PG_ADMIN_URL = adminUrl;
	process.env.SHARABLE_TEST_PG_TEMPLATE = TEMPLATE_DB;

	return async () => {
		delete process.env.SHARABLE_TEST_PG_ADMIN_URL;
		delete process.env.SHARABLE_TEST_PG_TEMPLATE;
		await container.stop();
	};
}
