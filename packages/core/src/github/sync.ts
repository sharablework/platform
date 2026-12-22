/**
 * GitHub sync (§8.6, D26): a workspace installs the Sharable GitHub App on the repositories it chooses; each app can
 * be linked to a repository, branch and folder. On every publish, a job writes the app's package (§8.2) there as one
 * commit, or opens a pull request (informational: the app is already published). Failures are shown in the Studio
 * and never affect publishing. The App asks only for contents, pull requests and metadata.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	type AppDef,
	GENERATED_PACKAGE_FILES,
	isAdmin,
	type Principal,
	ProblemError,
	type WorkspaceRole,
} from '@sharablework/metadata';
import type { JobsPort } from '@sharablework/platform';
import { audit } from '../audit.ts';
import type { PackagesService } from '../packages.ts';
import { isAppBuilder } from '../records/access.ts';
import { Snapshot } from '../snapshot.ts';
import type { VersionsService } from '../versions.ts';
import { type GitHubClient, GitHubError } from './client.ts';

export const GITHUB_SYNC_JOB = 'github.sync';
export const GITHUB_POLL_JOB = 'github.poll';
export const GITHUB_IMPORT_JOB = 'github.import';

/** Files Sharable makes itself, so changes to them in GitHub mean nothing. */
const GENERATED = (path: string) => GENERATED_PACKAGE_FILES.includes(path) || path.startsWith('shared/');
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const authored = (files: Record<string, string>) =>
	Object.fromEntries(Object.entries(files).filter(([path]) => !GENERATED(path)));
const hashes = (files: Record<string, string>) =>
	Object.fromEntries(Object.entries(authored(files)).map(([path, text]) => [path, hashOf(text)]));

/** A file changed both in GitHub and in the draft since they last agreed. */
export interface ImportConflict {
	path: string;
	/** The draft's version; null when the draft has no such file. */
	sharable: string | null;
	/** GitHub's version; null when it was deleted there. */
	github: string | null;
}

interface Pending {
	commit: string;
	message: string;
	/** The draft with every change from GitHub that doesn't clash. */
	merged: Record<string, string>;
	conflicts: ImportConflict[];
	/** GitHub's files at that commit, by hash: what Sharable agrees with once this is resolved. */
	theirs: Record<string, string>;
}

/**
 * Three-way merge by file (§8.6): GitHub's change applies where the draft hasn't moved since they last agreed; the
 * draft's applies where GitHub hasn't; the same change on both sides is no clash. A file deleted in GitHub stays in
 * the draft (removing a definition is done in Sharable).
 */
export function mergePackages(
	base: Record<string, string>,
	ours: Record<string, string>,
	theirs: Record<string, string>,
): { merged: Record<string, string>; conflicts: ImportConflict[]; changed: string[] } {
	const merged: Record<string, string> = { ...ours };
	const conflicts: ImportConflict[] = [];
	const changed: string[] = [];
	const paths = new Set([...Object.keys(authored(ours)), ...Object.keys(authored(theirs))]);
	for (const path of [...paths].sort()) {
		const b = base[path];
		const o = ours[path] === undefined ? undefined : hashOf(ours[path] as string);
		const t = theirs[path] === undefined ? undefined : hashOf(theirs[path] as string);
		if (t === o || t === b) continue; // the same on both sides, or GitHub didn't change it
		if (t === undefined) continue; // deleted in GitHub: kept here
		if (o === b) {
			merged[path] = theirs[path] as string;
			changed.push(path);
			continue;
		}
		conflicts.push({ path, sharable: ours[path] ?? null, github: theirs[path] ?? null });
	}
	return { merged, conflicts, changed };
}
const STATE_TTL_MS = 15 * 60_000;

export interface GitHubLink {
	repo: string;
	branch: string;
	folder: string;
	mode: 'push' | 'pr';
	last: {
		status: 'synced' | 'unchanged' | 'failed' | 'running' | null;
		at: string | null;
		version: number | null;
		url: string | null;
		error: string | null;
	};
	/** Changes made in GitHub, brought into the draft (push mode only). */
	import: {
		status: 'imported' | 'unchanged' | 'conflict' | 'failed' | null;
		at: string | null;
		commit: string | null;
		error: string | null;
		/** Waiting for a choice: the commit, and the files changed on both sides. */
		pending?: { commit: string; message: string; conflicts: ImportConflict[] };
	};
}

