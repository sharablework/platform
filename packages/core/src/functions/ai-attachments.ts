/**
 * Shared governed loader for multimodal AI attachments (`file` fields → `ModelContentPart[]`).
 * Enforces strict attachment count (≤ 4), byte size caps (≤ 5 MB image, ≤ 10 MB PDF), and verified MIME types.
 */
import { ProblemError } from '@sharablework/metadata';
import type { ModelContentPart } from '@sharablework/platform';
import type { StoredRecordFile } from '../record-files.ts';

export const MAX_AI_ATTACHMENTS = 4;
export const MAX_AI_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AI_PDF_BYTES = 10 * 1024 * 1024;

const VISION_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

export interface FileReader {
	readForAppId(workspaceId: string, appId: string, fileId: string): Promise<StoredRecordFile | undefined>;
}

/** Extract a `fil_…` id from either a `FileValue` (`{ id, name, size, mime }`) or a raw string id. */
export function extractFileId(raw: unknown): string | undefined {
	if (typeof raw === 'string' && /^fil_[a-z0-9]+$/.test(raw.trim())) return raw.trim();
	if (raw && typeof raw === 'object' && 'id' in (raw as object)) {
		const id = (raw as { id: unknown }).id;
		if (typeof id === 'string' && /^fil_[a-z0-9]+$/.test(id.trim())) return id.trim();
	}
	return undefined;
}

/** Load and validate up to 4 record files into multimodal `ModelContentPart`s for `ModelsPort.generate`. */
export async function loadAiAttachments(
	reader: FileReader | undefined,
	workspaceId: string,
	appId: string,
	fileIds: string[],
): Promise<ModelContentPart[]> {
	if (!fileIds.length) return [];
	if (!reader) throw new ProblemError('unavailable', 'File storage is not configured on this server.');
	if (fileIds.length > MAX_AI_ATTACHMENTS) {
		throw new ProblemError('validation', `At most ${MAX_AI_ATTACHMENTS} attachments can be sent in one AI call.`);
	}
	const parts: ModelContentPart[] = [];
	for (const id of fileIds) {
		const f = await reader.readForAppId(workspaceId, appId, id);
		if (!f) throw new ProblemError('notFound', `Attachment '${id}' was not found in this app.`);
		if (VISION_IMAGE_MIMES.has(f.mime)) {
			if (f.bytes.byteLength > MAX_AI_IMAGE_BYTES) {
				throw new ProblemError('validation', `Image '${f.name}' exceeds the 5 MB AI vision limit.`);
			}
			parts.push({
				type: 'image',
				mime: f.mime as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
				bytes: f.bytes,
			});
		} else if (f.mime === 'application/pdf') {
			if (f.bytes.byteLength > MAX_AI_PDF_BYTES) {
				throw new ProblemError('validation', `PDF '${f.name}' exceeds the 10 MB AI document limit.`);
			}
			parts.push({
				type: 'document',
				mime: 'application/pdf',
				name: f.name,
				bytes: f.bytes,
			});
		} else {
			throw new ProblemError(
				'validation',
				`Attachment '${f.name}' (${f.mime}) is not supported for AI vision. Use JPEG, PNG, GIF, WebP or PDF.`,
			);
		}
	}
	return parts;
}
