/**
 * App packages (§8.2, §8.6): export an app's draft or a version as files, and import edited files back into the
 * draft as change-log entries from the CLI. Shared copies are read-only; only the app and its own definitions
 * change on import.
 */
import type { Db } from '@sharablework/database';
import {
	type AppDef,
	type DefinitionKind,
	fromPackage,
	GENERATED_PACKAGE_FILES,
	type Origin,
	type PackageFiles,
	type Principal,
	ProblemError,
	toPackage,
	validationProblem,
} from '@sharablework/metadata';
import type { DefinitionsService } from './definitions.ts';
import { effectiveAudience, type TransparencyReport, transparencyMarkdown, transparencyReport } from './governance.ts';
import { appGraph } from './graph.ts';
import { admitted, isAppBuilder } from './records/access.ts';
import { Snapshot } from './snapshot.ts';
import { contentHash, type Lock, type VersionsService } from './versions.ts';

function split(key: string): { kind: DefinitionKind; name: string } {
	const i = key.indexOf(':');
	return { kind: key.slice(0, i) as DefinitionKind, name: key.slice(i + 1) };
}

export class PackagesService {
	/** Optional hook wired by `createCore` so importing a pipeline also keeps its output table in sync and runs it. */
	savePipeline?: (
		p: Principal,
		name: string,
		input: Record<string, unknown>,
		opts?: { origin?: Origin; host?: string; app?: string },
	) => Promise<unknown>;

	constructor(
		private readonly db: Db,
		private readonly definitions: DefinitionsService,
		private readonly versions: VersionsService,
	) {}

	async export(
		p: Principal,
		appRef: string,
		opts: { version?: number } = {},
	): Promise<{ files: PackageFiles; version?: number }> {
		const { app, row, snap } = await this.versions.versionRow(p, appRef, opts.version);
		if (!isAppBuilder(p, app)) throw new ProblemError('forbidden', 'Only builders of this app can export its package.');
		let lock: Lock = row?.lock ?? {};
		if (!row) {
			// The draft: the lock publish would choose now, or the live one when the draft doesn't validate yet.
			const check = await this.versions.validateDraft(p, appRef);
			if (check.lock) lock = check.lock;
			else {
				const live = (await this.versions.versions(p, appRef)).find((v) => v.live);
				if (live) lock = (await this.versions.versionRow(p, appRef, live.number)).row?.lock ?? {};
			}
		}
		const graph = appGraph(snap, app);
		const local = graph.local
			.map(split)
			.filter((d) => d.kind !== 'app')
			.map((d) => ({ ...d, definition: snap.authored(d.kind, d.name) as Record<string, unknown> }))
			.filter((d) => d.definition);
		const shared = [];
		for (const [key, l] of Object.entries(lock)) {
			const { kind, name } = split(key);
			const def = row ? snap.authored(kind, name) : await this.sharedAt(p, key, l.version);
			if (def) shared.push({ kind, name, version: l.version, definition: def as Record<string, unknown> });
		}
		const files = toPackage({ app, local, shared, lock, version: row?.number });
		files['TRANSPARENCY.md'] = transparencyMarkdown(await this.explain(p, appRef, { version: row?.number ?? 'draft' }));
		return { files, version: row?.number };
	}

	/**
	 * "How this app works" (§12.8) for a version, by default the live one (or the draft before the first publish).
	 * Builders of the app and the people it is shared with can read it.
	 */
	async explain(p: Principal, appRef: string, opts: { version?: number | 'draft' } = {}): Promise<TransparencyReport> {
		let number = opts.version === 'draft' ? undefined : opts.version;
		if (opts.version === undefined) number = (await this.versions.versions(p, appRef)).find((v) => v.live)?.number;
		const { app, row, snap: stored } = await this.versions.versionRow(p, appRef, number);
		return this.db.asMember(p).run(async (tx) => {
			const snap = await stored.withPolicies(tx, p.workspaceId);
			if (!isAppBuilder(p, app) && !admitted(p, app, effectiveAudience(snap, app, 'ui')))
				throw new ProblemError('notFound', `There is no app '${appRef}'.`);
			const connections = await tx.selectFrom('connections').select(['name', 'label']).execute();
			const names = Object.fromEntries(connections.map((c) => [c.name, c.label]));
			let publishedBy: string | undefined;
			if (row) {
				const m = await tx
					.selectFrom('members')
					.select('display_name')
					.where('id', '=', String(row.created_by).replace(/^member:/, ''))
					.executeTakeFirst();
				publishedBy = m?.display_name;
			}
			const version = row
				? {
						number: row.number,
						publishedAt: new Date(row.created_at as unknown as string).toISOString(),
						...(publishedBy ? { publishedBy } : {}),
						...(row.note ? { note: String(row.note) } : {}),
					}
				: undefined;
			return transparencyReport(snap, app, version, names);
		});
	}

