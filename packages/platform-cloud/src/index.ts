/**
 * The AWS host (spec §3.1, §15.2).
 *
 * - `models`: Amazon Bedrock, in the cell's region (D32). DeepSeek V3.2 through the Converse API by default
 *   (`models-bedrock.ts`). A Claude model id goes through Claude in Amazon Bedrock instead, which has no server-side
 *   `fallbacks`, so that client carries the SDK's refusal-fallback middleware.
 * - `blobs`: S3, content-addressed, in the cell's versioned bucket.
 * - `secrets`: KMS, with the encryption context bound to every ciphertext.
 * - `jobs`: the Postgres queue (pg-boss), given by the caller, which owns the database connection.
 * - `events`: no-op sink until EventBridge lands (never accumulates events in task memory).
 * - `mail`: SES from the cell's verified address (`SHARABLE_MAIL_FROM`); without one, an outbox that logs, so
 *   invitations still work as links to copy.
 */

import { createHash } from 'node:crypto';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { betaRefusalFallbackMiddleware } from '@anthropic-ai/sdk';
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { TelemetryMode } from '@sharablework/metadata';
import type {
	BlobsPort,
	EncryptionContext,
	EventsPort,
	Host,
	JobsPort,
	ModelsPort,
	SecretsPort,
} from '@sharablework/platform';
import { systemClock } from '@sharablework/platform';
import {
	createAnthropicModels,
	createInProcessJobs,
	createInProcessRealtime,
	createOutbox,
	resolveTelemetryModeFromEnv,
} from '@sharablework/platform-local';
import { createCodeBuildBuilds } from './builds.ts';
import { createCloudFrontDomains } from './domains.ts';
import { createLambdaFunctions } from './functions.ts';
import { createFargateLongRuns } from './long-runs.ts';
import { createSesMail } from './mail.ts';
import { BEDROCK_DEFAULT_MODEL, createBedrockConverseModels } from './models-bedrock.ts';
import { createCloudTelemetry } from './telemetry.ts';

export {
	BEDROCK_DEFAULT_MAX_OUTPUT_TOKENS,
	BEDROCK_DEFAULT_MODEL,
	BEDROCK_DEFAULT_VISION_MODEL,
	type BedrockConverseModelsOptions,
	createBedrockConverseModels,
} from './models-bedrock.ts';

/** Where a Claude model's policy decline is retried. */
export const BEDROCK_FALLBACK_MODEL = 'anthropic.claude-opus-4-8';

export interface BedrockModelsOptions {
	/** Defaults to the AWS SDK's own resolution: AWS_REGION, then the profile. */
	region?: string;
	/** A Bedrock model id; DeepSeek V3.2 when unset. */
	model?: string;
	/** Converse models only: multimodal Bedrock model id for image/PDF blocks; Amazon Nova Lite when unset. */
	visionModel?: string;
	/** Claude models only. */
	fallbackModel?: string;
	/** Converse models only: the model's limit on one response. */
	maxOutputTokens?: number;
}

/** The assistant's model on Amazon Bedrock: the Converse API for every model except Claude, which keeps its own. */
export function createBedrockModels(opts: BedrockModelsOptions = {}): ModelsPort {
	const model = opts.model ?? BEDROCK_DEFAULT_MODEL;
	if (!model.startsWith('anthropic.')) {
		return createBedrockConverseModels({
			region: opts.region,
			model,
			visionModel: opts.visionModel,
			maxOutputTokens: opts.maxOutputTokens,
		});
	}
	const client = new AnthropicBedrockMantle({
		awsRegion: opts.region,
		// Never pick up a stray bearer token: the task role's credentials are the only way in.
		apiKey: null,
		middleware: [betaRefusalFallbackMiddleware([{ model: opts.fallbackModel ?? BEDROCK_FALLBACK_MODEL }])],
	});
	return createAnthropicModels({
		// The Mantle client serves the same `beta.messages` surface as the first-party client.
		client: client as unknown as Anthropic,
		model,
		fallbacks: 'client',
	});
}

export interface S3BlobsOptions {
	bucket: string;
	region: string;
	prefix?: string;
	client?: S3Client;
}

const HASH = /^[a-f0-9]{64}$/;