export class GitSyncService {
	constructor(
		private readonly db: Db,
		private readonly jobs: JobsPort,
		private readonly versions: VersionsService,
		private readonly packages: PackagesService,
		private readonly client?: GitHubClient,
	) {
		jobs.handle(GITHUB_SYNC_JOB, async (payload) => {
			const p = payload as SyncPayload;
			await this.runSync(p);
		});
		jobs.handle(GITHUB_POLL_JOB, async () => {
			await this.poll();
		});
		jobs.handle(GITHUB_IMPORT_JOB, async (payload) => {
			const p = payload as { workspaceId: string; appId: string };
			await this.runImport(p.workspaceId, p.appId);
		});
		versions.setAfterPublish(async (p, app, result, opts) => {
			const linked = await this.db
				.systemRead('github-linked')
				.run((tx) =>
					tx
						.selectFrom('github_links')
						.select('app_id')
						.where('workspace_id', '=', p.workspaceId)
						.where('app_id', '=', app.id)
						.executeTakeFirst(),
				);
			if (!linked) return;
			await this.jobs.dispatch(
				GITHUB_SYNC_JOB,
				{
					workspaceId: p.workspaceId,
					environment: p.environment,
					appId: app.id,
					appSlug: app.slug,
					version: result.version.number,
					note: result.note,
					publisher: p.memberId ?? null,
					host: opts.host ?? null,
					model: opts.model ?? null,
				} satisfies SyncPayload,
				{ singletonKey: `github:${p.workspaceId}:${app.id}` },
			);
		});
	}

	get available(): boolean {
		return Boolean(this.client);
	}

	private requireClient(): GitHubClient {
		if (!this.client)
			throw new ProblemError('unavailable', 'This Sharable server isn’t set up for GitHub yet. Ask whoever runs it.');
		return this.client;
	}

