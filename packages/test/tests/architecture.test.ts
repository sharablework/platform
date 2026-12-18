/**
 * Architecture rules (§11.3): only `database` and `core/records` touch the record tables, so every read and write
 * of customer data passes through the data plane's access checks. A new module that queries them fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const ALLOWED = ['packages/database/', 'packages/core/src/records/', 'packages/test/'];
const PATTERN =
	/(selectFrom|insertInto|updateTable|deleteFrom)\(\s*['"](records|record_history)['"]|\b(from|into|update)\s+(records|record_history)\b/;

function* sourceFiles(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name.startsWith('.')) continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) yield* sourceFiles(path);
		else if (/\.(ts|tsx)$/.test(name)) yield path;
	}
}

describe('architecture', () => {
	it('keeps record tables behind the data plane', () => {
		const offenders: string[] = [];
		for (const top of ['packages', 'connectors']) {
			let dir: string;
			try {
				dir = join(ROOT, top);
				statSync(dir);
			} catch {
				continue;
			}
			for (const file of sourceFiles(dir)) {
				const rel = relative(ROOT, file);
				if (ALLOWED.some((a) => rel.startsWith(a))) continue;
				if (PATTERN.test(readFileSync(file, 'utf8'))) offenders.push(rel);
			}
		}
		expect(offenders).toEqual([]);
	});
});
