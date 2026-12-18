/**
 * Long-running automations on ECS Fargate (§9.7): one task per run, from the API's own image running
 * `node dist/api/long-runner.mjs`, in the functions' private subnets and security group, with no AWS permissions
 * (no task role). Its code and payload wait in the blobs bucket (KMS-encrypted) behind signed links that expire in
 * ten minutes, so the secrets in the payload never sit in the task's settings for long. It prints its result as one
 * marked line, which is read back from its log once the task stops.
 */
import { randomBytes } from 'node:crypto';
import { CloudWatchLogsClient, GetLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeTasksCommand, ECSClient, RunTaskCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { LongRunsPort } from '@sharablework/platform';

export const LONG_RUN_MARKER = '@@sharablework-long-run-result@@';
export const LONG_RUN_CONTAINER = 'runner';

export interface FargateLongRunsConfig {
	region: string;
	cluster: string;
	taskFamily: string;
	subnetIds: string[];
	securityGroupIds: string[];
	bucket: string;
	logGroup: string;
	clients?: { ecs?: ECSClient; s3?: S3Client; logs?: CloudWatchLogsClient };
	/** A ten-minute download link for one object (replaceable in tests). */
	sign?: (bucket: string, key: string) => Promise<string>;
}

export function createFargateLongRuns(config: FargateLongRunsConfig): LongRunsPort {
	const ecs = config.clients?.ecs ?? new ECSClient({ region: config.region });
	const s3 = config.clients?.s3 ?? new S3Client({ region: config.region });
	const logs = config.clients?.logs ?? new CloudWatchLogsClient({ region: config.region });
	const keys = (runId: string) => ({ code: `long-runs/${runId}/code.cjs`, input: `long-runs/${runId}/input.json` });
	return {
		async start(job) {
			const k = keys(job.runId);
			await s3.send(
				new PutObjectCommand({ Bucket: config.bucket, Key: k.code, Body: job.code, ContentType: 'text/javascript' }),
			);
			await s3.send(
				new PutObjectCommand({
					Bucket: config.bucket,
					Key: k.input,
					Body: JSON.stringify(job.payload),
					ContentType: 'application/json',
				}),
			);
			const sign = (Key: string) =>
				config.sign
					? config.sign(config.bucket, Key)
					: getSignedUrl(s3, new GetObjectCommand({ Bucket: config.bucket, Key }), { expiresIn: 600 });
			const marker = `@@sharable-run-${randomBytes(16).toString('hex')}@@`;
			const r = await ecs.send(
				new RunTaskCommand({
					cluster: config.cluster,
					taskDefinition: config.taskFamily,
					launchType: 'FARGATE',
					count: 1,
					startedBy: job.runId.slice(0, 36),
					networkConfiguration: {
						awsvpcConfiguration: {
							subnets: config.subnetIds,
							securityGroups: config.securityGroupIds,
							assignPublicIp: 'DISABLED',
						},
					},
					overrides: {
						containerOverrides: [
							{
								name: LONG_RUN_CONTAINER,
								environment: [
									{ name: 'SHARABLE_RUN_CODE_URL', value: await sign(k.code) },
									{ name: 'SHARABLE_RUN_INPUT_URL', value: await sign(k.input) },
									{ name: 'SHARABLE_RUN_TIMEOUT_MS', value: String(job.timeoutMinutes * 60_000) },
									{ name: 'SHARABLE_RUN_MEMORY_MB', value: String(job.memoryMb) },
									{ name: 'SHARABLE_RUN_MARKER', value: marker },
								],
							},
						],
					},
				}),
			);
			const arn = r.tasks?.[0]?.taskArn;
			if (!arn) throw new Error(`Fargate didn't start the run: ${r.failures?.[0]?.reason ?? 'no task'}.`);
			return `${job.runId}|${arn}|${marker}`;
		},
		async poll(ref) {
			const [runId = '', arn = '', marker = LONG_RUN_MARKER] = ref.split('|');
			const d = await ecs.send(new DescribeTasksCommand({ cluster: config.cluster, tasks: [arn] }));
			const task = d.tasks?.[0];
			if (!task) return { state: 'failed', error: 'The run’s task is gone.' };
			if (task.lastStatus !== 'STOPPED') return { state: 'running' };
			// Its inputs aren't needed any more.
			const k = keys(runId);
			await s3
				.send(
					new DeleteObjectsCommand({ Bucket: config.bucket, Delete: { Objects: [{ Key: k.code }, { Key: k.input }] } }),
				)
				.catch(() => undefined);
			const taskId = arn.split('/').pop() ?? '';
			const events = await logs
				.send(
					new GetLogEventsCommand({
						logGroupName: config.logGroup,
						logStreamName: `run/${LONG_RUN_CONTAINER}/${taskId}`,
						startFromHead: false,
						limit: 50,
					}),
				)
				.then((e) => e.events ?? [])
				.catch(() => []);
			const line = [...events].reverse().find((e) => e.message?.includes(marker))?.message;
			if (line) {
				try {
					return {
						state: 'done',
						result: JSON.parse(line.slice(line.indexOf(marker) + marker.length)),
					};
				} catch {
					// fall through: a result that didn't arrive whole
				}
			}
			const container = task.containers?.find((c) => c.name === LONG_RUN_CONTAINER);
			return {
				state: 'failed',
				error:
					container?.reason ??
					task.stoppedReason ??
					(container?.exitCode !== undefined ? `It stopped with exit code ${container.exitCode}.` : 'It stopped.'),
			};
		},
		async stop(ref) {
			const [runId = '', arn = ''] = ref.split('|');
			if (arn) await ecs.send(new StopTaskCommand({ cluster: config.cluster, task: arn, reason: 'Ran past its time' }));
			if (runId) {
				const k = keys(runId);
				await s3
					.send(
						new DeleteObjectsCommand({
							Bucket: config.bucket,
							Delete: { Objects: [{ Key: k.code }, { Key: k.input }] },
						}),
					)
					.catch(() => undefined);
			}
		},
	};
}
