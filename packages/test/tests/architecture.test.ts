/**
 * Low-code architecture invariants (spec §1.3, §3.1, §3.3, §11.3, §18, D37):
 *
 * 1. One data plane (§11.3): only `database` and `core/records` touch `records` / `record_history`.
 * 2. Runtime / UI kit isolation (D37): `runtime` and `ui` never import Mantine (`@mantine/*`), so published apps
 *    stay on the Sharable UI kit and within the 250 KB first-view budget.
 * 3. Core / host purity (§3.1): `core` never imports cloud/local host adapters, HTTP routers, job queues, or concrete
 *    vendor connectors — only `@sharablework/platform` ports and `@sharablework/connector-sdk` contracts.
 * 4. Browser-safe shared contracts (§3.3): `metadata` (except CLI scripts) and `expressions` never import `node:*`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const DATA_PLANE_ALLOWED = ['packages/database/', 'packages/core/src/records/', 'packages/test/'];
const RECORD_TABLE_PATTERN =
	/(selectFrom|insertInto|updateTable|deleteFrom)\(\s*['"](records|record_history)['"]|\b(from|into|update)\s+(records|record_history)\b/;
const MANTINE_IMPORT_PATTERN = /from\s+['"]@mantine\//;
const CORE_FORBIDDEN_IMPORT_PATTERN =
	/from\s+['"](@aws-sdk\/|pg-boss|hono(\/|['"])|@sharablework\/platform-(cloud|local)|@sharablework\/connector-(?!sdk\b))/;
const NODE_BUILTIN_IMPORT_PATTERN = /from\s+['"]node:/;

function* sourceFiles(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) yield* sourceFiles(path);
		else if (/\.(ts|tsx)$/.test(name)) yield path;
	}
}

function scan(dirs: string[], pattern: RegExp, exclude: (rel: string) => boolean = () => false): string[] {
	const offenders: string[] = [];
	for (const top of dirs) {
		const dir = join(ROOT, top);
		try {
			statSync(dir);
		} catch {
			continue;
		}
		for (const file of sourceFiles(dir)) {
			const rel = relative(ROOT, file);
			if (exclude(rel)) continue;
			if (pattern.test(readFileSync(file, 'utf8'))) offenders.push(rel);
		}
	}
	return offenders;
}

describe('architecture', () => {
	it('keeps record tables behind the data plane', () => {
		const offenders = scan(['packages'], RECORD_TABLE_PATTERN, (rel) =>
			DATA_PLANE_ALLOWED.some((a) => rel.startsWith(a)),
		);
		expect(offenders).toEqual([]);
	});

	it('keeps Mantine out of the App Runtime, Renderer, and Sharable UI kit (D37)', () => {
		const offenders = scan(
			['packages/runtime/src', 'packages/renderer/src', 'packages/ui/src'],
			MANTINE_IMPORT_PATTERN,
		);
		expect(offenders).toEqual([]);
	});

	it('keeps core free of host adapters, web frameworks, and concrete vendor connectors (§3.1)', () => {
		const offenders = scan(['packages/core/src'], CORE_FORBIDDEN_IMPORT_PATTERN);
		expect(offenders).toEqual([]);
	});

	it('keeps metadata, expressions, and renderer browser-safe without node:* imports (§3.3)', () => {
		const offenders = scan(
			['packages/metadata/src', 'packages/expressions/src', 'packages/renderer/src'],
			NODE_BUILTIN_IMPORT_PATTERN,
			(rel) =>
				rel.startsWith('packages/metadata/src/scripts/') || rel.endsWith('.test.ts') || rel.endsWith('.test.tsx'),
		);
		expect(offenders).toEqual([]);
	});
});
