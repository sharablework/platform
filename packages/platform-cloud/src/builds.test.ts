import { BatchGetBuildsCommand, type CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { BuildUnit } from '@sharablework/platform';
import { describe, expect, it } from 'vitest';
import { createCodeBuildBuilds, runBuildFromS3 } from './builds.ts';

/** S3 in memory, for JSON. */
function fakeS3() {
	const objects = new Map<string, string>();
	const client = {
		async send(c: unknown) {
			if (c instanceof PutObjectCommand) {
				objects.set(c.input.Key as string, String(c.input.Body));
				return {};
			}
			if (c instanceof GetObjectCommand) {
				const body = objects.get(c.input.Key as string);
				if (body === undefined) throw new Error('NoSuchKey');
				return { Body: { transformToString: async () => body } };
			}
			throw new Error('unexpected command');
		},
	};
	return { objects, client: client as unknown as S3Client };
}

/** CodeBuild that runs the build runner on S3 when started, and reports it done on the second poll. */
function fakeCodeBuild(s3: S3Client, outcome: 'SUCCEEDED' | 'FAILED' = 'SUCCEEDED') {
	const started: StartBuildCommand['input'][] = [];
	let polls = 0;
	const client = {
		async send(c: unknown) {
			if (c instanceof StartBuildCommand) {
				started.push(c.input);
				const key = c.input.environmentVariablesOverride?.find((e) => e.name === 'BUILD_KEY')?.value;
				if (outcome === 'SUCCEEDED')
					await runBuildFromS3(
						async (units: BuildUnit[]) =>
							units.map((u) => ({ key: u.key, errors: [], code: `/*${u.name}*/`, hash: 'h' })),
						{ BUILD_KEY: key, SHARABLE_BLOBS_BUCKET: 'blobs' },
						s3,
					);
				return { build: { id: 'proj:1' } };
			}
			if (c instanceof BatchGetBuildsCommand) {
				polls++;
				return {
					builds: [
						polls < 2
							? { buildStatus: 'IN_PROGRESS' }
							: {
									buildStatus: outcome,
									phases: [{ phaseStatus: 'FAILED', contexts: [{ message: 'Out of memory' }] }],
								},
					],
				};
			}
			throw new Error('unexpected command');
		},
	};
	return { started, client: client as unknown as CodeBuildClient };
}

const unit: BuildUnit = { key: 'k1', kind: 'function', name: 'flag_deals', source: 'export default {}' };

describe('builds in CodeBuild', () => {
	it('send the code through S3 to a build of the API’s own image, and read back the bundles', async () => {
		const s3 = fakeS3();
		const cb = fakeCodeBuild(s3.client);
		const builds = createCodeBuildBuilds({
			region: 'us-east-1',
			project: 'sharable-dev-builds',
			bucket: 'blobs',
			image: 'acct.dkr.ecr/sharable:abc',
			codebuild: cb.client,
			s3: s3.client,
			sleep: async () => {},
		});
		const r = await builds.build([unit]);
		expect(r).toEqual({ buildId: 'proj:1', units: [{ key: 'k1', errors: [], code: '/*flag_deals*/', hash: 'h' }] });
		expect(cb.started[0]).toMatchObject({
			projectName: 'sharable-dev-builds',
			imageOverride: 'acct.dkr.ecr/sharable:abc',
		});
		const input = [...s3.objects.keys()].find((k) => k.endsWith('/input.json')) as string;
		expect(input).toMatch(/^builds\/[0-9a-f-]+\/input\.json$/);
		expect(JSON.parse(s3.objects.get(input) as string)).toEqual({ units: [unit] });
	});

	it('say why a build failed', async () => {
		const s3 = fakeS3();
		const builds = createCodeBuildBuilds({
			region: 'us-east-1',
			project: 'p',
			bucket: 'blobs',
			image: 'i',
			codebuild: fakeCodeBuild(s3.client, 'FAILED').client,
			s3: s3.client,
			sleep: async () => {},
		});
		await expect(builds.build([unit])).rejects.toThrow(/The build failed \(FAILED\): Out of memory/);
	});

	it('run only on their own prefix', async () => {
		await expect(
			runBuildFromS3(async () => [], { BUILD_KEY: 'blobs/abc', SHARABLE_BLOBS_BUCKET: 'b' }, fakeS3().client),
		).rejects.toThrow(/BUILD_KEY/);
	});
});
