/**
 * Client-side photo optimizer for mobile & AI vision intake:
 * - Converts non-vision-native formats (iPhone HEIC/HEIF, AVIF, BMP) to JPEG using the browser's native decoder.
 * - Downscales oversized camera photos (> 2048px on the long edge or > 1.5 MB) to crisp 2048px JPEG (~250–600 KB),
 *   so 12 MB phone photos upload fast on cellular and fit comfortably within the 5 MB AI vision cap.
 * - Leaves animated GIFs, SVGs, PDFs, and already-compact JPEG/PNG/WebP images untouched.
 */

export const IMAGE_MAX_EDGE = 2048;
export const IMAGE_RECOMPRESS_THRESHOLD = 1.5 * 1024 * 1024;
export const IMAGE_JPEG_QUALITY = 0.85;

export function isHeicFile(file: Pick<File, 'type' | 'name'>): boolean {
	const mime = file.type.toLowerCase();
	return mime === 'image/heic' || mime === 'image/heif' || /\.(heic|heif)$/i.test(file.name);
}

export function needsVisionFormatConversion(file: Pick<File, 'type' | 'name'>): boolean {
	const mime = file.type.toLowerCase();
	return isHeicFile(file) || mime === 'image/avif' || mime === 'image/bmp' || /\.(avif|bmp)$/i.test(file.name);
}

export function isOptimizableImage(file: Pick<File, 'type' | 'name'>): boolean {
	const mime = file.type.toLowerCase();
	if (mime === 'image/gif' || mime === 'image/svg+xml' || /\.(gif|svg)$/i.test(file.name)) return false;
	if (/^image\/(jpeg|jpg|png|webp|avif|bmp|heic|heif)$/i.test(mime)) return true;
	return /\.(jpe?g|png|webp|avif|bmp|heic|heif)$/i.test(file.name);
}

export function computeTargetDimensions(
	width: number,
	height: number,
	maxEdge = IMAGE_MAX_EDGE,
): { width: number; height: number; resized: boolean } {
	if (width <= 0 || height <= 0 || Math.max(width, height) <= maxEdge) {
		return { width, height, resized: false };
	}
	const scale = maxEdge / Math.max(width, height);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
		resized: true,
	};
}

export function toJpegFileName(name: string): string {
	const trimmed = name.trim() || 'photo';
	return /\.[^.]+$/.test(trimmed) ? trimmed.replace(/\.[^.]+$/, '.jpg') : `${trimmed}.jpg`;
}

interface DecodedSource {
	source: CanvasImageSource;
	width: number;
	height: number;
	release: () => void;
}

async function decodeImage(file: File): Promise<DecodedSource | null> {
	if (typeof createImageBitmap === 'function') {
		try {
			const bitmap = await createImageBitmap(file);
			return {
				source: bitmap,
				width: bitmap.width,
				height: bitmap.height,
				release: () => bitmap.close(),
			};
		} catch {
			// Fall through to HTMLImageElement fallback.
		}
	}
	if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
		return null;
	}
	const url = URL.createObjectURL(file);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error('decode failed'));
			el.src = url;
		});
		return {
			source: img,
			width: img.naturalWidth || img.width,
			height: img.naturalHeight || img.height,
			release: () => URL.revokeObjectURL(url),
		};
	} catch {
		URL.revokeObjectURL(url);
		return null;
	}
}

async function renderToJpegBlob(
	decoded: DecodedSource,
	width: number,
	height: number,
	quality: number,
): Promise<Blob | null> {
	if (typeof OffscreenCanvas !== 'undefined') {
		try {
			const canvas = new OffscreenCanvas(width, height);
			const ctx = canvas.getContext('2d');
			if (ctx) {
				ctx.fillStyle = 'white';
				ctx.fillRect(0, 0, width, height);
				ctx.drawImage(decoded.source, 0, 0, width, height);
				return await canvas.convertToBlob({ type: 'image/jpeg', quality });
			}
		} catch {
			// Fall through to DOM canvas.
		}
	}
	if (typeof document === 'undefined') return null;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) return null;
	ctx.fillStyle = 'white';
	ctx.fillRect(0, 0, width, height);
	ctx.drawImage(decoded.source, 0, 0, width, height);
	return new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality));
}

export async function prepareImageForUpload(
	file: File,
	opts: { maxEdge?: number; thresholdBytes?: number; quality?: number } = {},
): Promise<File> {
	if (!isOptimizableImage(file)) return file;
	const maxEdge = opts.maxEdge ?? IMAGE_MAX_EDGE;
	const thresholdBytes = opts.thresholdBytes ?? IMAGE_RECOMPRESS_THRESHOLD;
	const quality = opts.quality ?? IMAGE_JPEG_QUALITY;
	const mustConvert = needsVisionFormatConversion(file);
	if (!mustConvert && file.size <= thresholdBytes) return file;

	let decoded: DecodedSource | null = null;
	try {
		decoded = await decodeImage(file);
		if (!decoded || decoded.width <= 0 || decoded.height <= 0) return file;
		const target = computeTargetDimensions(decoded.width, decoded.height, maxEdge);
		const blob = await renderToJpegBlob(decoded, target.width, target.height, quality);
		if (!blob) return file;
		if (!mustConvert && !target.resized && blob.size >= file.size) return file;
		return new File([blob], toJpegFileName(file.name), {
			type: 'image/jpeg',
			lastModified: file.lastModified,
		});
	} catch {
		return file;
	} finally {
		decoded?.release();
	}
}
