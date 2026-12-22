import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.ts';
import { Db } from './scoped.ts';

export * from './attribution.ts';
export * from './billing.ts';
export * from './migrate.ts';
export type * from './schema.ts';
export * from './scoped.ts';

// Return int8 and numeric as numbers; Sharable stores money and counts well within double precision.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export interface DatabaseConfig {
	/** Owner connection, for migrations. */
	ownerUrl: string;
	/** Application connection, as the non-superuser app role (RLS applies). */
	appUrl: string;
	appRole: string;
	appPassword: string;
}

const DEFAULT_OWNER = 'postgres://sharable:sharable@localhost:54329/sharable';

/**
 * Read the database configuration from the environment, with local defaults.
 *
 * Locally, `DATABASE_URL` is the owner connection. In the cloud the parts arrive separately, because ECS injects
 * passwords from Secrets Manager one value at a time: `SHARABLE_DB_HOST`, `SHARABLE_DB_PORT`, `SHARABLE_DB_NAME`,
 * `SHARABLE_DB_OWNER_USER` and `SHARABLE_DB_OWNER_PASSWORD` (migrations only), and `SHARABLE_DB_SSLMODE`.
 */
export function databaseConfigFromEnv(env: Record<string, string | undefined> = process.env): DatabaseConfig {
	const appRole = env.SHARABLE_APP_DB_ROLE ?? 'sharable_app';
	const appPassword = env.SHARABLE_APP_DB_PASSWORD ?? 'sharable_app';
	const ownerUrl = env.DATABASE_URL ?? (env.SHARABLE_DB_HOST ? urlFromParts(env, appRole, appPassword) : DEFAULT_OWNER);
	return {
		ownerUrl,
		appRole,
		appPassword,
		appUrl: env.DATABASE_APP_URL ?? withCredentials(ownerUrl, appRole, appPassword),
	};
}

/** The owner URL from its parts; without owner credentials (the API service) it carries the app role's. */
function urlFromParts(env: Record<string, string | undefined>, appRole: string, appPassword: string): string {
	const u = new URL('postgres://localhost');
	u.hostname = env.SHARABLE_DB_HOST ?? 'localhost';
	u.port = env.SHARABLE_DB_PORT ?? '5432';
	u.pathname = `/${env.SHARABLE_DB_NAME ?? 'sharable'}`;
	u.username = encodeURIComponent(env.SHARABLE_DB_OWNER_USER ?? appRole);
	u.password = encodeURIComponent(env.SHARABLE_DB_OWNER_PASSWORD ?? appPassword);
	if (env.SHARABLE_DB_SSLMODE) u.searchParams.set('sslmode', env.SHARABLE_DB_SSLMODE);
	return u.toString();
}

export function withCredentials(url: string, user: string, password: string): string {
	const u = new URL(url);
	u.username = encodeURIComponent(user);
	u.password = encodeURIComponent(password);
	return u.toString();
}

export function createPool(url: string, max = 10): pg.Pool {
	return new pg.Pool({ connectionString: url, max });
}

export function createKysely(pool: pg.Pool): Kysely<Database> {
	return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export function createDb(pool: pg.Pool): Db {
	return new Db(createKysely(pool));
}