	private async sharedAt(p: Principal, key: string, version: string): Promise<Record<string, unknown> | undefined> {
		return this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (!m) return undefined;
			const v = await tx
				.selectFrom('asset_versions')
				.select('body')
				.where('definition_id', '=', m.id)
				.where('version', '=', version)
				.executeTakeFirst();
			// A version the next publish would create: its content is the draft.
			if (!v) return draft.authored(m.kind, m.name) as Record<string, unknown>;
			const snap = new Snapshot([...draft.meta.values()].map((r) => (r.id === m.id ? { ...r, body: v.body } : r)));
			return snap.authored(m.kind, m.name) as Record<string, unknown>;
		});
	}

	/**
	 * Write some of the app's files (§10.6 `write_files`): the files given replace those in the draft's package, the
	 * rest stay as they are, and the result is imported like a push.
	 */
	async writeFiles(p: Principal, appRef: string, files: PackageFiles, opts: { origin?: Origin; host?: string } = {}) {
		const bad = Object.keys(files).filter((f) => f.startsWith('shared/') || GENERATED_PACKAGE_FILES.includes(f));
		if (bad.length)
			throw new ProblemError(
				'validation',
				`${bad.join(', ')} can't be written: shared copies, the lock and generated files are kept by Sharable.`,
			);
		const current = await this.export(p, appRef);
		return this.import(p, appRef, { ...current.files, ...files }, opts);
	}

	/**
	 * Import files into the draft (`sharable push`). Only definitions whose content changed are written, so a push
	 * of an unchanged pull changes nothing.
	 */
	async import(p: Principal, appRef: string, files: PackageFiles, opts: { origin?: Origin; host?: string } = {}) {
		const parsed = fromPackage(files);
		if (parsed.errors.length) throw validationProblem(parsed.errors, 'Some files could not be read.');
		const draft = await this.db.asMember(p).run((tx) => Snapshot.load(tx));
		const app = draft.requireApp(appRef);
		if (!isAppBuilder(p, app))
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can change it.');
		if (parsed.app.slug && parsed.app.slug !== app.slug) {
			throw new ProblemError('validation', `This package is for '${parsed.app.slug}', not '${app.slug}'.`);
		}
		const origin = opts.origin ?? 'cli';
		const changed: { kind: DefinitionKind; name: string; created: boolean }[] = [];
		const errors: { path: string; code: string; message: string }[] = [];
		// Definitions first (dependencies before dependents), the app last: it may navigate to new views.
		const order: DefinitionKind[] = [
			'component',
			'connector',
			'table',
			'recordType',
			'query',
			'view',
			'page',
			'function',
			'pipeline',
		];
		const items = [...parsed.local].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
		for (const d of items) {
			const m = draft.meta.get(`${d.kind}:${d.name}`);
			if (m?.scope === 'workspace') {
				errors.push({
					path: `${d.kind}:${d.name}`,
					code: 'shared',
					message: `'${d.name}' is shared; change it in the Library, not in this app's files.`,
				});
				continue;
			}
			if (m?.scope && m.scope !== app.id) {
				errors.push({ path: `${d.kind}:${d.name}`, code: 'not_owned', message: `'${d.name}' belongs to another app.` });
				continue;
			}
			const current = draft.authored(d.kind, d.name);
			if (current && contentHash(current) === contentHash(d.definition)) continue;
			try {
				if (d.kind === 'pipeline' && this.savePipeline) {
					await this.savePipeline(p, d.name, d.definition, { origin, host: opts.host, app: app.slug });
					changed.push({ kind: d.kind, name: d.name, created: !current });
				} else {
					const r = await this.definitions.put(p, d.kind, d.name, d.definition, {
						origin,
						host: opts.host,
						expectedRevision: undefined,
					});
					changed.push({ kind: d.kind, name: d.name, created: r.created });
				}
			} catch (e) {
				if (e instanceof ProblemError && e.problem.errors) {
					for (const x of e.problem.errors) errors.push({ ...x, path: `${d.kind}:${d.name}.${x.path}` });
				} else throw e;
			}
		}
		const appDef = parsed.app as AppDef;
		if (contentHash(appDef) !== contentHash(app)) {
			try {
				await this.definitions.put(p, 'app', app.slug, appDef as never, { origin, host: opts.host });
				changed.push({ kind: 'app', name: app.slug, created: false });
			} catch (e) {
				if (e instanceof ProblemError && e.problem.errors)
					for (const x of e.problem.errors) errors.push({ ...x, path: `app.${x.path}` });
				else throw e;
			}
		}
		return { app: app.slug, changed, errors };
	}
}
