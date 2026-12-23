/**
 * Governed file attachments for `file` fields on records: uploaded files are stored by content hash in `BlobsPort`,
 * registered in `record_files` scoped to `(workspace_id, app_id)` with RLS, and served only to principals admitted
 * to that app. Raster images and PDFs are byte-sniffed before being marked safe for inline preview; active web
 * formats (HTML, SVG, JS) are always forced to download as `attachment` with sandbox CSP headers.
 */
import type { Db } from '@sharablework/database';
import { newId, ProblemError } from '@sharablework/metadata';
import type { BlobsPort } from '@sharablework/platform';
import { audit } from './audit.ts';
import { effectiveAudience } from './governance.ts';
import { imageType } from './page-files.ts';
import { admitted, isAppBuilder, listCounts } from './records/access.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';

export const MAX_RECORD_FILE_BYTES = 25 * 1024 * 1024;

export interface UploadedRecordFile {
	id: string;
	name: string;
	size: number;
	mime: string;
}

export interface StoredRecordFile {
	id: string;
	name: string;
	size: number;
	mime: string;
	bytes: Uint8Array;
	inlineSafe: boolean;
}

const INLINE_SAFE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

function isPdf(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 5 &&
		bytes[0] === 0x25 && // %
		bytes[1] === 0x50 && // P
		bytes[2] === 0x44 && // D
		bytes[3] === 0x46 && // F
		bytes[4] === 0x2d // -
	);
}

/** Detect safe MIME from bytes first, then fall back to a sanitized declared MIME (never inline-serving HTML/SVG). */
export function resolveRecordFileMime(bytes: Uint8Array, declared?: string): { mime: string; inlineSafe: boolean } {
	const img = imageType(bytes);
	if (img) return { mime: img, inlineSafe: true };
	if (isPdf(bytes)) return { mime: 'application/pdf', inlineSafe: true };
	const clean = (declared ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
	const valid = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(clean);
	if (!valid) return { mime: 'application/octet-stream', inlineSafe: false };
	// Never trust a declared inline-safe MIME when magic bytes did not match.
	if (INLINE_SAFE_MIMES.has(clean)) return { mime: 'application/octet-stream', inlineSafe: false };
	return { mime: clean, inlineSafe: false };
}

function sanitizeFileName(raw: string): string {
	const base = raw
		.replace(/^.*[/\\]/, '')
		// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control chars from uploaded filenames
		.replace(/[\x00-\x1f\x7f"]/g, '')
		.trim();
	return (base || 'file').slice(0, 200);
}

export class RecordFilesService {
	constructor(
		private readonly db: Db,
		private readonly blobs: BlobsPort,
		private readonly records: RecordsService,
	) {}

	private async loadApp(p: RecordPrincipal, appRef: string, draft: boolean) {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await this.records.snapshot(tx, p, { app: appRef, draft })).withPolicies(tx, p.workspaceId);
			const app = snap.requireApp(appRef);
			if (draft && !isAppBuilder(p, app))
				throw new ProblemError('forbidden', 'Only builders of this app can access preview files.');
			const surface = p.apiKey ? 'api' : 'ui';
			if (!admitted(p, app, effectiveAudience(snap, app, surface), listCounts(app))) {
				if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to continue.');
				throw new ProblemError('forbidden', 'This app is not shared with you.');
			}
			return { app };
		});
	}

	async upload(
		p: RecordPrincipal,
		appRef: string,
		bytes: Uint8Array,
		opts: { name: string; mime?: string; draft?: boolean },
	): Promise<UploadedRecordFile> {
		if (bytes.byteLength === 0) throw new ProblemError('validation', 'The uploaded file is empty.');
		if (bytes.byteLength > MAX_RECORD_FILE_BYTES) throw new ProblemError('validation', 'Files can be up to 25 MB.');
		const { app } = await this.loadApp(p, appRef, Boolean(opts.draft));
		const name = sanitizeFileName(opts.name);
		const { mime } = resolveRecordFileMime(bytes, opts.mime);
		const hash = await this.blobs.put(bytes, { contentType: mime });
		const id = newId('fil');
		const actor = p.memberId ?? p.externalUserId ?? 'public';
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('record_files')
				.values({
					workspace_id: p.workspaceId,
					id,
					app_id: app.id,
					hash,
					name,
					size: bytes.byteLength,
					mime,
					created_by: actor,
				})
				.execute();
			await audit(tx, p, {
				action: 'recordFile.upload',
				targetKind: 'app',
				targetId: app.id,
				detail: { fileId: id, name, size: bytes.byteLength, mime },
			});
		});
		return { id, name, size: bytes.byteLength, mime };
	}

	/** Read a record file strictly scoped to `(workspaceId, appId)` for governed server-side workflows & functions. */
	async readForAppId(workspaceId: string, appId: string, fileId: string): Promise<StoredRecordFile | undefined> {
		if (!/^fil_[a-z0-9]+$/.test(fileId)) return undefined;
		const row = await this.db
			.systemRead('record-file-fn')
			.run((tx) =>
				tx
					.selectFrom('record_files')
					.select(['id', 'hash', 'name', 'size', 'mime'])
					.where('workspace_id', '=', workspaceId)
					.where('app_id', '=', appId)
					.where('id', '=', fileId)
					.executeTakeFirst(),
			);
		if (!row) return undefined;
		const bytes = await this.blobs.get(row.hash);
		if (!bytes) return undefined;
		const { mime, inlineSafe } = resolveRecordFileMime(bytes, row.mime);
		return { id: row.id, name: row.name, size: row.size, mime, bytes, inlineSafe };
	}

	async read(
		p: RecordPrincipal,
		appRef: string,
		fileId: string,
		opts: { draft?: boolean } = {},
	): Promise<StoredRecordFile | undefined> {
		if (!/^fil_[a-z0-9]+$/.test(fileId)) return undefined;
		const { app } = await this.loadApp(p, appRef, Boolean(opts.draft));
		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('record_files')
					.select(['id', 'hash', 'name', 'size', 'mime'])
					.where('workspace_id', '=', p.workspaceId)
					.where('app_id', '=', app.id)
					.where('id', '=', fileId)
					.executeTakeFirst(),
			);
		if (!row) return undefined;
		const bytes = await this.blobs.get(row.hash);
		if (!bytes) return undefined;
		const { mime, inlineSafe } = resolveRecordFileMime(bytes, row.mime);
		return { id: row.id, name: row.name, size: row.size, mime, bytes, inlineSafe };
	}
}
