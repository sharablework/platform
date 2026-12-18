/**
 * The fixtures page for the UI checks (§7.9.10): `/fx/…` serves fixtures.html, which renders the real App Runtime over
 * an in-memory data API. Playwright builds it and serves the build (`vite preview`); never deployed.
 */
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
	if (req.url?.startsWith('/fx/')) req.url = '/fixtures.html';
	next();
};

const fixturesPage: Plugin = {
	name: 'sharable-fixtures',
	configureServer(server) {
		server.middlewares.use(rewrite);
	},
	configurePreviewServer(server) {
		server.middlewares.use(rewrite);
	},
};

export default defineConfig({
	plugins: [react(), tailwindcss(), fixturesPage],
	server: { port: 5199, strictPort: true },
	preview: { port: 5199, strictPort: true },
	// The checks run the production build, as people get it (React's development build is several times slower).
	build: { outDir: 'dist-fixtures', rollupOptions: { input: 'fixtures.html' } },
});
