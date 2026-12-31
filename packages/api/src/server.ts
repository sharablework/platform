/** Wire the platform together: database, host ports, core services, auth and the HTTP app. */

import { createCore, fakeGitHub, type GitHubAppConfig } from '@sharablework/core';
import { DEFAULT_RATE_LIMITS, type RateLimits } from './rate-limit.ts';

export const FAKE_GITHUB_PATH = '/api/dev/fake-github';

import { createDb, createPool, type DatabaseConfig, databaseConfigFromEnv } from '@sharablework/database';
import type { ConnectorsPort, Host, TelemetryPort } from '@sharablework/platform';
import { createBedrockModels, createCloudHost, createCloudTelemetry } from '@sharablework/platform-cloud';
import {
	createLocalHost,
	createNoopTelemetry,
	createOtlpMetricsExporter,
	createPgBossJobs,
	parseOtlpHeaders,
	resolveTelemetryModeFromEnv,
	withOtlpMetrics,
} from '@sharablework/platform-local';
import { MemorySlackStore, PostgresSlackStore } from '@sharablework/slack';
import { type AppSlackMount, createApp } from './app.ts';
import { type AuthOptions, authUrls, createAuth } from './auth.ts';
import { type BillingConfig, billingConfigFromEnv } from './billing/index.ts';
import { connectorsFromEnv, mergeConnectorsPorts } from './connectors.ts';
import type { FeedbackOpsConfig } from './feedback-routes.ts';
import { notifyUserSignup, parseSignupNotifyEmails, SignupContextTracker } from './signup-notify.ts';

export interface ServerOptions {
	config?: DatabaseConfig;
	host?: Host;
	auth?: Omit<AuthOptions, 'onUserCreated' | 'onSsoSignIn'>;
	/**
	 * Where functions reach the data API (§9.7): `SHARABLE_FUNCTIONS_API_URL` (the API's internal address in the
	 * cloud), else the API's own URL. A function, so a test server can supply its port once it listens.
	 */
	functionsApiUrl?: () => string;
	/** The Sharable GitHub App (§8.6); from GITHUB_APP_ID, GITHUB_APP_SLUG and GITHUB_APP_PRIVATE_KEY otherwise. */
	github?: GitHubAppConfig;
	/**
	 * Requests a minute per caller; `false` turns the limit off. By default 600 signed in and 60 without, or
	 * SHARABLE_RATE_LIMIT_PER_MINUTE and SHARABLE_ANONYMOUS_RATE_LIMIT_PER_MINUTE.
	 */
	rateLimits?: RateLimits | false;
	/** Optional pluggable Slack extension (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` otherwise). */
	slack?: AppSlackMount;
	/** Optional extra or replacement connectors merged into the host's connector registry. */
	connectors?: ConnectorsPort;
	/** Optional Stripe platform billing config (defaults to STRIPE_* env vars; disabled when STRIPE_SECRET_KEY is unset). */
	billing?: BillingConfig;
	/** Optional operator auth overrides (`SHARABLE_OPS_TOKEN` / `SHARABLE_OPERATOR_EMAILS`) for platform operations & `/api/ops/v1/feedback`. */
	ops?: FeedbackOpsConfig;
	/**
	 * Optional recipient email(s) notified on every new user signup (`SHARABLE_SIGNUP_NOTIFY_EMAILS`).
	 * Defaults to off (empty) so self-hosted and open-source installs send no signup notifications unless opted in.
	 */
	signupNotifyEmails?: string[] | false;
}