export function createS3Blobs(opts: S3BlobsOptions): BlobsPort {
	const s3 = opts.client ?? new S3Client({ region: opts.region });
	const prefix = opts.prefix ?? 'blobs/';
	return {
		async put(bytes, putOpts) {
			const digest = createHash('sha256').update(bytes);
			const hash = digest.copy().digest('hex');
			await s3.send(
				new PutObjectCommand({
					Bucket: opts.bucket,
					Key: `${prefix}${hash}`,
					Body: bytes,
					ContentType: putOpts?.contentType ?? 'application/octet-stream',
					// S3 rejects the upload if the bytes don't match: the key is always the content's hash.
					ChecksumSHA256: digest.digest('base64'),
				}),
			);
			return hash;
		},
		async get(hash) {
			if (!HASH.test(hash)) return null;
			try {
				const res = await s3.send(new GetObjectCommand({ Bucket: opts.bucket, Key: `${prefix}${hash}` }));
				return res.Body ? await res.Body.transformToByteArray() : null;
			} catch (err) {
				if (err instanceof NoSuchKey) return null;
				throw err;
			}
		},
	};
}

export interface KmsSecretsOptions {
	keyId: string;
	region: string;
	client?: KMSClient;
}

/** KMS encrypts each value directly (connection secrets are small); the context must match to decrypt. */
export function createKmsSecrets(opts: KmsSecretsOptions): SecretsPort {
	const kms = opts.client ?? new KMSClient({ region: opts.region });
	const context = (c: EncryptionContext) => ({
		workspace: c.workspaceId,
		environment: c.environment,
		connection: c.connectionId,
		field: c.field,
	});
	return {
		async encrypt(plaintext, c) {
			const res = await kms.send(
				new EncryptCommand({
					KeyId: opts.keyId,
					Plaintext: new TextEncoder().encode(plaintext),
					EncryptionContext: context(c),
				}),
			);
			if (!res.CiphertextBlob) throw new Error('KMS returned no ciphertext.');
			return `kms1.${Buffer.from(res.CiphertextBlob).toString('base64')}`;
		},
		async decrypt(ciphertext, c) {
			if (!ciphertext.startsWith('kms1.')) throw new Error('Unrecognised ciphertext.');
			const res = await kms.send(
				new DecryptCommand({
					KeyId: opts.keyId,
					CiphertextBlob: Buffer.from(ciphertext.slice(5), 'base64'),
					EncryptionContext: context(c),
				}),
			);
			if (!res.Plaintext) throw new Error('KMS returned no plaintext.');
			return new TextDecoder().decode(res.Plaintext);
		},
	};
}

export interface CloudHostConfig {
	region: string;
	blobsBucket: string;
	kmsKeyId: string;
	/** Bedrock model id; leave unset for DeepSeek V3.2. Set to `off` to run without the models port. */
	model?: string;
	/** Multimodal Bedrock Converse model id for image/PDF inputs; leave unset for Amazon Nova Lite. */
	visionModel?: string;
	/** Functions on Lambda (§9.7), when the cell has them. */
	functions?: { roleArn: string; subnetIds: string[]; securityGroupIds: string[] };
	/** The CodeBuild project customer code builds in (§9.8), when the cell has one. */
	buildsProject?: string;
	/** Long-running automations on Fargate (§9.7), when the cell has a runner task. */
	longRuns?: { cluster: string; taskFamily: string; logGroup: string };
	/** Customer site domains (§15.2), when the cell has a sites distribution. */
	sites?: { distributionId: string; connectionGroupId: string; cnameTarget: string };
	/** Email on SES (§11.6.4), when the cell has a verified sending address. */
	mail?: { from: string; configurationSet?: string };
	/** Privacy-preserving platform telemetry (ADR 0002, TELEMETRY.md). */
	telemetry?: { mode: TelemetryMode; endpoint?: string; apiKey?: string };
}

