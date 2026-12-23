/**
 * Lazy-loaded rich field controls & detail viewers (`file`, `richText`, `json`): split from `FieldEditor` and
 * `FieldValue` so the first-view list bundle stays under 250 KB gzipped (§7.9.8).
 */
import type { ResolvedField } from '@sharablework/metadata';
import {
	Button,
	Dialog,
	DialogContent,
	type FileItem,
	FileUpload,
	formatBytes,
	isPdfFile,
	isPreviewableImage,
	JsonEditor,
	JsonViewer,
	MarkdownContent,
	RichTextEditor,
} from '@sharablework/ui';
import { IconDownload, IconEye, IconFile, IconFileTypePdf, IconPhoto } from '@tabler/icons-react';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { prepareImageForUpload } from './image-prepare.ts';

export function asFileItem(value: unknown): FileItem | null {
	if (!value || typeof value !== 'object') return null;
	const v = value as Record<string, unknown>;
	if (typeof v.id !== 'string' || typeof v.name !== 'string') return null;
	return {
		id: v.id,
		name: v.name,
		size: typeof v.size === 'number' ? v.size : 0,
		mime: typeof v.mime === 'string' ? v.mime : 'application/octet-stream',
	};
}

export function recordFileUrl(base: string, id: string, previewAs?: string): string {
	const url = `${base}/_files/${encodeURIComponent(id)}`;
	return previewAs ? `${url}?as=${encodeURIComponent(previewAs)}` : url;
}

export function FileFieldEditor({
	field,
	value,
	onChange,
	onDone,
	disabled,
	invalid,
	id,
	describedBy,
}: {
	field: ResolvedField;
	value: unknown;
	onChange: (v: unknown) => void;
	onDone?: (how: 'picked' | 'blur') => void;
	disabled?: boolean;
	invalid?: boolean;
	id?: string;
	describedBy?: string;
}) {
	const env = useRuntimeEnv();
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<string>();
	const [previewOpen, setPreviewOpen] = useState(false);

	const item = asFileItem(value);
	const fileUrl = item ? recordFileUrl(env.source.base, item.id) : undefined;

	const handleUpload = async (file: File) => {
		setUploading(true);
		setUploadError(undefined);
		try {
			const form = new FormData();
			form.append('file', file);
			const res = await fetch(`${env.source.base}/_files`, {
				method: 'POST',
				credentials: 'include',
				headers: env.source.as ? { 'sharable-preview-as': env.source.as } : undefined,
				body: form,
			});
			const data = (await res.json().catch(() => ({}))) as FileItem & { detail?: string; title?: string };
			if (!res.ok) throw new Error(data.detail ?? data.title ?? "Couldn't upload file.");
			onChange({ id: data.id, name: data.name, size: data.size, mime: data.mime });
			onDone?.('picked');
		} catch (e) {
			const msg = e instanceof Error ? e.message : "Couldn't upload file.";
			setUploadError(msg);
			throw e;
		} finally {
			setUploading(false);
		}
	};

	return (
		<>
			<FileUpload
				id={id}
				describedBy={describedBy}
				invalid={invalid}
				disabled={disabled}
				value={item}
				fileUrl={fileUrl}
				accept={field.constraints.accept}
				capture={field.constraints.capture}
				maxSize={field.constraints.maxSize}
				prepareFile={prepareImageForUpload}
				uploading={uploading}
				error={uploadError}
				onUpload={handleUpload}
				onRemove={() => {
					onChange(null);
					onDone?.('picked');
				}}
				onPreview={item && fileUrl ? () => setPreviewOpen(true) : undefined}
			/>
			{item && fileUrl && (
				<FilePreviewDialog item={item} url={fileUrl} open={previewOpen} onOpenChange={setPreviewOpen} />
			)}
		</>
	);
}

export function FileFieldDetail({ value }: { value: unknown }) {
	const env = useRuntimeEnv();
	const [previewOpen, setPreviewOpen] = useState(false);
	const item = asFileItem(value);
	if (!item) return null;
	const url = recordFileUrl(env.source.base, item.id);
	const isImg = isPreviewableImage(item.mime, item.name);
	const isPdf = isPdfFile(item.mime, item.name);

	return (
		<>
			<div className="inline-flex max-w-full items-center gap-2.5 rounded-control border border-line bg-subtle/40 px-2.5 py-1.5">
				{isImg ? (
					<button
						type="button"
						onClick={(e) => {
							e.stopPropagation();
							setPreviewOpen(true);
						}}
						className="size-10 shrink-0 overflow-hidden rounded border border-line bg-surface"
						aria-label={`Preview ${item.name}`}
					>
						<img src={url} alt={item.name} className="size-full object-cover" loading="lazy" />
					</button>
				) : (
					<span className="flex size-8 shrink-0 items-center justify-center rounded bg-surface text-muted">
						{isPdf ? (
							<IconFileTypePdf className="size-4" />
						) : isImg ? (
							<IconPhoto className="size-4" />
						) : (
							<IconFile className="size-4" />
						)}
					</span>
				)}
				<div className="min-w-0">
					<div className="truncate text-sm font-medium text-fg">{item.name}</div>
					{item.size > 0 && <div className="text-xs text-muted">{formatBytes(item.size)}</div>}
				</div>
				<div className="flex shrink-0 items-center gap-0.5 pl-1">
					{(isImg || isPdf) && (
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label={`Preview ${item.name}`}
							onClick={(e) => {
								e.stopPropagation();
								setPreviewOpen(true);
							}}
						>
							<IconEye className="size-3.5" />
						</Button>
					)}
					<Button asChild variant="ghost" size="icon-sm" aria-label={`Download ${item.name}`}>
						<a href={`${url}?download=1`} download={item.name} onClick={(e) => e.stopPropagation()}>
							<IconDownload className="size-3.5" />
						</a>
					</Button>
				</div>
			</div>
			<FilePreviewDialog item={item} url={url} open={previewOpen} onOpenChange={setPreviewOpen} />
		</>
	);
}

