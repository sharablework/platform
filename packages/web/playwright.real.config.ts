/**
 * Browser tests against the real API (§11.6): invitations, requests for access, the Members page and the Studio's
 * Share dialog, end to end. The API runs on a throwaway Postgres with the local outbox; the tests read the emails
 * from it. Run with `pnpm --filter @sharablework/web test:real` (needs Docker).
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: 'e2e-real',
	// One server, one database: the tests share it, so they run one after another.
	workers: 1,
	fullyParallel: false,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
	timeout: 60_000,
	use: {
		baseURL: 'http://localhost:5198',
		locale: 'en-US',
		trace: 'retain-on-failure',
		...devices['Desktop Chrome'],
		viewport: { width: 1360, height: 860 },
	},
	webServer: [
		{
			command: 'pnpm exec tsx ../test/src/e2e-server.ts',
			port: 4199,
			timeout: 180_000,
			reuseExistingServer: false,
			stdout: 'pipe',
		},
		{
			command: 'pnpm exec vite build --config vite.e2e.config.ts && pnpm exec vite preview --config vite.e2e.config.ts',
			port: 5198,
			timeout: 180_000,
			reuseExistingServer: !process.env.CI,
		},
	],
});
