#!/usr/bin/env node
/** `sharable <command>`: run with Node 24+ (TypeScript runs directly). */
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Api, apps, CliError, deleteApp, loadCredentials, login, planDeleteApp, publish, pull, push } from './index.ts';

const HELP = `sharable <command>

  login [--url URL] [--email EMAIL]   Sign in (stores a token in ~/.config/sharable)
  apps                                List the apps you can open
  pull <app> [--dir DIR] [--version N] Write the app's files (draft, or a version)
  push [--dir DIR]                    Send local edits to the app's draft
  publish <app> [--note TEXT]         Publish the draft as a new version
  delete <app> [--dry-run] [--keep-table NAME] [--yes]
                                      Permanently delete an app (keeping shared tables)
  mcp                                 Print how to connect Claude Code to the Builder MCP
  token                               Print your token (for MCP clients)`;

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			url: { type: 'string' },
			email: { type: 'string' },
			dir: { type: 'string' },
			version: { type: 'string' },
			note: { type: 'string' },
			'dry-run': { type: 'boolean' },
			yes: { type: 'boolean' },
			'keep-table': { type: 'string', multiple: true },
		},
	});
	const [cmd, arg] = positionals;
	switch (cmd) {
		case 'login': {
			const rl = createInterface({ input: process.stdin, output: process.stdout });
			const url = values.url ?? process.env.SHARABLE_URL ?? 'http://localhost:4000';
			const email = values.email ?? process.env.SHARABLE_EMAIL ?? (await rl.question('Email: '));
			const password = process.env.SHARABLE_PASSWORD ?? (await rl.question('Password: '));
			rl.close();
			await login(url, email, password);
			console.log(`Signed in to ${url}.`);
			return;
		}
		case 'apps':
			for (const a of await apps(new Api(await loadCredentials()))) console.log(`${a.slug}\t${a.name}`);
			return;
		case 'pull': {
			if (!arg) throw new CliError('Which app? `sharable pull <app>`');
			const dir = values.dir ?? arg;
			const r = await pull(new Api(await loadCredentials()), arg, dir, {
				version: values.version ? Number(values.version) : undefined,
			});
			console.log(
				`Pulled ${arg}${r.version ? ` version ${r.version}` : ' (draft)'} into ${dir}: ${r.written} files${r.removed ? `, ${r.removed} removed` : ''}.`,
			);
			return;
		}
		case 'push': {
			const r = await push(new Api(await loadCredentials()), values.dir ?? '.');
			if (!r.changed.length && !r.errors.length) console.log('Nothing to push: the draft already matches.');
			for (const c of r.changed) console.log(`${c.created ? 'added' : 'changed'}  ${c.kind} ${c.name}`);
			for (const e of r.errors) console.log(`error    ${e.path}: ${e.message}`);
			if (r.errors.length) process.exitCode = 1;
			return;
		}
		case 'publish': {
			if (!arg) throw new CliError('Which app? `sharable publish <app>`');
			const r = await publish(new Api(await loadCredentials()), arg, values.note);
			console.log(`Published ${arg} version ${r.version.number}.`);
			for (const i of r.impact) console.log(`  ${i.summary}`);
			return;
		}
		case 'delete': {
			if (!arg) throw new CliError('Which app? `sharable delete <app>`');
			const api = new Api(await loadCredentials());
			const keepTables = values['keep-table'] ?? [];
			const plan = await planDeleteApp(api, arg, { keepTables });
			console.log(`Delete plan for ${plan.app.name} (${plan.app.slug}):`);
			if (plan.willDelete.tables.length) {
				console.log('  Tables to delete:');
				for (const t of plan.willDelete.tables)
					console.log(`    - ${t.name} (${t.label}, ${t.recordCount} active records)`);
			}
			if (plan.willDelete.assets.length)
				console.log(`  Other exclusive definitions to delete: ${plan.willDelete.assets.length}`);
			if (plan.willDelete.customDomains.length)
				console.log(`  Custom domains to detach: ${plan.willDelete.customDomains.join(', ')}`);
			if (plan.willKeep.length) {
				console.log('  Shared / referenced assets that will be kept:');
				for (const k of plan.willKeep) console.log(`    - ${k.kind}:${k.name} (${k.reasons.join('; ')})`);
			}
			if (plan.blockers.length) {
				console.log('  Blockers:');
				for (const b of plan.blockers) console.log(`    ! ${b.message}`);
				process.exitCode = 1;
				return;
			}
			if (values['dry-run']) return;
			if (!values.yes) {
				const rl = createInterface({ input: process.stdin, output: process.stdout });
				const typed = await rl.question(`Type '${plan.app.slug}' to permanently delete this app: `);
				rl.close();
				if (typed.trim() !== plan.app.slug) throw new CliError('Deletion cancelled.');
			}
			await deleteApp(api, arg, { confirm: plan.app.slug, keepTables });
			console.log(`Deleted ${plan.app.name} (${plan.app.slug}).`);
			return;
		}
		case 'token':
			console.log((await loadCredentials()).token);
			return;
		case 'mcp': {
			const c = await loadCredentials();
			console.log(
				`claude mcp add --transport http sharable ${c.url}/mcp/builder --header "Authorization: Bearer ${c.token}"`,
			);
			return;
		}
		default:
			console.log(HELP);
	}
}

main().catch((e) => {
	console.error(e instanceof CliError ? e.message : e);
	process.exitCode = 1;
});
