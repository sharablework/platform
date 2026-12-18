/**
 * Compile all publishable Apache-2.0 `@sharablework/*` packages into clean ESM `.js` + `.d.ts` artifacts under
 * each package's `dist/` directory, in strict topological order.
 *
 * Usage:
 *   pnpm build:packages                      # build all 10 publishable packages (SDKs, CLI, connectors)
 *   pnpm build:packages --only sdks          # build only SDKs + CLI
 *   pnpm build:packages --only connectors    # build only connectors/*
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const ROOT = resolve(import.meta.dirname, '..');
const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

export interface PublishablePackage {
	dir: string;
	group: 'sdks' | 'connectors';
	/** Workspace package paths to resolve against their built `dist/` declarations during emit. */
	workspaceDeps?: Record<string, string>;
}

/** Ordered topologically so every dependency's `dist/*.d.ts` exists before its dependents compile. */
export const PUBLISHABLE_PACKAGES: PublishablePackage[] = [
	{ dir: 'packages/expressions', group: 'sdks' },
	{
		dir: 'packages/metadata',
		group: 'sdks',
		workspaceDeps: {
			'@sharablework/expressions': 'packages/expressions/dist/index.d.ts',
		},
	},
	{
		dir: 'packages/connector-sdk',
		group: 'sdks',
		workspaceDeps: {
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
	{ dir: 'packages/extension-sdk', group: 'sdks' },
	{ dir: 'packages/cli', group: 'sdks' },
	{
		dir: 'connectors/salesforce',
		group: 'connectors',
		workspaceDeps: {
			'@sharablework/connector-sdk': 'packages/connector-sdk/dist/index.d.ts',
			'@sharablework/connector-sdk/*': 'packages/connector-sdk/dist/*.d.ts',
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
	{
		dir: 'connectors/google-sheets',
		group: 'connectors',
		workspaceDeps: {
			'@sharablework/connector-sdk': 'packages/connector-sdk/dist/index.d.ts',
			'@sharablework/connector-sdk/*': 'packages/connector-sdk/dist/*.d.ts',
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
	{
		dir: 'connectors/airtable',
		group: 'connectors',
		workspaceDeps: {
			'@sharablework/connector-sdk': 'packages/connector-sdk/dist/index.d.ts',
			'@sharablework/connector-sdk/*': 'packages/connector-sdk/dist/*.d.ts',
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
	{
		dir: 'connectors/snowflake',
		group: 'connectors',
		workspaceDeps: {
			'@sharablework/connector-sdk': 'packages/connector-sdk/dist/index.d.ts',
			'@sharablework/connector-sdk/*': 'packages/connector-sdk/dist/*.d.ts',
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
	{
		dir: 'connectors/supabase',
		group: 'connectors',
		workspaceDeps: {
			'@sharablework/connector-sdk': 'packages/connector-sdk/dist/index.d.ts',
			'@sharablework/connector-sdk/*': 'packages/connector-sdk/dist/*.d.ts',
			'@sharablework/metadata': 'packages/metadata/dist/index.d.ts',
		},
	},
];

interface PkgJson {
	name: string;
	version: string;
	publishConfig?: {
		exports?: Record<string, { types?: string; import?: string } | string>;
		bin?: Record<string, string>;
	};
}

function buildOne(spec: PublishablePackage): void {
	const pkgDir = join(ROOT, spec.dir);
	if (!existsSync(join(pkgDir, 'package.json'))) return;
	const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as PkgJson;
	const distDir = join(pkgDir, 'dist');
	rmSync(distDir, { recursive: true, force: true });

	const paths: Record<string, string[]> = {};
	for (const [dep, rel] of Object.entries(spec.workspaceDeps ?? {})) {
		paths[dep] = [join(ROOT, rel)];
	}

	const tmpConfig = join(pkgDir, '.tsconfig.build.json');
	const config = {
		extends: join(ROOT, 'tsconfig.base.json'),
		compilerOptions: {
			noEmit: false,
			allowImportingTsExtensions: false,
			rewriteRelativeImportExtensions: true,
			rootDir: './src',
			outDir: './dist',
			declaration: true,
			declarationMap: true,
			sourceMap: true,
			...(Object.keys(paths).length ? { paths } : {}),
		},
		include: ['src/**/*.ts'],
		exclude: ['src/**/*.test.ts', 'src/scripts/**'],
	};

	writeFileSync(tmpConfig, `${JSON.stringify(config, null, '\t')}\n`);
	try {
		execFileSync(process.execPath, [TSC, '-p', tmpConfig], { stdio: 'inherit', cwd: pkgDir });
	} finally {
		rmSync(tmpConfig, { force: true });
	}

	// Mark CLI binaries executable and verify every published export/bin exists in dist/.
	for (const binPath of Object.values(pkg.publishConfig?.bin ?? {})) {
		const abs = join(pkgDir, binPath);
		if (!existsSync(abs)) throw new Error(`${pkg.name}: missing built bin ${binPath}`);
		chmodSync(abs, 0o755);
	}
	for (const [subpath, target] of Object.entries(pkg.publishConfig?.exports ?? {})) {
		const files = typeof target === 'string' ? [target] : [target.import, target.types].filter(Boolean);
		for (const f of files as string[]) {
			if (!existsSync(join(pkgDir, f))) {
				throw new Error(`${pkg.name}: missing built export '${subpath}' → ${f}`);
			}
		}
	}
	console.log(`✓ built ${pkg.name}@${pkg.version} (${spec.dir}/dist)`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
	const { values } = parseArgs({
		options: {
			only: { type: 'string', default: 'all' },
		},
	});
	const only = values.only;
	if (!['all', 'sdks', 'connectors'].includes(only)) {
		throw new Error(`Invalid --only '${only}'. Expected all, sdks, or connectors.`);
	}
	// When building connectors alone, SDK dist/ declarations must exist first.
	const toBuild =
		only === 'sdks' ? PUBLISHABLE_PACKAGES.filter((p) => p.group === 'sdks') : PUBLISHABLE_PACKAGES;
	for (const pkg of toBuild) buildOne(pkg);
}
