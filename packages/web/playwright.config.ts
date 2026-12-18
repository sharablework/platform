/**
 * The UI checks (§7.9.10): the real App Runtime on the fixtures page, in every theme, scheme and size. Screenshots
 * are compared with approved ones, axe checks accessibility, and the interaction and speed tests hold the runtime to
 * §7.9.2 and §7.9.8. Run with `pnpm --filter @sharablework/web test:ui`; approve new screenshots with `test:ui:update`.
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: 'e2e',
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
	use: {
		baseURL: 'http://localhost:5199',
		locale: 'en-US',
		timezoneId: 'America/New_York',
		trace: 'retain-on-failure',
	},
	expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' } },
	// Fonts render a little differently on each system, so each keeps its own approved screenshots.
	snapshotPathTemplate: '{testDir}/__screenshots__/{platform}/{projectName}/{arg}{ext}',
	projects: [
		{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 860 } } },
		{ name: 'phone', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true } },
	],
	webServer: {
		command:
			'pnpm exec vite build --config vite.fixtures.config.ts && pnpm exec vite preview --config vite.fixtures.config.ts',
		port: 5199,
		reuseExistingServer: !process.env.CI,
	},
});