export function createServer(opts: ServerOptions = {}) {
	const config = opts.config ?? databaseConfigFromEnv();
	const pool = createPool(config.appUrl);
	const db = createDb(pool);
	const baseHost = opts.host ?? hostFromEnv(process.env, config);
	const mergedConnectors = mergeConnectorsPorts(baseHost.connectors, opts.connectors);
	const host: Host = mergedConnectors ? { ...baseHost, connectors: mergedConnectors } : baseHost;
	const apiUrl = authUrls(opts.auth).api;
	const isProd = process.env.NODE_ENV === 'production' || process.env.SHARABLE_HOST === 'cloud';
	const fnSecret = opts.auth?.secret ?? process.env.BETTER_AUTH_SECRET;
	if (!fnSecret && isProd) throw new Error('BETTER_AUTH_SECRET must be set in production.');
	const core = createCore(db, host, {
		functions: {
			apiUrl: opts.functionsApiUrl ?? (() => process.env.SHARABLE_FUNCTIONS_API_URL ?? apiUrl),
			secret: fnSecret ?? 'sharable-local-development-secret-change-me',
		},
		...(opts.github ? { github: opts.github } : githubFromEnv(process.env)),
		telemetry: {
			...(process.env.SHARABLE_INSTANCE_ID ? { instanceId: process.env.SHARABLE_INSTANCE_ID } : {}),
			...(process.env.SHARABLE_TELEMETRY_SALT ? { salt: process.env.SHARABLE_TELEMETRY_SALT } : {}),
		},
		// The platform's own addresses (and the rest of their domain) are never a customer's site.
		reservedDomains: [authUrls(opts.auth).web, authUrls(opts.auth).api].flatMap((u) => {
			const host = new URL(u).hostname;
			const parts = host.split('.');
			return parts.length > 2 ? [host, parts.slice(1).join('.')] : [host];
		}),
	});
	// Schedules: a per-minute tick, once across API tasks.
	core.functions.start().catch((e) => console.error('Could not start function schedules', e));
	core.streams.start().catch((e) => console.error('Could not start sync schedules', e));
	core.catalog.start().catch((e) => console.error('Could not start the daily check of connected tables', e));
	core.pipelines.start().catch((e) => console.error('Could not start pipeline schedules', e));
	core.github.start().catch((e) => console.error('Could not start looking for changes in GitHub', e));
	core.monitor.start().catch((e) => console.error('Could not start the daily connection checks', e));
	core.trails.start().catch((e) => console.error('Could not start record trails', e));
	core.telemetry.start().catch((e) => console.error('Could not start telemetry rollups', e));
	core.sites.start().catch((e) => console.error('Could not start checking site domains', e));
	core.sharing
		.start(authUrls(opts.auth).web)
		.catch((e) => console.error('Could not start reminders for unused invitations', e));
	const signupNotifyRecipients =
		opts.signupNotifyEmails === false
			? []
			: (opts.signupNotifyEmails ?? parseSignupNotifyEmails(process.env.SHARABLE_SIGNUP_NOTIFY_EMAILS));
	const signupContext = new SignupContextTracker();
	const urls = authUrls(opts.auth);
	const auth = createAuth(pool, {
		...opts.auth,
		onUserCreated: async (user) => {
			const workspace = await core.workspaces.createWorkspace(user, {
				name: `${user.name || user.email.split('@')[0]}'s workspace`,
			});
			// Workspaces whose identity provider provisioned them (SCIM) take them in now.
			await core.identity.userCreated(user);
			const context = signupContext.consumeForEmail(user.email);
			if (signupNotifyRecipients.length > 0 && host.mail) {
				await notifyUserSignup({
					recipients: signupNotifyRecipients,
					mail: host.mail,
					user,
					workspace: { name: workspace.name, slug: workspace.slug },
					context,
					appUrl: urls.web,
				});
			}
		},
		onSsoSignIn: (user, providerId) => core.identity.signedIn(user, providerId),
		...(host.mail ? { mail: host.mail } : {}),
	});
	const slack = opts.slack ?? slackFromEnv(process.env, pool);
	const billing = opts.billing ?? billingConfigFromEnv(process.env);
	const app = createApp(core, auth, urls, {
		rateLimits: opts.rateLimits ?? {
			perMinute: Number(process.env.SHARABLE_RATE_LIMIT_PER_MINUTE) || DEFAULT_RATE_LIMITS.perMinute,
			anonymousPerMinute:
				Number(process.env.SHARABLE_ANONYMOUS_RATE_LIMIT_PER_MINUTE) || DEFAULT_RATE_LIMITS.anonymousPerMinute,
		},
		...(slack ? { slack } : {}),
		...(opts.ops ? { ops: opts.ops } : {}),
		billing,
		signupContext,
	});
	return {
		app,
		core,
		auth,
		pool,
		/** Stop taking jobs (a running one may finish), then close the database. */
		async close() {
			await host.telemetry?.flush?.();
			await host.jobs.stop();
			await db.destroy();
		},
	};
}

export type Server = ReturnType<typeof createServer>;

function attachOtlpIfConfigured(
	base: TelemetryPort | undefined,
	env: Record<string, string | undefined>,
): TelemetryPort | undefined {
	const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
	if (!endpoint) return base;
	const otlp = createOtlpMetricsExporter({
		endpoint,
		headers: parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
		serviceName: env.OTEL_SERVICE_NAME?.trim() || 'sharable-platform',
	});
	return withOtlpMetrics(base ?? createNoopTelemetry(), otlp);
}

/**
 * `SHARABLE_HOST=cloud` runs on AWS (Bedrock, S3, KMS); anything else is the local single-process host. Both use
 * the Postgres job queue; `SHARABLE_JOBS=memory` keeps jobs in the process instead. Locally, `SHARABLE_MODEL` runs
 * the assistant on that Bedrock model with your own AWS credentials (`deepseek.v3.2` is what the cloud host uses).
 */
