import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('sharable bin', () => {
	it('runs under plain Node (type stripping only), as people run it', () => {
		const out = execFileSync(process.execPath, [join(import.meta.dirname, 'bin.ts')], { encoding: 'utf8' });
		expect(out).toContain('sharable <command>');
	});
});
