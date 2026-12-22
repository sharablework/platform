/**
 * Functions on AWS Lambda (§9.7): one Lambda function per function and environment, one published version per
 * distinct bundle (its hash is the version's description), invoked by exact version. Every function shares an
 * execution role with no AWS permissions beyond logs and VPC networking, runs in private subnets whose security
 * group reaches only the data API, and gets no environment variables: the data token arrives in the payload.
 */
import { crc32 } from 'node:zlib';
import {
	CreateFunctionCommand,
	DeleteFunctionCommand,
	GetFunctionCommand,
	InvokeCommand,
	type InvokeCommandOutput,
	LambdaClient,
	ListVersionsByFunctionCommand,
	PublishVersionCommand,
	ResourceNotFoundException,
	UpdateFunctionCodeCommand,
	UpdateFunctionConfigurationCommand,
	waitUntilFunctionActiveV2,
	waitUntilFunctionUpdatedV2,
} from '@aws-sdk/client-lambda';
import { type FunctionBundle, FunctionNotDeployedError, type FunctionsPort } from '@sharablework/platform';

export interface LambdaFunctionsOptions {
	region: string;
	/** The shared execution role (logs and VPC networking only). */
	roleArn: string;
	subnetIds: string[];
	securityGroupIds: string[];
}

/** A zip with one stored (uncompressed) file: all Lambda needs for a bundle. */
export function zipOne(name: string, content: string): Uint8Array {
	const data = Buffer.from(content, 'utf8');
	const fileName = Buffer.from(name, 'utf8');
	const crc = crc32(data) >>> 0;
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(20, 4);
	local.writeUInt16LE(0, 6);
	local.writeUInt16LE(0, 8); // stored
	local.writeUInt32LE(0x00210000, 10); // 1980-01-01 00:00: reproducible
	local.writeUInt32LE(crc, 14);
	local.writeUInt32LE(data.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(fileName.length, 26);
	local.writeUInt16LE(0, 28);
	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt16LE(20, 4);
	central.writeUInt16LE(20, 6);
	central.writeUInt16LE(0, 8);
	central.writeUInt16LE(0, 10);
	central.writeUInt32LE(0x00210000, 12);
	central.writeUInt32LE(crc, 16);
	central.writeUInt32LE(data.length, 20);
	central.writeUInt32LE(data.length, 24);
	central.writeUInt16LE(fileName.length, 28);
	central.writeUInt32LE(0, 30);
	central.writeUInt32LE(0, 34);
	central.writeUInt32LE((0o100644 * 0x10000) >>> 0, 38); // regular file, rw-r--r--
	central.writeUInt32LE(0, 42);
	const centralOffset = local.length + fileName.length + data.length;
	const centralSize = central.length + fileName.length;
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(centralSize, 12);
	end.writeUInt32LE(centralOffset, 16);
	return Buffer.concat([local, fileName, data, central, fileName, end]);
}

export function createLambdaFunctions(opts: LambdaFunctionsOptions): FunctionsPort {
	const lambda = new LambdaClient({ region: opts.region });
	const waiter = { client: lambda, maxWaitTime: 300 };
	const versionFor = async (name: string, hash: string) => {
		let marker: string | undefined;
		do {
			const page = await lambda.send(new ListVersionsByFunctionCommand({ FunctionName: name, Marker: marker }));
			const hit = page.Versions?.find((v) => v.Version !== '$LATEST' && v.Description === hash);
			if (hit?.Version) return hit.Version;
			marker = page.NextMarker;
		} while (marker);
		return undefined;
	};
	return {
		async deploy(b: FunctionBundle) {
			const zip = zipOne('index.js', b.code);
			let exists = true;
			try {
				await lambda.send(new GetFunctionCommand({ FunctionName: b.name }));
			} catch (e) {
				if (!(e instanceof ResourceNotFoundException)) throw e;
				exists = false;
			}
			if (!exists) {
				const created = await lambda.send(
					new CreateFunctionCommand({
						FunctionName: b.name,
						Role: opts.roleArn,
						Runtime: 'nodejs22.x',
						Architectures: ['arm64'],
						Handler: 'index.handler',
						Code: { ZipFile: zip },
						MemorySize: b.memoryMb,
						Timeout: b.timeoutSeconds,
						VpcConfig: { SubnetIds: opts.subnetIds, SecurityGroupIds: opts.securityGroupIds },
						Publish: true,
						Description: b.hash,
						Tags: { 'sharable:kind': 'function' },
					}),
				);
				await waitUntilFunctionActiveV2(waiter, { FunctionName: b.name, Qualifier: created.Version });
				return `${b.name}:${created.Version}`;
			}
			const existing = await versionFor(b.name, b.hash);
			if (existing) return `${b.name}:${existing}`;
			await lambda.send(new UpdateFunctionCodeCommand({ FunctionName: b.name, ZipFile: zip }));
			await waitUntilFunctionUpdatedV2(waiter, { FunctionName: b.name });
			await lambda.send(
				new UpdateFunctionConfigurationCommand({
					FunctionName: b.name,
					MemorySize: b.memoryMb,
					Timeout: b.timeoutSeconds,
				}),
			);
			await waitUntilFunctionUpdatedV2(waiter, { FunctionName: b.name });
			const published = await lambda.send(new PublishVersionCommand({ FunctionName: b.name, Description: b.hash }));
			await waitUntilFunctionActiveV2(waiter, { FunctionName: b.name, Qualifier: published.Version });
			return `${b.name}:${published.Version}`;
		},
		async invoke(ref, payload) {
			const at = ref.lastIndexOf(':');
			let r: InvokeCommandOutput;
			try {
				r = await lambda.send(
					new InvokeCommand({
						FunctionName: ref.slice(0, at),
						Qualifier: ref.slice(at + 1),
						Payload: Buffer.from(JSON.stringify(payload)),
					}),
				);
			} catch (e) {
				if (e instanceof ResourceNotFoundException) throw new FunctionNotDeployedError(ref);
				throw e;
			}
			const text = r.Payload ? Buffer.from(r.Payload).toString('utf8') : '';
			if (r.FunctionError) {
				let message = text;
				try {
					message = JSON.parse(text).errorMessage ?? text;
				} catch {
					// keep the text
				}
				throw new Error(/Task timed out/.test(message) ? 'The function took too long and was stopped.' : message);
			}
			return text ? JSON.parse(text) : null;
		},
		async remove(ref, name) {
			const at = ref.lastIndexOf(':');
			const fnName = name ?? (at > 0 ? ref.slice(0, at) : ref);
			if (!fnName) return;
			try {
				await lambda.send(new DeleteFunctionCommand({ FunctionName: fnName }));
			} catch (e) {
				if (!(e instanceof ResourceNotFoundException)) throw e;
			}
		},
	};
}
