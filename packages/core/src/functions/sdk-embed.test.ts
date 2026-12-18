import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderSdkModule, SDK_GENERATED } from '../../../../scripts/sdk-embed.ts';

describe('embedded extension SDK', () => {
	it('builds functions against the current SDK (run `pnpm sdk:embed` when this fails)', () => {
		expect(readFileSync(SDK_GENERATED, 'utf8')).toBe(renderSdkModule());
	});
});
