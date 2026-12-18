/**
 * Standalone entry point for running `@sharablework/slack` as an independent microservice/extension
 * outside Sharable's API container. Talks strictly to `SHARABLE_API_URL` over HTTP.
 */
import { serve } from '@hono/node-server';
import pg from 'pg';
import { createSlackExtension } from './extension.ts';
import { MemorySlackStore } from './store.ts';
import { ensureSlackSchema, PostgresSlackStore } from './store-pg.ts';

async function main() {
	const port = Number(process.env.PORT ?? 4100);
	const clientId = process.env.SLACK_CLIENT_ID ?? '';
	const clientSecret = process.env.SLACK_CLIENT_SECRET ?? '';
	const signingSecret = process.env.SLACK_SIGNING_SECRET ?? '';
	if (!clientId || !clientSecret || !signingSecret) {
		throw new Error('SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, and SLACK_SIGNING_SECRET are required.');
	}
	const sharableApiUrl = process.env.SHARABLE_API_URL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:4000';
	const sharableWebUrl = process.env.SHARABLE_WEB_URL ?? process.env.SHARABLE_WEB_URL ?? 'http://localhost:5173';
	const extensionBaseUrl = process.env.SLACK_EXTENSION_URL ?? `http://localhost:${port}`;

	let pool: pg.Pool | undefined;
	let store = new MemorySlackStore() as import('./store.ts').SlackStore;
	if (process.env.SLACK_DATABASE_URL ?? process.env.DATABASE_URL) {
		pool = new pg.Pool({ connectionString: process.env.SLACK_DATABASE_URL ?? process.env.DATABASE_URL });
		await ensureSlackSchema(pool);
		store = new PostgresSlackStore(pool, process.env.SLACK_TOKEN_SECRET ?? signingSecret);
	}

	const app = createSlackExtension({
		clientId,
		clientSecret,
		signingSecret,
		stateSecret: process.env.SLACK_STATE_SECRET ?? signingSecret,
		sharableApiUrl,
		sharableWebUrl,
		extensionBaseUrl,
		store,
		enableWorkObjectEmbeds: process.env.SLACK_WORK_OBJECT_EMBEDS === '1',
	});

	const server = serve({ fetch: app.fetch, port }, (info) => {
		console.log(`Sharable Slack extension listening on http://localhost:${info.port}`);
	});

	const shutdown = async () => {
		server.close();
		await pool?.end();
		process.exit(0);
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

void main();
