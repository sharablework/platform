/**
 * The real API for the web app's browser tests (`pnpm --filter @sharablework/web test:real`): a throwaway Postgres,
 * the server on port 4199 with the local outbox, and a workspace with the CRM app, owned by
 * `owner@example.com` / `password-1234`, and a scripted assistant model. The web app's preview (port 5198) proxies /api here, and every link in
 * the emails points there.
 */
import { serve } from '@hono/node-server';
import type { ModelsPort } from '@sharablework/platform';

const WEB = process.env.E2E_WEB ?? 'http://localhost:5198';
const PORT = Number(process.env.E2E_API_PORT ?? 4199);
process.env.BETTER_AUTH_URL = WEB;
process.env.SHARABLE_WEB_URL = WEB;

/**
 * The Studio assistant's model, scripted: every turn asks two questions in Markdown and suggests the answer, which is
 * what the build page's tests need (formatted replies, the suggested reply). It builds nothing.
 */
const REPLY =
	'Happy to build that. Two quick questions first:\n\n1. **Who will use it?** Just your team, or others too?\n' +
	"2. **What should it track?** I'm thinking `Companies`, `Contacts` and `Deals`.\n\nSound good?";
const models: ModelsPort = {
	defaultModel: 'scripted-model',
	async generate() {
		throw new Error('Not used in the browser tests.');
	},
	async converse(req) {
		req.onText?.(REPLY);
		return {
			content: [
				{ type: 'text', text: REPLY },
				{
					type: 'tool_use',
					id: `s${Date.now()}`,
					name: 'suggest_reply',
					input: { reply: 'Just my team; companies, contacts and deals sound right' },
				},
			],
			stopReason: 'tool_use',
			model: 'scripted-model',
			usage: { inputTokens: 1, outputTokens: 1 },
		};
	},
};

const { signUp, startTestEnv } = await import('./index.ts');
const env = await startTestEnv({ host: { name: 'local', models } });
const owner = await signUp(env, 'owner@example.com', 'Olu Owner');
const ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug as string;
const { seedCrm } = await import('@sharablework/api');
await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(owner.userId, ws));
await owner.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, { note: 'For the browser tests' });

const http = serve({ fetch: env.server.app.fetch, port: PORT }, () => {
	console.log(`e2e API on http://localhost:${PORT}, workspace ${ws}`);
});
const stop = async () => {
	http.close();
	await env.stop();
	process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