export function cloudHostConfigFromEnv(env: Record<string, string | undefined> = process.env): CloudHostConfig {
	const need = (name: string) => {
		const value = env[name];
		if (!value) throw new Error(`${name} is required on the cloud host.`);
		return value;
	};
	const hasTelemetryEnv = Boolean(
		env.SHARABLE_TELEMETRY || env.DO_NOT_TRACK || env.SHARABLE_TELEMETRY_ENDPOINT || env.SHARABLE_TELEMETRY_API_KEY,
	);
	return {
		region: env.AWS_REGION ?? need('AWS_DEFAULT_REGION'),
		blobsBucket: need('SHARABLE_BLOBS_BUCKET'),
		kmsKeyId: need('SHARABLE_KMS_KEY_ID'),
		...(env.SHARABLE_MODEL ? { model: env.SHARABLE_MODEL } : {}),
		...(env.SHARABLE_VISION_MODEL ? { visionModel: env.SHARABLE_VISION_MODEL } : {}),
		...(env.SHARABLE_BUILDS_PROJECT ? { buildsProject: env.SHARABLE_BUILDS_PROJECT } : {}),
		...(hasTelemetryEnv
			? {
					telemetry: {
						mode: resolveTelemetryModeFromEnv(env, 'cloud'),
						...(env.SHARABLE_TELEMETRY_ENDPOINT ? { endpoint: env.SHARABLE_TELEMETRY_ENDPOINT } : {}),
						...(env.SHARABLE_TELEMETRY_API_KEY ? { apiKey: env.SHARABLE_TELEMETRY_API_KEY } : {}),
					},
				}
			: {}),
		...(env.SHARABLE_MAIL_FROM
			? {
					mail: {
						from: env.SHARABLE_MAIL_FROM,
						...(env.SHARABLE_MAIL_CONFIGURATION_SET ? { configurationSet: env.SHARABLE_MAIL_CONFIGURATION_SET } : {}),
					},
				}
			: {}),
		...(env.SHARABLE_LONG_RUN_TASK_FAMILY
			? {
					longRuns: {
						cluster: need('SHARABLE_LONG_RUN_CLUSTER'),
						taskFamily: env.SHARABLE_LONG_RUN_TASK_FAMILY,
						logGroup: need('SHARABLE_LONG_RUN_LOG_GROUP'),
					},
				}
			: {}),
		...(env.SHARABLE_SITES_DISTRIBUTION_ID
			? {
					sites: {
						distributionId: env.SHARABLE_SITES_DISTRIBUTION_ID,
						connectionGroupId: need('SHARABLE_SITES_CONNECTION_GROUP_ID'),
						cnameTarget: need('SHARABLE_SITES_CNAME_TARGET'),
					},
				}
			: {}),
		...(env.SHARABLE_FUNCTION_ROLE_ARN
			? {
					functions: {
						roleArn: env.SHARABLE_FUNCTION_ROLE_ARN,
						subnetIds: need('SHARABLE_FUNCTION_SUBNETS').split(','),
						securityGroupIds: need('SHARABLE_FUNCTION_SECURITY_GROUP').split(','),
					},
				}
			: {}),
	};
}

/** Cloud events sink until EventBridge is wired: discards events so long-running API tasks never leak memory. */
export function createNoopEvents(): EventsPort {
	return {
		async publish() {},
	};
}

export function createCloudHost(
	config: CloudHostConfig = cloudHostConfigFromEnv(),
	ports: { jobs?: JobsPort } = {},
): Host {
	const models =
		config.model === 'off'
			? undefined
			: createBedrockModels({ region: config.region, model: config.model, visionModel: config.visionModel });
	return {
		name: 'cloud',
		clock: systemClock,
		jobs: ports.jobs ?? createInProcessJobs(),
		blobs: createS3Blobs({ bucket: config.blobsBucket, region: config.region }),
		secrets: createKmsSecrets({ keyId: config.kmsKeyId, region: config.region }),
		events: createNoopEvents(),
		realtime: createInProcessRealtime(),
		telemetry: createCloudTelemetry(config.telemetry ?? { mode: 'operational' }),
		...(config.functions ? { functions: createLambdaFunctions({ region: config.region, ...config.functions }) } : {}),
		...(models ? { models } : {}),
		...(config.sites ? { domains: createCloudFrontDomains(config.sites) } : {}),
		mail: config.mail ? createSesMail({ region: config.region, ...config.mail }) : createOutbox({ log: true }),
		// Long runs use the functions' network: they need functions on too.
		...(config.longRuns && config.functions
			? {
					longRuns: createFargateLongRuns({
						region: config.region,
						...config.longRuns,
						subnetIds: config.functions.subnetIds,
						securityGroupIds: config.functions.securityGroupIds,
						bucket: config.blobsBucket,
					}),
				}
			: {}),
		...(config.buildsProject
			? {
					builds: createCodeBuildBuilds({
						region: config.region,
						project: config.buildsProject,
						bucket: config.blobsBucket,
					}),
				}
			: {}),
	};
}

export { createCodeBuildBuilds, runBuildFromS3 } from './builds.ts';
export { createCloudFrontDomains } from './domains.ts';
export { createLambdaFunctions, zipOne } from './functions.ts';
export { createFargateLongRuns, LONG_RUN_CONTAINER, LONG_RUN_MARKER } from './long-runs.ts';
export { createSesMail, type SesMailConfig } from './mail.ts';
export {
	type CloudTelemetryOptions,
	createCloudTelemetry,
	DEFAULT_CLOUDWATCH_NAMESPACE,
	formatCloudWatchEmf,
	formatRollupCloudWatchEmf,
} from './telemetry.ts';
