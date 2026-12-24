/**
 * API test harness: a throwaway Postgres 17 container, migrated, with the real server in-process. Requests go
 * through Hono's `app.request` (no sockets), signed in with bearer tokens from Better Auth.
 */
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

export interface TestEnv {
	server: Server;
	config: DatabaseConfig;
	container: StartedPostgreSqlContainer;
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
	} = {},
): Promise<TestEnv> {
	const container = await new PostgreSqlContainer('postgres:17-alpine')
		.withDatabase('sharable')
		.withUsername('sharable')
		.withPassword('sharable')
		.start();
	const ownerUrl = container.getConnectionUri();
	const config: DatabaseConfig = {
		ownerUrl,
		appRole: 'sharable_app',
		appPassword: 'sharable_app',
		appUrl: withCredentials(ownerUrl, 'sharable_app', 'sharable_app'),
	};
	const pool = createPool(ownerUrl, 2);
	const db = createKysely(pool);
	await migrate(db, config);
	await migrateAuth(pool, config.appRole);
	await db.destroy();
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
			await container.stop();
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
