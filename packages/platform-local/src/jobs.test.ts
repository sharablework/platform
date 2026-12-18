import { describe, expect, it } from 'vitest';
import { createInProcessJobs } from './index.ts';

describe('in-process jobs', () => {
	it('folds a dispatch into the job already waiting for its key', async () => {
		const jobs = createInProcessJobs();
		const seen: unknown[] = [];
		jobs.handle('j', async (p) => {
			seen.push(p);
		});
		expect(await jobs.dispatch('j', { n: 1 }, { singletonKey: 'a', startAfterSeconds: 60 })).toBeTruthy();
		expect(await jobs.dispatch('j', { n: 2 }, { singletonKey: 'a', startAfterSeconds: 60 })).toBeNull();
		expect(await jobs.dispatch('j', { n: 3 }, { singletonKey: 'b', startAfterSeconds: 60 })).toBeTruthy();
		expect(seen).toEqual([]);
		await jobs.drain();
		expect(seen).toEqual([{ n: 1 }, { n: 3 }]);
	});

	it('runs one job per key at a time, and queues one behind it', async () => {
		const jobs = createInProcessJobs();
		const log: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		jobs.handle('j', async (p) => {
			const { n } = p as { n: number };
			log.push(`start ${n}`);
			if (n === 1) await gate;
			log.push(`end ${n}`);
		});
		await jobs.dispatch('j', { n: 1 }, { singletonKey: 'a' });
		await new Promise((r) => setTimeout(r, 5));
		expect(log).toEqual(['start 1']);
		expect(await jobs.dispatch('j', { n: 2 }, { singletonKey: 'a' })).toBeTruthy();
		expect(await jobs.dispatch('j', { n: 3 }, { singletonKey: 'a' })).toBeNull();
		release();
		await jobs.drain();
		expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
	});

	it('runs jobs without a key independently, and keeps going after a failure', async () => {
		const jobs = createInProcessJobs();
		const seen: number[] = [];
		jobs.handle('j', async (p) => {
			const { n } = p as { n: number };
			if (n === 1) throw new Error('boom');
			seen.push(n);
		});
		await jobs.dispatch('j', { n: 1 });
		await jobs.dispatch('j', { n: 2 });
		await jobs.dispatch('j', { n: 3 });
		await jobs.drain();
		expect(seen.sort()).toEqual([2, 3]);
	});

	it('drops waiting jobs on stop and refuses new ones', async () => {
		const jobs = createInProcessJobs();
		const seen: unknown[] = [];
		jobs.handle('j', async (p) => {
			seen.push(p);
		});
		await jobs.dispatch('j', { n: 1 }, { startAfterSeconds: 60 });
		await jobs.stop();
		expect(seen).toEqual([]);
		await expect(jobs.dispatch('j', { n: 2 })).rejects.toThrow(/stopped/);
	});
});
