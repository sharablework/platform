import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED, PLUGIN_SKILL, renderGuideModule, SKILL } from '../../../scripts/skill.ts';

describe('app-builder skill', () => {
	it('serves the current skill from get_builder_guide (run `pnpm skill:generate` when this fails)', () => {
		expect(readFileSync(GENERATED, 'utf8')).toBe(renderGuideModule());
	});

	it('keeps plugin/skills/sharable-app-builder/SKILL.md synced with skills/app-builder/SKILL.md (run `pnpm skill:generate` when this fails)', () => {
		expect(readdirSync(PLUGIN_SKILL).sort()).toEqual(['SKILL.md']);
		expect(readFileSync(join(PLUGIN_SKILL, 'SKILL.md'), 'utf8')).toBe(readFileSync(join(SKILL, 'SKILL.md'), 'utf8'));
	});
});
