import { describe, expect, it } from 'vitest';
import {
	computeTargetDimensions,
	isHeicFile,
	isOptimizableImage,
	needsVisionFormatConversion,
	prepareImageForUpload,
	toJpegFileName,
} from './image-prepare.ts';

describe('client-side image preparation for upload', () => {
	it('classifies HEIC, optimizable images, and non-optimizable files accurately', () => {
		expect(isHeicFile({ type: 'image/heic', name: 'IMG_001.HEIC' })).toBe(true);
		expect(isHeicFile({ type: '', name: 'photo.heif' })).toBe(true);
		expect(isHeicFile({ type: 'image/jpeg', name: 'photo.jpg' })).toBe(false);

		expect(needsVisionFormatConversion({ type: 'image/heic', name: 'a.heic' })).toBe(true);
		expect(needsVisionFormatConversion({ type: 'image/avif', name: 'a.avif' })).toBe(true);
		expect(needsVisionFormatConversion({ type: 'image/jpeg', name: 'a.jpg' })).toBe(false);

		expect(isOptimizableImage({ type: 'image/jpeg', name: 'a.jpg' })).toBe(true);
		expect(isOptimizableImage({ type: 'image/png', name: 'a.png' })).toBe(true);
		expect(isOptimizableImage({ type: 'image/heic', name: 'a.heic' })).toBe(true);
		expect(isOptimizableImage({ type: 'image/gif', name: 'anim.gif' })).toBe(false);
		expect(isOptimizableImage({ type: 'image/svg+xml', name: 'logo.svg' })).toBe(false);
		expect(isOptimizableImage({ type: 'application/pdf', name: 'invoice.pdf' })).toBe(false);
	});

	it('scales oversized landscape and portrait dimensions proportionally to maxEdge', () => {
		expect(computeTargetDimensions(4000, 3000, 2048)).toEqual({ width: 2048, height: 1536, resized: true });
		expect(computeTargetDimensions(3000, 4000, 2048)).toEqual({ width: 1536, height: 2048, resized: true });
		expect(computeTargetDimensions(1200, 800, 2048)).toEqual({ width: 1200, height: 800, resized: false });
	});

	it('normalizes output filename extension to .jpg', () => {
		expect(toJpegFileName('IMG_1234.HEIC')).toBe('IMG_1234.jpg');
		expect(toJpegFileName('receipt.png')).toBe('receipt.jpg');
		expect(toJpegFileName('camera-shot')).toBe('camera-shot.jpg');
	});

	it('passes through non-images and already-compact JPEGs untouched, and degrades gracefully without DOM canvas', async () => {
		const pdf = new File([new Uint8Array([1, 2, 3])], 'doc.pdf', { type: 'application/pdf' });
		expect(await prepareImageForUpload(pdf)).toBe(pdf);

		const smallJpg = new File([new Uint8Array(1024)], 'small.jpg', { type: 'image/jpeg' });
		expect(await prepareImageForUpload(smallJpg)).toBe(smallJpg);

		// In Node (no createImageBitmap / DOM Image), a large HEIC returns the original file without throwing.
		const heic = new File([new Uint8Array(2048)], 'IMG.HEIC', { type: 'image/heic' });
		expect(await prepareImageForUpload(heic)).toBe(heic);
	});
});
