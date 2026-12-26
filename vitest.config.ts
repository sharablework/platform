import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['packages/*/src/**/*.test.{ts,tsx}', 'packages/*/tests/**/*.test.{ts,tsx}'],
		globalSetup: ['packages/test/src/pg-pool-setup.ts'],
		testTimeout: 30_000,
		hookTimeout: 120_000,
	},
});
