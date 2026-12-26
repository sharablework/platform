import { defineConfig } from 'vitest/config';

/**
 * Fast, zero-Docker unit & atomic block conformance test suite (`pnpm test:unit`).
 * Runs every per-package unit test plus the static/conformance gates in `packages/test`
 * without spinning up Postgres containers.
 */
export default defineConfig({
	test: {
		include: [
			'packages/*/src/**/*.test.{ts,tsx}',
			'packages/slack/tests/**/*.test.{ts,tsx}',
			'packages/test/tests/architecture.test.ts',
			'packages/test/tests/security-hardening.test.ts',
			'packages/test/tests/conformance-matrix.test.ts',
		],
		testTimeout: 15_000,
		hookTimeout: 15_000,
	},
});
