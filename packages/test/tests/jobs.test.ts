/** The Postgres job queue (pg-boss) as the API uses it: installed by the owner, worked by the app role. */
import { createPgBossJobs, installJobs } from '@sharablework/platform-local';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;

beforeAll(async () => {
	env = await startTestEnv();
	expect(await installJobs(env.config.ownerUrl, env.config.appRole)).toBeGreaterThan(0);
	// A second migrate is a no-op.
	await installJobs(env.config.ownerUrl, env.config.appRole);
});

afterAll(async () => {
	await env?.stop();
});

async function until(check: () => boolean, ms = 15_000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 100));
	}
}

describe('Postgres job queue', () => {
	it('runs jobs as the app role, folding a dispatch into the one waiting for its key', async () => {
		const jobs = createPgBossJobs({ connectionString: env.config.appUrl });
		const seen: unknown[] = [];
		jobs.handle('test.work', async (p) => {
			seen.push(p);
		});
		try {
			expect(await jobs.dispatch('test.work', { n: 1 }, { singletonKey: 'a', startAfterSeconds: 1 })).toBeTruthy();
			expect(await jobs.dispatch('test.work', { n: 2 }, { singletonKey: 'a', startAfterSeconds: 1 })).toBeNull();
			expect(await jobs.dispatch('test.work', { n: 3 })).toBeTruthy();
			expect(await jobs.dispatch('test.work', { n: 4 })).toBeTruthy();
			await until(() => seen.length === 3);
			expect(seen).toEqual(expect.arrayContaining([{ n: 1 }, { n: 3 }, { n: 4 }]));
			await jobs.schedule('test.nightly', '0 3 * * *', { kind: 'nightly' });
		} finally {
			await jobs.stop();
		}
	});

	it('retries a failed job', async () => {
		const jobs = createPgBossJobs({ connectionString: env.config.appUrl, retryDelaySeconds: 1 });
		let calls = 0;
		jobs.handle('test.flaky', async () => {
			calls++;
			if (calls === 1) throw new Error('first try fails');
		});
		try {
			await jobs.dispatch('test.flaky', {});
			await until(() => calls === 2);
		} finally {
			await jobs.stop();
		}
	});

	it('says to run the migrate step when the queue is not installed', async () => {
		const url = new URL(env.config.appUrl);
		url.pathname = '/postgres';
		const jobs = createPgBossJobs({ connectionString: url.toString(), startAttempts: 1 });
		await expect(jobs.dispatch('test.work', {})).rejects.toThrow(/migrate step/);
		await jobs.stop();
	});
});
