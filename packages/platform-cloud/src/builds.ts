/**
 * Builds in AWS CodeBuild (§9.8): customer code is type checked and bundled in a CodeBuild project whose role can
 * only read and write its own prefix of the blobs bucket. It holds no secrets and reaches no database. The build
 * runs the API's own image (the same compiler and bundler as the API), so the same code gives the same bundles.
 *
 *   API: put builds/<id>/input.json → StartBuild (BUILD_KEY=builds/<id>) → poll → read builds/<id>/output.json
 *   CodeBuild: node dist/api/build-runner.mjs (reads the input, builds, writes the output)
 */
import { randomUUID } from 'node:crypto';
import { BatchGetBuildsCommand, CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { BuildsPort, BuildUnit, BuildUnitResult } from '@sharablework/platform';

export interface CodeBuildOptions {
	region: string;
	project: string;
	bucket: string;
	/** The image to build with; by default the API task's own image, from the ECS task metadata. */
	image?: string;
	/** How long to wait for a build. */
	timeoutMs?: number;
	codebuild?: CodeBuildClient;
	s3?: S3Client;
	sleep?: (ms: number) => Promise<void>;
}

const PREFIX = 'builds/';

/** The image this ECS task runs, so builds use exactly the API's compiler and bundler. */
async function ownImage(): Promise<string | undefined> {
	const uri = process.env.ECS_CONTAINER_METADATA_URI_V4;
	if (!uri) return undefined;
	try {
		const res = await fetch(uri);
		return ((await res.json()) as { Image?: string }).Image;
	} catch {
		return undefined;
	}
}

async function readJson<T>(s3: S3Client, bucket: string, key: string): Promise<T> {
	const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
	return JSON.parse((await res.Body?.transformToString()) ?? 'null') as T;
}

async function writeJson(s3: S3Client, bucket: string, key: string, value: unknown): Promise<void> {
	await s3.send(
		new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(value), ContentType: 'application/json' }),
	);
}

export function createCodeBuildBuilds(opts: CodeBuildOptions): BuildsPort {
	const codebuild = opts.codebuild ?? new CodeBuildClient({ region: opts.region });
	const s3 = opts.s3 ?? new S3Client({ region: opts.region });
	const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	let image: Promise<string | undefined> | undefined;
	return {
		async build(units: BuildUnit[]) {
			const key = `${PREFIX}${randomUUID()}`;
			await writeJson(s3, opts.bucket, `${key}/input.json`, { units });
			image ??= opts.image ? Promise.resolve(opts.image) : ownImage();
			const img = await image;
			const started = await codebuild.send(
				new StartBuildCommand({
					projectName: opts.project,
					environmentVariablesOverride: [{ name: 'BUILD_KEY', value: key, type: 'PLAINTEXT' }],
					...(img ? { imageOverride: img } : {}),
				}),
			);
			const id = started.build?.id;
			if (!id) throw new Error('CodeBuild did not start the build.');
			const deadline = Date.now() + (opts.timeoutMs ?? 15 * 60_000);
			for (;;) {
				await sleep(3000);
				const b = (await codebuild.send(new BatchGetBuildsCommand({ ids: [id] }))).builds?.[0];
				const status = b?.buildStatus;
				if (status === 'SUCCEEDED') break;
				if (status && status !== 'IN_PROGRESS') {
					const failed = b?.phases?.find((p) => p.phaseStatus && p.phaseStatus !== 'SUCCEEDED');
					const why = failed?.contexts?.map((c) => c.message).join(' ') ?? status;
					throw new Error(`The build failed (${status}): ${why}`);
				}
				if (Date.now() > deadline) throw new Error('The build took too long.');
			}
			const out = await readJson<{ units: BuildUnitResult[] }>(s3, opts.bucket, `${key}/output.json`);
			return { buildId: id, units: out.units };
		},
	};
}

/**
 * The CodeBuild side: read the input under `BUILD_KEY`, build it with `run`, write the output. Run by the build
 * runner entry of the API image.
 */
export async function runBuildFromS3(
	run: (units: BuildUnit[]) => Promise<BuildUnitResult[]>,
	env: Record<string, string | undefined> = process.env,
	s3: S3Client = new S3Client({ region: env.AWS_REGION ?? env.AWS_DEFAULT_REGION }),
): Promise<number> {
	const key = env.BUILD_KEY;
	const bucket = env.SHARABLE_BLOBS_BUCKET;
	if (!key?.startsWith(PREFIX) || !bucket) throw new Error('BUILD_KEY and SHARABLE_BLOBS_BUCKET are required.');
	const input = await readJson<{ units: BuildUnit[] }>(s3, bucket, `${key}/input.json`);
	const units = await run(input.units ?? []);
	await writeJson(s3, bucket, `${key}/output.json`, { units });
	return units.length;
}
