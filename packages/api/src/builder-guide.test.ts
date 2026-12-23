import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED, PLUGIN_SKILL, renderGuideModule } from '../../../scripts/skill.ts';

describe('app-builder skill', () => {
	it('serves the current skill from get_builder_guide (run `pnpm skill:generate` when this fails)', () => {
		expect(readFileSync(GENERATED, 'utf8')).toBe(renderGuideModule());
	});

	it('keeps plugin/skills/sharable-app-builder/SKILL.md lean and delegating to get_builder_guide', () => {
		expect(readdirSync(PLUGIN_SKILL).sort()).toEqual(['SKILL.md']);
		const pluginSkill = readFileSync(join(PLUGIN_SKILL, 'SKILL.md'), 'utf8');
		expect(pluginSkill).toContain('name: sharable-app-builder');
		expect(pluginSkill).toContain('get_builder_guide');
		// Guard against words/syntax that trigger Claude Directory community-plugin text policy refusals.
		expect(pluginSkill).not.toMatch(/\b(install|npm|pnpm|curl|wget|bash|typescript|http|pass|token|secret)\b/i);
		expect(pluginSkill).not.toMatch(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
	});
});
