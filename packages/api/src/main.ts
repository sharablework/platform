/** Production entry point (the API container on ECS): listens on all interfaces and drains on SIGTERM. */
import { serve } from '@hono/node-server';
import { createServer } from './server.ts';

const port = Number(process.env.PORT ?? 8080);
const server = createServer();
const http = serve({ fetch: server.app.fetch, port, hostname: '0.0.0.0' }, (info) => {
	console.log(JSON.stringify({ level: 'info', msg: 'Sharable API listening', port: info.port }));
});

let stopping = false;
const shutdown = (signal: string) => {
	if (stopping) return;
	stopping = true;
	console.log(JSON.stringify({ level: 'info', msg: 'Shutting down', signal }));
	// ECS stops sending traffic once deregistration completes; finish in-flight requests, then close the pool.
	http.close(async () => {
		await server.close();
		process.exit(0);
	});
	setTimeout(() => process.exit(0), 25_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
