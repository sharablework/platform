import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED, PLUGIN_SKILL, renderGuideModule, SKILL } from '../../../scripts/skill.ts';

function readTree(dir: string, prefix = ''): Record<string, string> {
	const files: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(files, readTree(full, rel));
		else files[rel] = readFileSync(full, 'utf8');
	}
	return files;
}

describe('app-builder skill', () => {
	it('serves the current skill from get_builder_guide (run `pnpm skill:generate` when this fails)', () => {
		expect(readFileSync(GENERATED, 'utf8')).toBe(renderGuideModule());
	});

	it('keeps plugin/skills/sharable-app-builder synced with skills/app-builder (run `pnpm skill:generate` when this fails)', () => {
		expect(readTree(PLUGIN_SKILL)).toEqual(readTree(SKILL));
	});
});
