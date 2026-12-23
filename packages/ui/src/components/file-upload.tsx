/**
 * File attachment uploader & card: drag-and-drop or browse, client-side accept & maxSize checks, image thumbnail
 * preview, download link, and replace/remove actions.
 */
import { IconDownload, IconEye, IconFile, IconFileTypePdf, IconPhoto, IconUpload, IconX } from '@tabler/icons-react';
import { type DragEvent, useRef, useState } from 'react';
import { cn } from '../cn.ts';
import { Button } from './button.tsx';
import { Spinner } from './display.tsx';

export interface FileItem {
	id: string;
	name: string;
	size: number;
	mime: string;
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isPreviewableImage(mime?: string, name?: string): boolean {
	if (mime && /^image\/(png|jpeg|gif|webp|avif)$/i.test(mime)) return true;
	return Boolean(name && /\.(png|jpe?g|gif|webp|avif)$/i.test(name));
}

export function isPdfFile(mime?: string, name?: string): boolean {
	return mime === 'application/pdf' || Boolean(name && /\.pdf$/i.test(name));
}

function matchesAccept(file: File, accept?: string[]): boolean {
	if (!accept?.length) return true;
	const mime = file.type.toLowerCase();
	const name = file.name.toLowerCase();
	return accept.some((rule) => {
		const r = rule.trim().toLowerCase();
		if (!r) return true;
		if (r.startsWith('.')) return name.endsWith(r);
		if (r.endsWith('/*')) return mime.startsWith(r.slice(0, -1));
		return mime === r;
	});
}

export interface FileUploadProps {
	value: FileItem | null;
	onUpload: (file: File) => Promise<void>;
	onRemove?: () => void;
	/** URL to display an image thumbnail or download the current file. */
	fileUrl?: string;
	onPreview?: () => void;
	accept?: string[];
	maxSize?: number;
	uploading?: boolean;
	error?: string;
	disabled?: boolean;
	invalid?: boolean;
	id?: string;
	describedBy?: string;
	className?: string;
}

export function FileUpload({
	value,
	onUpload,
	onRemove,
	fileUrl,
	onPreview,
	accept,
	maxSize,
	uploading,
	error,
	disabled,
	invalid,
	id,
	describedBy,
	className,
}: FileUploadProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [dragOver, setDragOver] = useState(false);
	const [localError, setLocalError] = useState<string>();

	const handleFile = async (file: File | undefined) => {
		if (!file || disabled || uploading) return;
		setLocalError(undefined);
		if (!matchesAccept(file, accept)) {
			setLocalError(`Allowed file types: ${accept?.join(', ')}`);
			return;
		}
		if (maxSize && file.size > maxSize) {
			setLocalError(`File exceeds the ${formatBytes(maxSize)} limit.`);
			return;
		}
		try {
			await onUpload(file);
		} catch (e) {
			setLocalError(e instanceof Error ? e.message : "Couldn't upload file.");
		}
	};

	const onDrop = (e: DragEvent<HTMLElement>) => {
		e.preventDefault();
		setDragOver(false);
		void handleFile(e.dataTransfer.files?.[0]);
	};

	const shownError = localError ?? error;
	const acceptAttr = accept?.join(',');
	const isImg = value ? isPreviewableImage(value.mime, value.name) : false;
	const isPdf = value ? isPdfFile(value.mime, value.name) : false;

	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			<input
				ref={inputRef}
				id={id}
				type="file"
				accept={acceptAttr}
				disabled={disabled || uploading}
				aria-invalid={Boolean(invalid || shownError) || undefined}
				aria-describedby={describedBy}
				className="sr-only"
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = '';
					void handleFile(file);
				}}
			/>

			{value ? (
				// biome-ignore lint/a11y/noStaticElementInteractions: drop target for replacing an uploaded file
				<div
					onDragOver={(e) => {
						if (!disabled) {
							e.preventDefault();
							setDragOver(true);
						}
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={onDrop}
					className={cn(
						'flex items-center gap-3 rounded-control border border-line bg-surface p-2.5 transition-colors',
						dragOver && 'border-ring bg-soft/40',
						(invalid || shownError) && 'border-danger',
					)}
				>
					{isImg && fileUrl ? (
						<button
							type="button"
							onClick={onPreview}
							disabled={!onPreview}
							className="size-11 shrink-0 overflow-hidden rounded-[calc(var(--ui-radius-control)-2px)] border border-line bg-subtle"
						>
							<img src={fileUrl} alt={value.name} className="size-full object-cover" />
						</button>
					) : (
						<span className="flex size-10 shrink-0 items-center justify-center rounded-[calc(var(--ui-radius-control)-2px)] bg-subtle text-muted">
							{isPdf ? (
								<IconFileTypePdf className="size-5" />
							) : isImg ? (
								<IconPhoto className="size-5" />
							) : (
								<IconFile className="size-5" />
							)}
						</span>
					)}
					<div className="min-w-0 flex-1">
						<div className="truncate text-sm font-medium text-fg">{value.name}</div>
						<div className="text-xs text-muted">
							{formatBytes(value.size)}
							{value.mime && value.mime !== 'application/octet-stream' ? ` · ${value.mime}` : ''}
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-1">
						{onPreview && (isImg || isPdf) && (
							<Button type="button" variant="ghost" size="icon-sm" aria-label="Preview file" onClick={onPreview}>
								<IconEye className="size-4" />
							</Button>
						)}
						{fileUrl && (
							<Button asChild variant="ghost" size="icon-sm" aria-label="Download file">
								<a href={`${fileUrl}${fileUrl.includes('?') ? '&' : '?'}download=1`} download={value.name}>
									<IconDownload className="size-4" />
								</a>
							</Button>
						)}
						{!disabled && (
							<Button
								type="button"
								variant="secondary"
								size="sm"
								loading={uploading}
								onClick={() => inputRef.current?.click()}
							>
								Replace
							</Button>
						)}
						{!disabled && onRemove && (
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label="Remove file"
								disabled={uploading}
								onClick={onRemove}
							>
								<IconX className="size-4" />
							</Button>
						)}
					</div>
				</div>
			) : (
				<button
					type="button"
					disabled={disabled || uploading}
					onDragOver={(e) => {
						if (!disabled) {
							e.preventDefault();
							setDragOver(true);
						}
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={onDrop}
					onClick={() => inputRef.current?.click()}
					className={cn(
						'flex w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-control border border-dashed border-input bg-subtle/40 px-4 py-5 text-center transition-colors hover:border-line-strong hover:bg-subtle/70 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60',
						dragOver && 'border-ring bg-soft/50',
						(invalid || shownError) && 'border-danger',
					)}
				>
					{uploading ? (
						<Spinner className="size-5 text-accent" />
					) : (
						<IconUpload className="size-5 text-muted" aria-hidden />
					)}
					<div className="text-sm font-medium text-fg">
						{uploading ? 'Uploading…' : 'Drop a file here, or click to browse'}
					</div>
					{(accept?.length || maxSize) && (
						<div className="text-xs text-muted">
							{[accept?.length ? accept.join(', ') : null, maxSize ? `Up to ${formatBytes(maxSize)}` : null]
								.filter(Boolean)
								.join(' · ')}
						</div>
					)}
				</button>
			)}

			{shownError && <p className="text-xs font-medium text-danger-text">{shownError}</p>}
		</div>
	);
}