	/** Start installing the App (admins): GitHub's page, with a state that brings them back. */
	async installUrl(p: Principal, returnTo: string): Promise<string> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace admins can connect GitHub.');
		const client = this.requireClient();
		const state = randomBytes(24).toString('base64url');
		await this.db.systemWrite('github-start').run((tx) =>
			tx
				.insertInto('github_states')
				.values({
					state,
					workspace_id: p.workspaceId,
					member_id: p.memberId as string,
					return_to: returnTo,
					expires_at: new Date(Date.now() + STATE_TTL_MS),
				})
				.execute(),
		);
		return client.installUrl(state);
	}

	/** GitHub's redirect after an install: keep the installation, once the App and user confirm it. */
	async finishInstall(
		state: string,
		installationId: string,
		opts: { code?: string; userId?: string } = {},
	): Promise<{ returnTo: string }> {
		const client = this.requireClient();
		if (!/^\d+$/.test(installationId)) throw new ProblemError('badRequest', 'Invalid GitHub installation id.');
		const row = await this.db.systemWrite('github-callback').run(async (tx) => {
			// Consume state atomically so it can never be replayed concurrently.
			const r = await tx.deleteFrom('github_states').where('state', '=', state).returningAll().executeTakeFirst();
			await tx.deleteFrom('github_states').where('expires_at', '<', new Date()).execute();
			return r;
		});
		if (!row || new Date(row.expires_at).getTime() < Date.now())
			throw new ProblemError('badRequest', 'That GitHub install took too long or was already used. Try again.');
		if (opts.userId) {
			const caller = await this.db.systemRead('github-callback-member').run((tx) =>
				tx
					.selectFrom('members')
					.select('id')
					.where('workspace_id', '=', row.workspace_id)
					.where('user_id', '=', opts.userId as string)
					.executeTakeFirst(),
			);
			if (!caller || caller.id !== row.member_id)
				throw new ProblemError(
					'forbidden',
					'The signed-in account does not match the person who started this GitHub install.',
				);
		}
		// Require OAuth user verification whenever client credentials are configured or in production/cloud.
		const requireOAuth =
			Boolean(client.config.clientId && client.config.clientSecret) ||
			((process.env.NODE_ENV === 'production' || process.env.SHARABLE_HOST === 'cloud') && !client.config.fetch);
		if (requireOAuth) {
			if (!opts.code || !(await client.verifyUserInstallation(opts.code, installationId)))
				throw new ProblemError(
					'forbidden',
					'Could not verify that your GitHub account owns this installation. Enable OAuth during installation on the GitHub App.',
				);
		}
		let account: string;
		try {
			account = (await client.installation(installationId)).account.login;
		} catch (e) {
			throw new ProblemError('badRequest', `GitHub didn't confirm the install: ${e instanceof Error ? e.message : e}`);
		}
		const p: Principal = {
			workspaceId: row.workspace_id,
			environment: 'production',
			memberId: row.member_id,
			appRoles: [],
			actor: 'user',
		};
		await this.db.systemWrite('github-install').run(async (tx) => {
			const existing = await tx
				.selectFrom('github_installations')
				.select('workspace_id')
				.where('installation_id', '=', installationId)
				.executeTakeFirst();
			if (existing && existing.workspace_id !== row.workspace_id)
				throw new ProblemError('conflict', 'This GitHub installation is already connected to another workspace.');
			await tx
				.insertInto('github_installations')
				.values({ workspace_id: row.workspace_id, installation_id: installationId, account, created_by: row.member_id })
				.onConflict((oc) => oc.columns(['workspace_id', 'installation_id']).doUpdateSet({ account }))
				.execute();
			await audit(tx, p, {
				action: 'github.connect',
				targetKind: 'workspace',
				targetId: row.workspace_id,
				detail: { account },
			});
		});
		return { returnTo: row.return_to };
	}

	/** Whether GitHub can be used here, and the accounts connected. */
	async status(p: Principal): Promise<{ available: boolean; accounts: { installation: string; account: string }[] }> {
		const rows = await this.db
			.forWorkspace(p, 'github-status')
			.run((tx) => tx.selectFrom('github_installations').select(['installation_id', 'account']).execute());
		return {
			available: this.available,
			accounts: rows.map((r) => ({ installation: r.installation_id, account: r.account })),
		};
	}

	/** Repositories the connected installations can write to. */
	async repositories(p: Principal): Promise<{ repo: string; defaultBranch: string; installation: string }[]> {
		const client = this.requireClient();
		const { accounts } = await this.status(p);
		const out: { repo: string; defaultBranch: string; installation: string }[] = [];
		for (const a of accounts) {
			for (const r of await client.repositories(a.installation))
				out.push({ repo: r.fullName, defaultBranch: r.defaultBranch, installation: a.installation });
		}
		return out;
	}

	private async app(p: Principal, appRef: string): Promise<AppDef> {
		const app = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).requireApp(appRef));
		if (!isAppBuilder(p, app))
			throw new ProblemError('forbidden', 'Only the builders of this app can link it to GitHub.');
		return app;
	}

	async link(p: Principal, appRef: string): Promise<GitHubLink | null> {
		const app = await this.app(p, appRef);
		const r = await this.db
			.forWorkspace(p, 'github-link')
			.run((tx) => tx.selectFrom('github_links').selectAll().where('app_id', '=', app.id).executeTakeFirst());
		return r
			? {
					repo: r.repo,
					branch: r.branch,
					folder: r.folder,
					mode: r.mode,
					last: {
						status: r.last_status,
						at: r.last_at ? new Date(r.last_at).toISOString() : null,
						version: r.last_version,
						url: r.last_url,
						error: r.last_error,
					},
					import: {
						status: r.import_status,
						at: r.import_at ? new Date(r.import_at).toISOString() : null,
						commit: r.import_commit,
						error: r.import_error,
						...(r.pending
							? {
									pending: {
										commit: (r.pending as unknown as Pending).commit,
										message: (r.pending as unknown as Pending).message,
										conflicts: (r.pending as unknown as Pending).conflicts,
									},
								}
							: {}),
					},
				}
			: null;
	}

	/** Link an app to a repository folder (its builders). The next publish writes there; `sync` writes now. */
	async setLink(
		p: Principal,
		appRef: string,
		input: { repo: string; branch?: string; folder?: string; mode?: 'push' | 'pr' },
	): Promise<GitHubLink | null> {
		const app = await this.app(p, appRef);
		const repos = await this.repositories(p);
		const repo = repos.find((r) => r.repo.toLowerCase() === input.repo.toLowerCase());
		if (!repo)
			throw new ProblemError(
				'validation',
				`Sharable can't reach '${input.repo}' on GitHub. Add it to the Sharable app's repositories there.`,
			);
		const folder = (input.folder ?? `apps/${app.slug}`).replace(/^\/+|\/+$/g, '').replace(/\.\.+/g, '');
		const branch = (input.branch ?? repo.defaultBranch).trim();
		if (!/^[\w./-]+$/.test(branch)) throw new ProblemError('validation', `'${branch}' isn't a branch name.`);
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('github_links')
				.values({
					workspace_id: p.workspaceId,
					app_id: app.id,
					installation_id: repo.installation,
					repo: repo.repo,
					branch,
					folder,
					mode: input.mode ?? 'push',
					updated_at: new Date(),
				})
				.onConflict((oc) =>
					oc.columns(['workspace_id', 'app_id']).doUpdateSet({
						installation_id: repo.installation,
						repo: repo.repo,
						branch,
						folder,
						mode: input.mode ?? 'push',
						updated_at: new Date(),
					}),
				)
				.execute();
			await audit(tx, p, {
				action: 'github.link',
				targetKind: 'app',
				targetId: app.id,
				detail: { repo: repo.repo, branch, folder },
			});
		});
		return this.link(p, appRef);
	}

	async removeLink(p: Principal, appRef: string): Promise<void> {
		const app = await this.app(p, appRef);
		await this.db.writeAs(p).run((tx) => tx.deleteFrom('github_links').where('app_id', '=', app.id).execute());
	}

	/** Write the live version (or the draft, before any publish) to GitHub now. */
	async syncNow(p: Principal & { displayName?: string }, appRef: string): Promise<GitHubLink | null> {
		const app = await this.app(p, appRef);
		const live = (await this.versions.versions(p, appRef)).find((v) => v.live);
		await this.runSync({
			workspaceId: p.workspaceId,
			environment: p.environment,
			appId: app.id,
			appSlug: app.slug,
			version: live?.number ?? null,
			note: live?.note ?? null,
			publisher: p.memberId ?? null,
			host: null,
			model: null,
		});
		return this.link(p, appRef);
	}

	/** Look at every push-mode link's branch every two minutes (§8.6 import). */
	async start(): Promise<void> {
		if (this.client) await this.jobs.schedule(GITHUB_POLL_JOB, '*/2 * * * *');
	}

	private async poll(): Promise<void> {
		const links = await this.db.systemRead('github-poll').run((tx) =>
			tx
				.selectFrom('github_links')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'github_links.workspace_id')
						.onRef('definitions.id', '=', 'github_links.app_id'),
				)
				.select(['github_links.workspace_id', 'github_links.app_id'])
				.where('github_links.mode', '=', 'push')
				.where('definitions.archived_at', 'is', null)
				.execute(),
		);
		for (const l of links)
			await this.jobs.dispatch(
				GITHUB_IMPORT_JOB,
				{ workspaceId: l.workspace_id, appId: l.app_id },
				{ singletonKey: `github-import:${l.workspace_id}:${l.app_id}` },
			);
	}

	/** Bring GitHub's changes in now ("Check GitHub now"). */
	async importNow(p: Principal, appRef: string): Promise<GitHubLink | null> {
		const app = await this.app(p, appRef);
		await this.runImport(p.workspaceId, app.id, { force: true });
		return this.link(p, appRef);
	}

	/**
	 * Settle the files changed on both sides: for each, keep Sharable's or take GitHub's. Everything else from GitHub
	 * goes in with them, as one import.
	 */
	async resolve(
		p: Principal,
		appRef: string,
		choices: Record<string, 'github' | 'sharable'>,
	): Promise<GitHubLink | null> {
		const app = await this.app(p, appRef);
		const link = await this.linkRow(p.workspaceId, app.id);
		const pending = link?.pending as unknown as Pending | null;
		if (!link || !pending) throw new ProblemError('notFound', 'There are no changes from GitHub waiting.');
		const missing = pending.conflicts.filter((c) => !choices[c.path]);
		if (missing.length) throw new ProblemError('validation', `Choose for ${missing.map((c) => c.path).join(', ')}.`);
		const files = { ...pending.merged };
		for (const c of pending.conflicts) if (choices[c.path] === 'github' && c.github !== null) files[c.path] = c.github;
		await this.apply(p, app, link.workspace_id, files, pending.commit, pending.message, pending.theirs);
		return this.link(p, appRef);
	}

	private linkRow(workspaceId: string, appId: string) {
		return this.db
			.systemRead('github-link-row')
			.run((tx) =>
				tx
					.selectFrom('github_links')
					.selectAll()
					.where('workspace_id', '=', workspaceId)
					.where('app_id', '=', appId)
					.executeTakeFirst(),
			);
	}

	/** Who an import acts as: the app's owner (a builder of it), as an automation on their behalf. */
	private async importer(workspaceId: string, app: AppDef): Promise<Principal | undefined> {
		const who = await this.db.systemRead('github-importer').run((tx) =>
			tx
				.selectFrom('members')
				.select(['id', 'role', 'display_name'])
				.where('workspace_id', '=', workspaceId)
				.where((eb) => (app.owner ? eb('id', '=', app.owner) : eb('role', '=', 'owner')))
				.executeTakeFirst(),
		);
		if (!who) return undefined;
		return {
			workspaceId,
			environment: 'production',
			memberId: who.id,
			workspaceRole: who.role as WorkspaceRole,
			appRoles: [],
			actor: 'automation',
			onBehalfOf: who.id,
			displayName: 'GitHub',
		};
	}

	/** One look at the linked branch: bring in what changed there, or set aside what clashes with the draft. */
	private async runImport(workspaceId: string, appId: string, opts: { force?: boolean } = {}): Promise<void> {
		const client = this.requireClient();
		const link = await this.linkRow(workspaceId, appId);
		if (link?.mode !== 'push') return;
		const scope = { workspaceId, environment: 'production' };
		const mark = (set: Record<string, unknown>) =>
			this.db.forWorkspace(scope, 'github-import-status').run((tx) =>
				tx
					.updateTable('github_links')
					.set({ import_at: new Date(), ...set } as never)
					.where('app_id', '=', appId)
					.execute(),
			);
		try {
			const head = await client.head(link.installation_id, link.repo, link.branch);
			if (head === link.last_commit) return;
			// Already looked at this commit: waiting for a choice, or it didn't fit.
			const pendingCommit = (link.pending as unknown as Pending | null)?.commit;
			if (!opts.force && (pendingCommit === head || (link.import_status === 'failed' && link.import_commit === head)))
				return;
			const read = await client.readFolder(link.installation_id, {
				repo: link.repo,
				branch: link.branch,
				folder: link.folder,
			});
			const snapApp = await this.db
				.forWorkspace(scope, 'github-import-app')
				.run(async (tx) => [...(await Snapshot.load(tx)).apps.values()].find((a) => a.id === appId));
			if (!snapApp) return;
			const p = await this.importer(workspaceId, snapApp);
			if (!p) throw new Error('The app’s owner is no longer in the workspace.');
			const ours = (await this.packages.export(p, snapApp.slug)).files;
			const base = (link.synced_hashes ?? {}) as Record<string, string>;
			const { merged, conflicts, changed } = mergePackages(base, ours, read.files);
			const theirs = hashes(read.files);
			if (conflicts.length) {
				const pending: Pending = { commit: read.commit, message: read.message, merged, conflicts, theirs };
				await mark({
					import_status: 'conflict',
					import_commit: read.commit,
					import_error: null,
					pending: JSON.stringify(pending),
				});
				return;
			}
			if (!changed.length) {
				await this.db.forWorkspace(scope, 'github-import-same').run((tx) =>
					tx
						.updateTable('github_links')
						.set({
							last_commit: read.commit,
							synced_hashes: JSON.stringify(theirs),
							import_status: 'unchanged',
							import_at: new Date(),
							import_commit: read.commit,
							import_error: null,
							pending: null,
						})
						.where('app_id', '=', appId)
						.execute(),
				);
				return;
			}
			await this.apply(p, snapApp, workspaceId, merged, read.commit, read.message, theirs);
		} catch (e) {
			const message =
				e instanceof GitHubError
					? `GitHub refused: ${e.message}`
					: e instanceof ProblemError && e.problem.errors?.length
						? `${e.message} ${e.problem.errors.map((x) => `${x.path}: ${x.message}`).join('; ')}`
						: e instanceof Error
							? e.message
							: String(e);
			await mark({ import_status: 'failed', import_error: message });
		}
	}

	/** Import files into the draft as GitHub's change; then Sharable and GitHub agree at that commit. */
	private async apply(
		p: Principal,
		app: AppDef,
		workspaceId: string,
		files: Record<string, string>,
		commit: string,
		message: string,
		theirs: Record<string, string>,
	): Promise<void> {
		const r = await this.packages.import(p, app.slug, files, { origin: 'github', host: 'GitHub' });
		const scope = { workspaceId, environment: 'production' };
		if (r.errors.length) {
			await this.db.forWorkspace(scope, 'github-import-failed').run((tx) =>
				tx
					.updateTable('github_links')
					.set({
						import_status: 'failed',
						import_at: new Date(),
						import_commit: commit,
						import_error: `Some changes from GitHub don't fit: ${r.errors.map((x) => `${x.path}: ${x.message}`).join('; ')}`,
					})
					.where('app_id', '=', app.id)
					.execute(),
			);
			return;
		}
		await this.db.forWorkspace(scope, 'github-import-done').run(async (tx) => {
			await tx
				.updateTable('github_links')
				.set({
					last_commit: commit,
					synced_hashes: JSON.stringify(theirs),
					import_status: 'imported',
					import_at: new Date(),
					import_commit: commit,
					import_error: null,
					pending: null,
				})
				.where('app_id', '=', app.id)
				.execute();
			await audit(tx, p, {
				action: 'github.import',
				targetKind: 'app',
				targetId: app.id,
				detail: { commit, message: message.split('\n')[0], changed: r.changed.map((c) => `${c.kind}:${c.name}`) },
			});
		});
	}

	private async runSync(job: SyncPayload): Promise<void> {
		const client = this.requireClient();
		const scope = { workspaceId: job.workspaceId, environment: job.environment };
		const link = await this.db
			.systemRead('github-sync-link')
			.run((tx) =>
				tx
					.selectFrom('github_links')
					.selectAll()
					.where('workspace_id', '=', job.workspaceId)
					.where('app_id', '=', job.appId)
					.executeTakeFirst(),
			);
		if (!link) return;
		const record = (
			patch: Partial<{ last_status: GitHubLink['last']['status']; last_url: string | null; last_error: string | null }>,
		) =>
			this.db.forWorkspace(scope, 'github-sync-status').run((tx) =>
				tx
					.updateTable('github_links')
					.set({ ...patch, last_at: new Date(), last_version: job.version })
					.where('app_id', '=', job.appId)
					.execute(),
			);
		try {
			// The package is read as its publisher would (they are a builder of the app).
			const who = await this.db.systemRead('github-sync-publisher').run((tx) =>
				tx
					.selectFrom('members')
					.innerJoin('user', 'user.id', 'members.user_id')
					.select(['members.id', 'members.role', 'members.display_name', 'user.email'])
					.where('members.workspace_id', '=', job.workspaceId)
					.where((eb) => (job.publisher ? eb('members.id', '=', job.publisher) : eb('members.role', '=', 'owner')))
					.executeTakeFirst(),
			);
			if (!who) throw new Error('The person who published is no longer in the workspace.');
			const p: Principal = {
				...scope,
				memberId: who.id,
				workspaceRole: who.role as WorkspaceRole,
				appRoles: [],
				actor: 'automation',
				onBehalfOf: who.id,
			};
			const { files } = await this.packages.export(p, job.appSlug, job.version ? { version: job.version } : {});
			const app = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).requireApp(job.appSlug));
			const title = job.version ? `${app.name}: version ${job.version}` : `${app.name}: unpublished changes`;
			const trailers = [
				`Co-authored-by: ${who.display_name} <${who.email}>`,
				...(job.host || job.model ? [`Generated-by: ${[job.host, job.model].filter(Boolean).join(' · ')}`] : []),
			];
			const message = [
				title,
				...(job.note ? ['', job.note] : []),
				'',
				'Published from Sharable.',
				'',
				...trailers,
			].join('\n');
			const r = await client.writeFolder(link.installation_id, {
				repo: link.repo,
				branch: link.branch,
				folder: link.folder,
				files,
				message,
				mode: link.mode,
				prBranch: `sharable/${job.appSlug}-v${job.version ?? 'draft'}-${Date.now().toString(36)}`,
				prTitle: title,
			});
			await record({ last_status: r.unchanged ? 'unchanged' : 'synced', last_url: r.url || null, last_error: null });
			// In push mode the branch now holds these files: Sharable and GitHub agree here (two-way import's base).
			if (link.mode === 'push')
				await this.db.forWorkspace(scope, 'github-sync-base').run((tx) =>
					tx
						.updateTable('github_links')
						.set({ last_commit: r.commit, synced_hashes: JSON.stringify(hashes(files)), pending: null })
						.where('app_id', '=', job.appId)
						.execute(),
				);
		} catch (e) {
			const message =
				e instanceof GitHubError
					? e.status === 401 || e.status === 404
						? `GitHub refused: ${e.message}. The Sharable app may have been removed from the repository.`
						: `GitHub refused: ${e.message}`
					: e instanceof Error
						? e.message
						: String(e);
			await record({ last_status: 'failed', last_error: message });
		}
	}
}

interface SyncPayload {
	workspaceId: string;
	environment: string;
	appId: string;
	appSlug: string;
	version: number | null;
	note: string | null;
	publisher: string | null;
	host: string | null;
	model: string | null;
}
