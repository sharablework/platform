/**
 * The first-view budget (§7.9.8): the JavaScript a shared app loads before it shows (the page's entry, the shared-app
 * entry and everything they import statically), gzipped, must stay within 250 KB. Run after `vite build`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET = 250 * 1024;
const dir = new URL('../dist/assets/', import.meta.url).pathname;
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const index = /assets\/(index-[^"]+\.js)/.exec(html)?.[1];
const entry = readdirSync(dir).find((f) => /^app-entry-.*\.js$/.test(f));
if (!index || !entry) throw new Error('Build the web app first (no index or app entry in dist).');

const seen = new Set();
const visit = (f) => {
	if (seen.has(f)) return;
	seen.add(f);
	const src = readFileSync(join(dir, f), 'utf8');
	// Static imports only: `import … from "./x.js"` and `import "./x.js"`; never `import("./x.js")`.
	for (const m of src.matchAll(/\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']\.\/([^"']+\.js)["']/g)) visit(m[1]);
};
visit(index);
visit(entry);
let total = 0;
for (const f of seen) total += gzipSync(readFileSync(join(dir, f))).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`First view of a shared app: ${kb(total)} of ${kb(BUDGET)} (${seen.size} files)`);
if (total > BUDGET) {
	console.error('Over budget: load more of the runtime on demand (§7.9.8).');
	process.exit(1);
}