export function hostFromEnv(
	env: Record<string, string | undefined> = process.env,
	config: DatabaseConfig = databaseConfigFromEnv(env),
): Host {
	const jobs = env.SHARABLE_JOBS === 'memory' ? undefined : createPgBossJobs({ connectionString: config.appUrl });
	const connectors = connectorsFromEnv(env, authUrls().api);
	if (env.SHARABLE_HOST === 'cloud') {
		const cloud = createCloudHost(undefined, { jobs });
		const telemetry = attachOtlpIfConfigured(cloud.telemetry, env);
		return { ...cloud, ...(telemetry ? { telemetry } : {}), ...(connectors ? { connectors } : {}) };
	}
	const model = env.SHARABLE_MODEL;
	const models =
		model && model !== 'off'
			? createBedrockModels({
					region: env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
					model,
					...(env.SHARABLE_VISION_MODEL ? { visionModel: env.SHARABLE_VISION_MODEL } : {}),
				})
			: undefined;
	const localMode = resolveTelemetryModeFromEnv(env, 'local');
	const baseTelemetry =
		localMode === 'off'
			? createNoopTelemetry()
			: createCloudTelemetry({
					mode: localMode,
					...(env.SHARABLE_TELEMETRY_ENDPOINT ? { endpoint: env.SHARABLE_TELEMETRY_ENDPOINT } : {}),
					...(env.SHARABLE_TELEMETRY_API_KEY ? { apiKey: env.SHARABLE_TELEMETRY_API_KEY } : {}),
					log: false,
				});
	const telemetry = attachOtlpIfConfigured(baseTelemetry, env);
	return {
		...createLocalHost({
			dataDir: env.SHARABLE_DATA_DIR ?? '.sharable',
			jobs,
			...(telemetry ? { telemetry } : {}),
			...(models ? { models } : {}),
		}),
		...(connectors ? { connectors } : {}),
	};
}

/** The GitHub App from the environment, when all of it is there (the private key may use `\\n` for newlines). */
function githubFromEnv(env: Record<string, string | undefined>): { github?: GitHubAppConfig } {
	// Locally, SHARABLE_FAKE_GITHUB=1 offers a fake GitHub: its install page agrees at once, commits stay in memory.
	if (env.SHARABLE_FAKE_GITHUB === '1' && env.SHARABLE_HOST !== 'cloud') {
		const fake = fakeGitHub({ account: 'demo', repos: ['demo/apps'] });
		return {
			github: {
				appId: '1',
				slug: 'sharable-dev',
				privateKey: fake.privateKey,
				apiUrl: 'https://api.github.fake',
				webUrl: `${authUrls().api}${FAKE_GITHUB_PATH}`,
				fetch: fake.fetch,
			},
		};
	}
	const { GITHUB_APP_ID: appId, GITHUB_APP_SLUG: slug, GITHUB_APP_PRIVATE_KEY: key } = env;
	if (!appId || !slug || !key) return {};
	return {
		github: {
			appId,
			slug,
			privateKey: key.includes('\\n') ? key.replace(/\\n/g, '\n') : key,
			...(env.GITHUB_API_URL ? { apiUrl: env.GITHUB_API_URL } : {}),
		},
	};
}

/** Optional pluggable Slack extension from the environment; omitted when not configured. */
function slackFromEnv(env: Record<string, string | undefined>, pool: import('pg').Pool): AppSlackMount | undefined {
	const { SLACK_CLIENT_ID: clientId, SLACK_CLIENT_SECRET: clientSecret, SLACK_SIGNING_SECRET: signingSecret } = env;
	if (!clientId || !clientSecret || !signingSecret) return undefined;
	const isProd = env.NODE_ENV === 'production' || env.SHARABLE_HOST === 'cloud';
	const tokenSecret = env.SLACK_TOKEN_SECRET ?? (isProd ? undefined : (env.BETTER_AUTH_SECRET ?? signingSecret));
	if (env.SLACK_STORE !== 'memory' && !tokenSecret)
		throw new Error('SLACK_TOKEN_SECRET must be set in production when using PostgresSlackStore.');
	const store =
		env.SLACK_STORE === 'memory' ? new MemorySlackStore() : new PostgresSlackStore(pool, tokenSecret as string);
	return {
		clientId,
		clientSecret,
		signingSecret,
		...(env.SLACK_STATE_SECRET ? { stateSecret: env.SLACK_STATE_SECRET } : {}),
		...(env.SLACK_EXTENSION_URL ? { extensionBaseUrl: env.SLACK_EXTENSION_URL } : {}),
		enableWorkObjectEmbeds: env.SLACK_WORK_OBJECT_EMBEDS === '1',
		store,
	};
}
