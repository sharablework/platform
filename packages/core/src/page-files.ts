/**
 * Images for pages (§7.3 `image` blocks): builders upload PNG, JPEG, GIF or WebP (checked by their bytes, not their
 * name; no SVG, which can carry script); the bytes go to the blob store by content hash, and the hash is registered
 * as a page image. Only registered hashes are served, to anyone who can open a page that shows them: page images are
 * public content, like the page's text.
 */
import type { Db } from '@sharablework/database';
import { canBuild, type Principal, ProblemError } from '@sharablework/metadata';
import type { BlobsPort } from '@sharablework/platform';

const MAX_BYTES = 5 * 1024 * 1024;

/** The image type, from the file's first bytes. */
export function imageType(bytes: Uint8Array): string | undefined {
	const b = (i: number) => bytes[i];
	if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
	if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
	if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) return 'image/gif';
	if (
		b(0) === 0x52 &&
		b(1) === 0x49 &&
		b(2) === 0x46 &&
		b(3) === 0x46 &&
		b(8) === 0x57 &&
		b(9) === 0x45 &&
		b(10) === 0x42 &&
		b(11) === 0x50
	)
		return 'image/webp';
	return undefined;
}

export class PageFilesService {
	constructor(
		private readonly db: Db,
		private readonly blobs: BlobsPort,
	) {}

	async upload(p: Principal, bytes: Uint8Array, name: string): Promise<{ file: string; contentType: string }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can add images.');
		if (bytes.byteLength > MAX_BYTES) throw new ProblemError('validation', 'Images can be up to 5 MB.');
		const contentType = imageType(bytes);
		if (!contentType) throw new ProblemError('validation', 'Use a PNG, JPEG, GIF or WebP image.');
		const hash = await this.blobs.put(bytes, { contentType });
		await this.db.writeAs(p).run((tx) =>
			tx
				.insertInto('page_files')
				.values({
					workspace_id: p.workspaceId,
					hash,
					content_type: contentType,
					name: name.slice(0, 200),
					size: bytes.byteLength,
					created_by: p.memberId ?? 'system',
				})
				.onConflict((oc) => oc.columns(['workspace_id', 'hash']).doNothing())
				.execute(),
		);
		return { file: hash, contentType };
	}

	/** A registered page image of a workspace (by id or slug), or undefined. */
	async read(workspaceRef: string, hash: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined> {
		if (!/^[a-f0-9]{64}$/.test(hash)) return undefined;
		const row = await this.db.systemRead('page-file').run((tx) =>
			tx
				.selectFrom('page_files')
				.innerJoin('workspaces', 'workspaces.id', 'page_files.workspace_id')
				.select(['page_files.content_type'])
				.where((eb) => eb.or([eb('workspaces.id', '=', workspaceRef), eb('workspaces.slug', '=', workspaceRef)]))
				.where('page_files.hash', '=', hash)
				.executeTakeFirst(),
		);
		if (!row) return undefined;
		const bytes = await this.blobs.get(hash);
		return bytes ? { bytes, contentType: row.content_type } : undefined;
	}
}