function FilePreviewDialog({
	item,
	url,
	open,
	onOpenChange,
}: {
	item: FileItem;
	url: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const isImg = isPreviewableImage(item.mime, item.name);
	const isPdf = isPdfFile(item.mime, item.name);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent title={item.name} description={item.size > 0 ? formatBytes(item.size) : undefined} size="lg">
				<div className="flex flex-col gap-3">
					{isImg && (
						<div className="flex max-h-[65vh] items-center justify-center overflow-auto rounded-control border border-line bg-subtle/40 p-2">
							<img src={url} alt={item.name} className="max-h-[60vh] max-w-full rounded object-contain" />
						</div>
					)}
					{isPdf && (
						<iframe
							src={url}
							title={item.name}
							className="h-[65vh] w-full rounded-control border border-line bg-surface"
						/>
					)}
					<div className="flex justify-end">
						<Button asChild variant="secondary" size="sm">
							<a href={`${url}?download=1`} download={item.name}>
								<IconDownload className="size-4" />
								Download
							</a>
						</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function RichTextFieldEditor({
	value,
	onChange,
	id,
	describedBy,
	invalid,
	disabled,
	autoFocus,
	rows,
	inline,
	onDone,
	onKeyDown,
}: {
	value: string;
	onChange: (next: string | null) => void;
	id?: string;
	describedBy?: string;
	invalid?: boolean;
	disabled?: boolean;
	autoFocus?: boolean;
	rows?: number;
	inline?: boolean;
	onDone?: (how: 'enter' | 'escape' | 'blur') => void;
	onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);

	return (
		<div className="flex flex-col gap-2">
			<RichTextEditor
				id={id}
				describedBy={describedBy}
				invalid={invalid}
				disabled={disabled}
				autoFocus={autoFocus}
				rows={rows}
				value={draft}
				onChange={(v) => {
					setDraft(v);
					onChange(v === '' ? null : v);
				}}
				onKeyDown={(e) => {
					if (inline) {
						if (e.key === 'Escape') {
							e.preventDefault();
							onDone?.('escape');
							return;
						}
						if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
							e.preventDefault();
							onDone?.('enter');
							return;
						}
					}
					onKeyDown?.(e);
				}}
			/>
			{inline && (
				<div className="flex items-center justify-end gap-1.5">
					<Button type="button" variant="ghost" size="sm" onClick={() => onDone?.('escape')}>
						Cancel
					</Button>
					<Button type="button" variant="primary" size="sm" onClick={() => onDone?.('enter')}>
						Save
					</Button>
				</div>
			)}
		</div>
	);
}

export function RichTextFieldDetail({ text }: { text: string }) {
	return <MarkdownContent text={text} size="sm" />;
}

export function JsonFieldEditor({
	value,
	onChange,
	id,
	describedBy,
	invalid,
	disabled,
	autoFocus,
	inline,
	onDone,
	onKeyDown,
}: {
	value: unknown;
	onChange: (next: unknown) => void;
	id?: string;
	describedBy?: string;
	invalid?: boolean;
	disabled?: boolean;
	autoFocus?: boolean;
	inline?: boolean;
	onDone?: (how: 'enter' | 'escape' | 'blur') => void;
	onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
	const [draft, setDraft] = useState<unknown>(value);
	useEffect(() => setDraft(value), [value]);

	return (
		<div className="flex flex-col gap-2">
			<JsonEditor
				id={id}
				describedBy={describedBy}
				invalid={invalid}
				disabled={disabled}
				autoFocus={autoFocus}
				value={draft}
				onChange={(next) => {
					setDraft(next);
					onChange(next);
				}}
				onKeyDown={(e) => {
					if (inline) {
						if (e.key === 'Escape') {
							e.preventDefault();
							onDone?.('escape');
							return;
						}
						if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
							e.preventDefault();
							onDone?.('enter');
							return;
						}
					}
					onKeyDown?.(e);
				}}
			/>
			{inline && (
				<div className="flex items-center justify-end gap-1.5">
					<Button type="button" variant="ghost" size="sm" onClick={() => onDone?.('escape')}>
						Cancel
					</Button>
					<Button type="button" variant="primary" size="sm" onClick={() => onDone?.('enter')}>
						Save
					</Button>
				</div>
			)}
		</div>
	);
}

export function JsonFieldDetail({ value }: { value: unknown }) {
	return <JsonViewer value={value} />;
}
