/**
 * The styling rule (§7.6): outside the UI kit, colours come only from the theme. No hex, rgb or oklch literals in the
 * runtime's code, and no arbitrary colour values in its class names; inline styles may only point at theme variables.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((f) => {
		const p = join(dir, f);
		return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.endsWith('.test.ts') ? [p] : [];
	});
}

describe('colours in the runtime come from the theme (§7.6)', () => {
	const root = new URL('.', import.meta.url).pathname;
	for (const file of files(root))
		it(file.slice(root.length), () => {
			const src = readFileSync(file, 'utf8');
			const literals = [...src.matchAll(/#[0-9a-fA-F]{3,8}\b(?![\w-]*\()|\brgba?\(\s*\d|\boklch\(\s*[\d.]/g)]
				.map((m) => m[0])
				// `#` also starts ids in selectors and anchors; only colour-shaped ones count.
				.filter((m) => !/^#(main|root)$/.test(m));
			const arbitrary = [
				...src.matchAll(
					/\b(?:bg|text|border|ring|outline|fill|stroke|from|to|via|shadow|decoration)-\[(?:#|rgb|oklch|hsl)/g,
				),
			].map((m) => m[0]);
			expect([...literals, ...arbitrary]).toEqual([]);
		});
});
