/**
 * API test harness: an isolated Postgres 17 database, migrated, with the real server in-process.
 *
 * When run under Vitest's `pg-pool-setup.ts` (`SHARABLE_TEST_PG_ADMIN_URL` set), clones the pre-migrated
 * `sharable_template` database in ~25 ms instead of booting a fresh Docker container per test file (ADR 0004).
 * When run standalone (e.g. `e2e-server.ts`), falls back cleanly to starting its own `postgres:17-alpine` container.
 */
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import {
	type AppSlackMount,
	authUrls,
	type BillingConfig,
	createServer,
	type FeedbackOpsConfig,
	migrateAuth,
	type RateLimits,
	type Server,
} from '@sharablework/api';
import type { GitHubAppConfig } from '@sharablework/core';
import { createKysely, createPool, type DatabaseConfig, migrate, withCredentials } from '@sharablework/database';
import type { Host } from '@sharablework/platform';
import { createTestHost, type InProcessJobs } from '@sharablework/platform-local';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

const TEMPLATE_LOCK_ID = 727275;

function replaceDbName(uri: string, dbName: string): string {
	const u = new URL(uri);
	u.pathname = `/${dbName}`;
	return u.toString();
}

export interface TestEnv {
	server: Server;
	config: DatabaseConfig;
	container?: StartedPostgreSqlContainer;
	/** Run queued jobs now (automatic updates wait a minute in production) and wait for them. */
	runJobs(): Promise<void>;
	stop(): Promise<void>;
}

export async function startTestEnv(
	opts: {
		host?: Partial<Host>;
		listen?: boolean;
		github?: GitHubAppConfig;
		/** Off unless a test asks: tests call far faster than people do. */
		rateLimits?: RateLimits;
		/** More origins sign-in may talk to, e.g. a fake identity provider on a local port. */
		trustedOrigins?: string[];
		/** Optional pluggable Slack extension mounted at `/api/slack`. */
		slack?: AppSlackMount;
		/** Optional Stripe platform billing config (disabled by default so existing tests stay unmetered). */
		billing?: BillingConfig;
		/** Optional operator auth config for `/api/ops/v1/feedback`. */
		ops?: FeedbackOpsConfig;
		/** Optional recipient email(s) notified on every new user signup (`SHARABLE_SIGNUP_NOTIFY_EMAILS`). */
		signupNotifyEmails?: string[] | false;
	} = {},
): Promise<TestEnv> {
	const pooledAdminUrl = process.env.SHARABLE_TEST_PG_ADMIN_URL;
	const templateDb = process.env.SHARABLE_TEST_PG_TEMPLATE ?? 'sharable_template';

	let container: StartedPostgreSqlContainer | undefined;
	let clonedDbName: string | undefined;
	let ownerUrl: string;

	if (pooledAdminUrl) {
		clonedDbName = `test_${randomBytes(6).toString('hex')}`;
		const adminPool = createPool(pooledAdminUrl, 1);
		const client = await adminPool.connect();
		try {
			// Serialize template cloning across parallel Vitest workers (~20 ms each).
			await client.query(`SELECT pg_advisory_lock(${TEMPLATE_LOCK_ID})`);
			try {
				await client.query(`CREATE DATABASE "${clonedDbName}" TEMPLATE "${templateDb}" OWNER sharable`);
			} finally {
				await client.query(`SELECT pg_advisory_unlock(${TEMPLATE_LOCK_ID})`);
			}
		} finally {
			client.release();
			await adminPool.end();
		}
		ownerUrl = replaceDbName(pooledAdminUrl, clonedDbName);
	} else {
		container = await new PostgreSqlContainer('postgres:17-alpine')
			.withDatabase('sharable')
			.withUsername('sharable')
			.withPassword('sharable')
			.start();
		ownerUrl = container.getConnectionUri();
	}

	const config: DatabaseConfig = {
		ownerUrl,
		appRole: 'sharable_app',
		appPassword: 'sharable_app',
		appUrl: withCredentials(ownerUrl, 'sharable_app', 'sharable_app'),
	};

	if (!pooledAdminUrl) {
		const pool = createPool(ownerUrl, 2);
		const db = createKysely(pool);
		await migrate(db, config);
		await migrateAuth(pool, config.appRole);
		await db.destroy();
	}

	// Functions run in child processes and reach the data API over HTTP, so tests that run them listen on a port.
	let url = 'http://127.0.0.1:0';
	const server = createServer({
		config,
		host: createTestHost(opts.host),
		auth: {
			secret: 'test-secret-test-secret-test-secret',
			...(opts.trustedOrigins ? { trustedOrigins: [authUrls().web, authUrls().api, ...opts.trustedOrigins] } : {}),
		},
		functionsApiUrl: () => url,
		...(opts.github ? { github: opts.github } : {}),
		...(opts.slack ? { slack: opts.slack } : {}),
		...(opts.billing ? { billing: opts.billing } : {}),
		...(opts.ops ? { ops: opts.ops } : {}),
		...(opts.signupNotifyEmails !== undefined ? { signupNotifyEmails: opts.signupNotifyEmails } : {}),
		rateLimits: opts.rateLimits ?? false,
	});
	let http: ReturnType<typeof serve> | undefined;
	if (opts.listen) {
		await new Promise<void>((resolve) => {
			http = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
				url = `http://127.0.0.1:${info.port}`;
				resolve();
			});
		});
	}
	return {
		server,
		config,
		container,
		async runJobs() {
			await (server.core.host.jobs as InProcessJobs).drain();
		},
		async stop() {
			http?.close();
			await server.close();
			if (container) {
				await container.stop();
			} else if (pooledAdminUrl && clonedDbName) {
				const adminPool = createPool(pooledAdminUrl, 1);
				try {
					await adminPool.query(`DROP DATABASE IF EXISTS "${clonedDbName}" WITH (FORCE)`);
				} finally {
					await adminPool.end();
				}
			}
		},
	};
}

export interface Client {
	token: string;
	userId: string;
	request(
		method: string,
		path: string,
		body?: unknown,
		headers?: Record<string, string>,
		// biome-ignore lint/suspicious/noExplicitAny: test assertions read response bodies freely
	): Promise<{ status: number; body: any; headers: Headers }>;
}

/** Sign up a new user (which creates their workspace) and return a client that sends their bearer token. */
export async function signUp(env: TestEnv, email: string, name = email.split('@')[0]): Promise<Client> {
	const app = env.server.app;
	const res = await app.request('/api/auth/sign-up/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email, password: 'password-1234', name }),
	});
	if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
	const token = res.headers.get('set-auth-token');
	if (!token) throw new Error('no bearer token from sign-up');
	const userId = ((await res.json()) as { user: { id: string } }).user.id;
	return {
		token,
		userId,
		async request(method, path, body, headers = {}) {
			const r = await app.request(path, {
				method,
				headers: {
					authorization: `Bearer ${token}`,
					...(body !== undefined ? { 'content-type': 'application/json' } : {}),
					...headers,
				},
				body: body !== undefined ? JSON.stringify(body) : undefined,
			});
			const text = await r.text();
			const json = (r.headers.get('content-type') ?? '').includes('json');
			return { status: r.status, body: text ? (json ? JSON.parse(text) : text) : null, headers: r.headers };
		},
	};
}
