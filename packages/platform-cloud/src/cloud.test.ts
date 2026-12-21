import { createHash } from 'node:crypto';
import { DecryptCommand, EncryptCommand, type KMSClient } from '@aws-sdk/client-kms';
import { GetObjectCommand, NoSuchKey, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { databaseConfigFromEnv } from '@sharablework/database';
import { describe, expect, it } from 'vitest';
import { cloudHostConfigFromEnv, createCloudHost, createKmsSecrets, createS3Blobs } from './index.ts';

/** A fake S3 that keeps objects in memory and checks the SHA-256 checksum the way S3 does. */
function fakeS3() {
	const objects = new Map<string, { body: Uint8Array; contentType?: string }>();
	const client = {
		async send(command: unknown) {
			if (command instanceof PutObjectCommand) {
				const { Key, Body, ContentType, ChecksumSHA256 } = command.input;
				const body = Body as Uint8Array;
				const actual = createHash('sha256').update(body).digest('base64');
				if (actual !== ChecksumSHA256) throw new Error('BadDigest');
				objects.set(Key as string, { body, contentType: ContentType });
				return {};
			}
			if (command instanceof GetObjectCommand) {
				const o = objects.get(command.input.Key as string);
				if (!o) throw new NoSuchKey({ message: 'The specified key does not exist.', $metadata: {} });
				return { Body: { transformToByteArray: async () => o.body } };
			}
			throw new Error('unexpected command');
		},
	};
	return { objects, client: client as unknown as S3Client };
}

/** A fake KMS that "encrypts" by tagging the bytes with the encryption context, so a wrong context fails. */
function fakeKms() {
	const client = {
		async send(command: unknown) {
			if (command instanceof EncryptCommand) {
				const ctx = JSON.stringify(command.input.EncryptionContext);
				const plain = Buffer.from(command.input.Plaintext as Uint8Array).toString('utf8');
				return { CiphertextBlob: new TextEncoder().encode(JSON.stringify({ ctx, plain })) };
			}
			if (command instanceof DecryptCommand) {
				const { ctx, plain } = JSON.parse(Buffer.from(command.input.CiphertextBlob as Uint8Array).toString('utf8'));
				if (ctx !== JSON.stringify(command.input.EncryptionContext)) throw new Error('InvalidCiphertextException');
				return { Plaintext: new TextEncoder().encode(plain) };
			}
			throw new Error('unexpected command');
		},
	};
	return client as unknown as KMSClient;
}

describe('S3 blobs', () => {
	it('stores content under its hash and reads it back', async () => {
		const s3 = fakeS3();
		const blobs = createS3Blobs({ bucket: 'b', region: 'us-east-1', client: s3.client });
		const bytes = new TextEncoder().encode('name,amount\nAcme,10\n');
		const hash = await blobs.put(bytes, { contentType: 'text/csv' });
		expect(hash).toBe(createHash('sha256').update(bytes).digest('hex'));
		expect(s3.objects.get(`blobs/${hash}`)?.contentType).toBe('text/csv');
		expect(await blobs.get(hash)).toEqual(bytes);
	});

	it('returns null for unknown or malformed hashes', async () => {
		const blobs = createS3Blobs({ bucket: 'b', region: 'us-east-1', client: fakeS3().client });
		expect(await blobs.get('a'.repeat(64))).toBeNull();
		expect(await blobs.get('../etc/passwd')).toBeNull();
	});
});

describe('KMS secrets', () => {
	const context = { workspaceId: 'ws1', environment: 'production', connectionId: 'c1', field: 'token' };

	it('round-trips with the same encryption context', async () => {
		const secrets = createKmsSecrets({ keyId: 'k', region: 'us-east-1', client: fakeKms() });
		const ciphertext = await secrets.encrypt('s3cret', context);
		expect(ciphertext.startsWith('kms1.')).toBe(true);
		expect(await secrets.decrypt(ciphertext, context)).toBe('s3cret');
	});

	it('refuses a ciphertext moved to another workspace', async () => {
		const secrets = createKmsSecrets({ keyId: 'k', region: 'us-east-1', client: fakeKms() });
		const ciphertext = await secrets.encrypt('s3cret', context);
		await expect(secrets.decrypt(ciphertext, { ...context, workspaceId: 'ws2' })).rejects.toThrow();
	});
});

describe('configuration from the environment', () => {
	it('names the missing setting on the cloud host', () => {
		expect(() => cloudHostConfigFromEnv({ AWS_REGION: 'us-east-1' })).toThrow(/SHARABLE_BLOBS_BUCKET/);
		expect(
			cloudHostConfigFromEnv({ AWS_REGION: 'us-east-1', SHARABLE_BLOBS_BUCKET: 'b', SHARABLE_KMS_KEY_ID: 'k' }),
		).toEqual({ region: 'us-east-1', blobsBucket: 'b', kmsKeyId: 'k' });
	});

	it('builds database URLs from the parts ECS injects, escaping passwords', () => {
		const config = databaseConfigFromEnv({
			SHARABLE_DB_HOST: 'db.cluster.example',
			SHARABLE_DB_PORT: '5432',
			SHARABLE_DB_NAME: 'sharable',
			SHARABLE_DB_OWNER_USER: 'sharable_owner',
			SHARABLE_DB_OWNER_PASSWORD: 'p@ss:w/rd%#',
			SHARABLE_APP_DB_PASSWORD: 'app-secret',
			SHARABLE_DB_SSLMODE: 'verify-full',
		});
		const owner = new URL(config.ownerUrl);
		expect(owner.hostname).toBe('db.cluster.example');
		expect(decodeURIComponent(owner.username)).toBe('sharable_owner');
		expect(decodeURIComponent(owner.password)).toBe('p@ss:w/rd%#');
		expect(owner.searchParams.get('sslmode')).toBe('verify-full');
		const app = new URL(config.appUrl);
		expect(decodeURIComponent(app.username)).toBe('sharable_app');
		expect(decodeURIComponent(app.password)).toBe('app-secret');
		expect(app.searchParams.get('sslmode')).toBe('verify-full');
	});

	it('keeps the local default without cloud settings', () => {
		expect(databaseConfigFromEnv({}).ownerUrl).toBe('postgres://sharable:sharable@localhost:54329/sharable');
	});
});

describe('cloud host events port', () => {
	it('discards events without accumulating them in memory', async () => {
		const host = createCloudHost({ region: 'us-east-2', blobsBucket: 'b', kmsKeyId: 'k', model: 'off' });
		await host.events.publish({
			type: 'record.created',
			workspaceId: 'ws',
			at: new Date().toISOString(),
			data: { id: '1' },
		});
		expect('events' in host.events).toBe(false);
	});
});
