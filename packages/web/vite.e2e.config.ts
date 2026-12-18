/** The web app for the browser tests against the real API (`test:real`): its preview proxies /api to it. */
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config.ts';

export default mergeConfig(
	base,
	defineConfig({
		build: { outDir: 'dist-e2e' },
		preview: {
			port: 5198,
			strictPort: true,
			proxy: { '/api': { target: `http://localhost:${process.env.E2E_API_PORT ?? 4199}` } },
		},
	}),
);
