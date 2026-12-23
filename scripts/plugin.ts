/**
 * Build "Sharable for Claude" (§10.8): a Claude plugin bundling the Builder MCP (OAuth, no token to copy), the
 * app-builder skill and the `/sharable:new`, `/sharable:upgrade` and `/sharable:explain` prompts, inside a local
 * marketplace:
 *
 *   pnpm plugin:build [--url https://app.sharable.work]
 *   claude plugin marketplace add ./dist/marketplace && claude plugin install sharable@sharable
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from './skill.ts';

export function buildPlugin(url: string, out = join(ROOT, 'dist', 'marketplace')): string {
	const plugin = join(out, 'sharable');
	rmSync(out, { recursive: true, force: true });
	mkdirSync(plugin, { recursive: true });
	cpSync(join(ROOT, 'plugin'), plugin, { recursive: true });
	rmSync(join(plugin, 'skills', 'sharable-app-builder'), { recursive: true, force: true });
	mkdirSync(join(plugin, 'skills', 'sharable-app-builder'), { recursive: true });
	cpSync(join(ROOT, 'skills', 'app-builder', 'SKILL.md'), join(plugin, 'skills', 'sharable-app-builder', 'SKILL.md'));
	const mcp = { mcpServers: { sharable: { type: 'http', url: `${url.replace(/\/$/, '')}/mcp/builder` } } };
	writeFileSync(join(plugin, '.mcp.json'), `${JSON.stringify(mcp, null, '\t')}\n`);
	mkdirSync(join(out, '.claude-plugin'), { recursive: true });
	const marketplace = {
		name: 'sharable',
		owner: { name: 'Sharable' },
		metadata: { description: 'Sharable for Claude: build and publish governed business apps from a conversation.' },
		plugins: [{ name: 'sharable', source: './sharable', description: 'Build, share and publish governed business apps with Sharable.' }],
	};
	writeFileSync(join(out, '.claude-plugin', 'marketplace.json'), `${JSON.stringify(marketplace, null, '\t')}\n`);
	return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
	const { values } = parseArgs({ options: { url: { type: 'string' } } });
	const out = buildPlugin(values.url ?? process.env.SHARABLE_URL ?? 'http://localhost:4000');
	console.log(`Wrote ${out}`);
}
