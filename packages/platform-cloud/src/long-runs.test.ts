// biome-ignore-all lint/suspicious/noExplicitAny: stand-in clients record loosely typed inputs
import { describe, expect, it } from 'vitest';
import { createFargateLongRuns, LONG_RUN_MARKER } from './long-runs.ts';

function stub(answers: Record<string, (input: any) => unknown>) {
	const sent: { name: string; input: any }[] = [];
	return {
		sent,
		client: {
			config: {},
			send: async (cmd: { constructor: { name: string }; input: unknown }) => {
				sent.push({ name: cmd.constructor.name, input: cmd.input });
				const a = answers[cmd.constructor.name];
				if (!a) throw new Error(`unexpected ${cmd.constructor.name}`);
				return a(cmd.input);
			},
		} as any,
	};
}

const base = {
	region: 'us-east-2',
	cluster: 'cell',
	taskFamily: 'cell-long-run',
	subnetIds: ['subnet-1'],
	securityGroupIds: ['sg-1'],
	bucket: 'blobs',
	logGroup: '/sharable/dev/long-runs',
};

describe('Fargate long runs', () => {
	it('starts a task with links to its code and payload, never the payload itself', async () => {
		const s3 = stub({ PutObjectCommand: () => ({}) });
		const ecs = stub({ RunTaskCommand: () => ({ tasks: [{ taskArn: 'arn:aws:ecs:x:1:task/cell/abc123' }] }) });
		const port = createFargateLongRuns({
			...base,
			clients: { s3: s3.client, ecs: ecs.client },
			sign: async (bucket, key) => `https://${bucket}.s3.example/${key}?signed`,
		});
		const ref = await port.start({
			runId: 'run_1',
			code: 'exports.handler=1',
			hash: 'h',
			payload: { secrets: { KEY: 'shh' } },
			timeoutMinutes: 60,
			memoryMb: 1024,
		});
		expect(s3.sent.map((x) => x.input.Key)).toEqual(['long-runs/run_1/code.cjs', 'long-runs/run_1/input.json']);
		expect(ref).toMatch(/^run_1\|arn:aws:ecs:x:1:task\/cell\/abc123\|@@sharable-run-[0-9a-f]{32}@@$/);
		const run = ecs.sent[0]?.input;
		expect(run).toMatchObject({ cluster: 'cell', taskDefinition: 'cell-long-run', launchType: 'FARGATE' });
		expect(run.overrides.containerOverrides[0].environment).toEqual(
			expect.arrayContaining([
				{ name: 'SHARABLE_RUN_INPUT_URL', value: 'https://blobs.s3.example/long-runs/run_1/input.json?signed' },
				{ name: 'SHARABLE_RUN_TIMEOUT_MS', value: '3600000' },
			]),
		);
		expect(JSON.stringify(run)).not.toContain('shh');
	});

	it('reads the result from the stopped task’s log, and cleans up its inputs', async () => {
		const ecs = stub({
			DescribeTasksCommand: () => ({
				tasks: [{ lastStatus: 'STOPPED', containers: [{ name: 'runner', exitCode: 0 }] }],
			}),
		});
		const s3 = stub({ DeleteObjectsCommand: () => ({}) });
		const logs = stub({
			GetLogEventsCommand: (input) => {
				expect(input.logStreamName).toBe('run/runner/abc123');
				return {
					events: [{ message: 'hello' }, { message: `${LONG_RUN_MARKER}{"ok":true,"output":"done","logs":[]}` }],
				};
			},
		});
		const port = createFargateLongRuns({ ...base, clients: { ecs: ecs.client, s3: s3.client, logs: logs.client } });
		expect(await port.poll('run_1|arn:aws:ecs:x:1:task/cell/abc123')).toEqual({
			state: 'done',
			result: { ok: true, output: 'done', logs: [] },
		});
		expect(s3.sent[0]?.name).toBe('DeleteObjectsCommand');
	});

	it('is still running until the task stops, and says why when it stopped without a result', async () => {
		const running = createFargateLongRuns({
			...base,
			clients: { ecs: stub({ DescribeTasksCommand: () => ({ tasks: [{ lastStatus: 'RUNNING' }] }) }).client },
		});
		expect(await running.poll('r|arn')).toEqual({ state: 'running' });
		const oom = createFargateLongRuns({
			...base,
			clients: {
				ecs: stub({
					DescribeTasksCommand: () => ({
						tasks: [
							{ lastStatus: 'STOPPED', containers: [{ name: 'runner', reason: 'OutOfMemoryError: Container killed' }] },
						],
					}),
				}).client,
				s3: stub({ DeleteObjectsCommand: () => ({}) }).client,
				logs: stub({ GetLogEventsCommand: () => ({ events: [] }) }).client,
			},
		});
		expect(await oom.poll('r|arn:aws:ecs:x:1:task/cell/z')).toEqual({
			state: 'failed',
			error: 'OutOfMemoryError: Container killed',
		});
	});
});
