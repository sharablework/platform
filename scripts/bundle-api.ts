/**
 * Bundle the API for its container: local workspace packages (`packages/*` and `connectors/*` present in this repo)
 * are compiled into `dist/api`, while third-party and externally published npm packages stay external and are
 * installed by `pnpm deploy` next to the bundle.
 * Usage: `pnpm bundle:api`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const workspaceNames = new Set<string>();
for (const dir of ['packages', 'connectors']) {
	try {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			try {
				const pkg = JSON.parse(readFileSync(join(dir, entry.name, 'package.json'), 'utf8')) as { name?: string };
				if (pkg.name) workspaceNames.add(pkg.name);
			} catch {
				// skip folders without package.json
			}
		}
	} catch {
		// connectors/ may be extracted to a separate repository
	}
}

const isWorkspaceImport = (spec: string): boolean => {
	if (workspaceNames.has(spec)) return true;
	const parts = spec.split('/');
	const pkg = spec.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
	return workspaceNames.has(pkg);
};

await build({
	entryPoints: {
		main: 'packages/api/src/main.ts',
		migrate: 'packages/api/src/migrate-cli.ts',
		'build-runner': 'packages/api/src/build-runner.ts',
		'long-runner': 'packages/api/src/long-runner.ts',
	},
	outdir: 'dist/api',
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node24',
	outExtension: { '.js': '.mjs' },
	sourcemap: 'linked',
	legalComments: 'none',
	logLevel: 'info',
	plugins: [
		{
			name: 'external-third-party',
			setup(b) {
				b.onResolve({ filter: /^[^./]/ }, (args) =>
					isWorkspaceImport(args.path) ? undefined : { path: args.path, external: true },
				);
			},
		},
	],
});
