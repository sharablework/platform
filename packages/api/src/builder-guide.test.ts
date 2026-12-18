import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GENERATED, renderGuideModule } from '../../../scripts/skill.ts';

describe('app-builder skill', () => {
	it('serves the current skill from get_builder_guide (run `pnpm skill:generate` when this fails)', () => {
		expect(readFileSync(GENERATED, 'utf8')).toBe(renderGuideModule());
	});
});
