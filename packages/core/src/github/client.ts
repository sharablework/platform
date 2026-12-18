/**
 * The GitHub App client for sync (§8.6): sign in as the App (an RS256 JWT), get a short-lived installation token,
 * and write an app's package into a folder of a repository as one commit (Git's tree API: files that left the
 * package are removed, only inside that folder), on a branch or as a pull request. `fetch` is injectable, so tests
 * run against a fake GitHub.
 */
import { createSign } from 'node:crypto';

export interface GitHubAppConfig {
	appId: string;
	/** The App's slug, for its install page (`https://github.com/apps/<slug>`). */
	slug: string;
	/** PEM private key of the App. */
	privateKey: string;
	/** Optional GitHub App OAuth client credentials for verifying user ownership of installation_id on callback. */
	clientId?: string;
	clientSecret?: string;
	/** REST API base; `https://api.github.com` by default. */
	apiUrl?: string;
	/** Web base, for install links; `https://github.com` by default. */
	webUrl?: string;
	fetch?: typeof fetch;
}

export class GitHubError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = 'GitHubError';
	}
}

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

export class GitHubClient {
	private readonly api: string;
	private readonly f: typeof fetch;

	constructor(readonly config: GitHubAppConfig) {
		this.api = (config.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
		this.f = config.fetch ?? fetch;
	}

	installUrl(state: string): string {
		return `${(this.config.webUrl ?? 'https://github.com').replace(/\/$/, '')}/apps/${this.config.slug}/installations/new?state=${encodeURIComponent(state)}`;
	}

	/** A JWT that signs in as the App itself (10 minutes, as GitHub allows). */
	appJwt(now = Date.now()): string {
		const iat = Math.floor(now / 1000) - 60;
		const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
		const body = b64url(JSON.stringify({ iat, exp: iat + 540, iss: this.config.appId }));
		const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(this.config.privateKey).toString('base64url');
		return `${head}.${body}.${sig}`;
	}

	private async call<T>(method: string, path: string, token: string, body?: unknown, bearer = 'token'): Promise<T> {
		const res = await this.f(`${this.api}${path}`, {
			method,
			headers: {
				authorization: `${bearer} ${token}`,
				accept: 'application/vnd.github+json',
				'x-github-api-version': '2022-11-28',
				'user-agent': 'sharable',
				...(body !== undefined ? { 'content-type': 'application/json' } : {}),
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		const text = await res.text();
		const json = text ? JSON.parse(text) : undefined;
		if (!res.ok) throw new GitHubError(res.status, json?.message ?? `GitHub answered ${res.status}.`);
		return json as T;
	}

	/** The installation, as the App sees it: whose account it is on. */
	async installation(id: string): Promise<{ id: number; account: { login: string; type: string } }> {
		return this.call('GET', `/app/installations/${encodeURIComponent(id)}`, this.appJwt(), undefined, 'Bearer');
	}

	/** Verify via GitHub OAuth that the user completing the callback has access to `installationId`. */
	async verifyUserInstallation(code: string, installationId: string): Promise<boolean> {
		if (!this.config.clientId || !this.config.clientSecret) return false;
		const web = (this.config.webUrl ?? 'https://github.com').replace(/\/$/, '');
		const tokenRes = await this.f(`${web}/login/oauth/access_token`, {
			method: 'POST',
			headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'sharable' },
			body: JSON.stringify({
				client_id: this.config.clientId,
				client_secret: this.config.clientSecret,
				code,
			}),
		});
		if (!tokenRes.ok) return false;
		const tok = (await tokenRes.json()) as { access_token?: string };
		if (!tok.access_token) return false;
		const list = await this.call<{ installations?: { id: number }[] }>(
			'GET',
			'/user/installations?per_page=100',
			tok.access_token,
			undefined,
			'Bearer',
		);
		return (list.installations ?? []).some((i) => String(i.id) === String(installationId));
	}

	async installationToken(id: string): Promise<string> {
		const r = await this.call<{ token: string }>(
			'POST',
			`/app/installations/${encodeURIComponent(id)}/access_tokens`,
			this.appJwt(),
			{},
			'Bearer',
		);
		return r.token;
	}

	async repositories(installation: string): Promise<{ fullName: string; defaultBranch: string; private: boolean }[]> {
		const token = await this.installationToken(installation);
		const r = await this.call<{ repositories: { full_name: string; default_branch: string; private: boolean }[] }>(
			'GET',
			'/installation/repositories?per_page=100',
			token,
		);
		return r.repositories.map((x) => ({ fullName: x.full_name, defaultBranch: x.default_branch, private: x.private }));
	}

	/** The commit a branch points at now. */
	async head(installation: string, repo: string, branch: string): Promise<string> {
		const token = await this.installationToken(installation);
		const r = repo.split('/').map(encodeURIComponent).join('/');
		const ref = await this.call<{ object: { sha: string } }>(
			'GET',
			`/repos/${r}/git/ref/heads/${encodeURIComponent(branch)}`,
			token,
		);
		return ref.object.sha;
	}

	/** The files in `folder` on `branch` (paths relative to the folder), with the commit and its message. */
	async readFolder(
		installation: string,
		opts: { repo: string; branch: string; folder: string },
	): Promise<{ commit: string; message: string; files: Record<string, string> }> {
		const token = await this.installationToken(installation);
		const repo = opts.repo.split('/').map(encodeURIComponent).join('/');
		const folder = opts.folder.replace(/^\/+|\/+$/g, '');
		const ref = await this.call<{ object: { sha: string } }>(
			'GET',
			`/repos/${repo}/git/ref/heads/${encodeURIComponent(opts.branch)}`,
			token,
		);
		const commit = await this.call<{ tree: { sha: string }; message?: string }>(
			'GET',
			`/repos/${repo}/git/commits/${ref.object.sha}`,
			token,
		);
		const tree = await this.call<{ tree: { path: string; type: string; sha: string; size?: number }[] }>(
			'GET',
			`/repos/${repo}/git/trees/${commit.tree.sha}?recursive=1`,
			token,
		);
		const files: Record<string, string> = {};
		for (const e of tree.tree) {
			if (e.type !== 'blob' || (folder && !e.path.startsWith(`${folder}/`))) continue;
			if ((e.size ?? 0) > 1_000_000) continue; // packages are text; nothing this big belongs in one
			const blob = await this.call<{ content: string; encoding: string }>(
				'GET',
				`/repos/${repo}/git/blobs/${e.sha}`,
				token,
			);
			const text =
				blob.encoding === 'base64'
					? Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8')
					: blob.content;
			files[folder ? e.path.slice(folder.length + 1) : e.path] = text;
		}
		return { commit: ref.object.sha, message: commit.message ?? '', files };
	}

	/**
	 * Write `files` (relative paths) into `folder` of `repo` as one commit. `mode: 'push'` commits on `branch`;
	 * `'pr'` commits on a new branch from it and opens a pull request into `branch`. Returns the commit and its link.
	 */
	async writeFolder(
		installation: string,
		opts: {
			repo: string;
			branch: string;
			folder: string;
			files: Record<string, string>;
			message: string;
			mode: 'push' | 'pr';
			prBranch?: string;
			prTitle?: string;
		},
	): Promise<{ commit: string; url: string; unchanged?: boolean }> {
		const token = await this.installationToken(installation);
		const repo = opts.repo.split('/').map(encodeURIComponent).join('/');
		const folder = opts.folder.replace(/^\/+|\/+$/g, '');
		const at = (p: string) => (folder ? `${folder}/${p}` : p);
		const ref = await this.call<{ object: { sha: string } }>(
			'GET',
			`/repos/${repo}/git/ref/heads/${encodeURIComponent(opts.branch)}`,
			token,
		);
		const parent = await this.call<{ tree: { sha: string } }>(
			'GET',
			`/repos/${repo}/git/commits/${ref.object.sha}`,
			token,
		);
		const existing = await this.call<{ tree: { path: string; type: string }[] }>(
			'GET',
			`/repos/${repo}/git/trees/${parent.tree.sha}?recursive=1`,
			token,
		);
		const inFolder = existing.tree.filter((e) => e.type === 'blob' && (!folder || e.path.startsWith(`${folder}/`)));
		const keep = new Set(Object.keys(opts.files).map(at));
		const tree = [
			...Object.entries(opts.files).map(([p, content]) => ({ path: at(p), mode: '100644', type: 'blob', content })),
			// Files that left the package go, but only inside the app's folder.
			...inFolder
				.filter((e) => !keep.has(e.path))
				.map((e) => ({ path: e.path, mode: '100644', type: 'blob', sha: null })),
		];
		const newTree = await this.call<{ sha: string }>('POST', `/repos/${repo}/git/trees`, token, {
			base_tree: parent.tree.sha,
			tree,
		});
		if (newTree.sha === parent.tree.sha) return { commit: ref.object.sha, url: '', unchanged: true };
		const commit = await this.call<{ sha: string; html_url?: string }>('POST', `/repos/${repo}/git/commits`, token, {
			message: opts.message,
			tree: newTree.sha,
			parents: [ref.object.sha],
		});
		if (opts.mode === 'push') {
			await this.call('PATCH', `/repos/${repo}/git/refs/heads/${encodeURIComponent(opts.branch)}`, token, {
				sha: commit.sha,
				force: false,
			});
			return { commit: commit.sha, url: commit.html_url ?? '' };
		}
		const head = opts.prBranch ?? `sharable/${Date.now().toString(36)}`;
		await this.call('POST', `/repos/${repo}/git/refs`, token, { ref: `refs/heads/${head}`, sha: commit.sha });
		const pr = await this.call<{ html_url: string }>('POST', `/repos/${repo}/pulls`, token, {
			title: opts.prTitle ?? opts.message.split('\n')[0],
			head,
			base: opts.branch,
			body: opts.message,
		});
		return { commit: commit.sha, url: pr.html_url };
	}
}
