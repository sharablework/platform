/** `pnpm dev`: the API on http://localhost:4000 (the web app proxies /api to it). */
import { serve } from '@hono/node-server';
import { createServer } from './server.ts';

const port = Number(process.env.PORT ?? 4000);
const server = createServer();
const http = serve({ fetch: server.app.fetch, port }, (info) => {
	console.log(`Sharable API on http://localhost:${info.port}`);
});

const shutdown = async () => {
	http.close();
	await server.close();
	process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
