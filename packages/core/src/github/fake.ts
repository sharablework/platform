// biome-ignore-all lint/suspicious/noAssignInExpressions: a small router over regex matches, in a test fixture
/**
 * A fake GitHub for tests and local development: the REST calls `GitHubClient` makes, on repositories kept in
 * memory, checking that App JWTs are signed with the App's key and that installation tokens match.
 */
import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';

type Tree = Record<string, string>; // path → content

export interface FakeGitHub {
	fetch: typeof fetch;
	privateKey: string;
	/** Files on a branch, by path. */
	files(repo: string, branch: string): Tree;
	branches(repo: string): string[];
	pulls: { repo: string; title: string; head: string; base: string; body: string; url: string }[];
	commits(repo: string, branch: string): { message: string }[];
	/** Make the next writes to a repo fail, as a revoked installation or branch protection would. */
	failWrites(repo: string, status: number, message: string): void;
	/** Commit a file directly, as someone working in the repository would. */
	put(repo: string, branch: string, path: string, content: string, message?: string): void;
}

export function fakeGitHub(opts: { installation?: string; account?: string; repos?: string[] } = {}): FakeGitHub {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	});
	const installation = opts.installation ?? '4242';
	const account = opts.account ?? 'acme';
	const repoNames = opts.repos ?? [`${account}/apps`];
	const trees = new Map<string, Tree>();
	const commits = new Map<string, { tree: string; parents: string[]; message: string }>();
	const refs = new Map<string, Map<string, string>>(); // repo → branch → commit
	const failing = new Map<string, { status: number; message: string }>();
	const pulls: FakeGitHub['pulls'] = [];
	const blobs = new Map<string, string>();
	const blobSha = (content: string) => createHash('sha1').update(`blob:${content}`).digest('hex');
	const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex');
	const putTree = (t: Tree) => {
		const sha = hash(Object.entries(t).sort());
		trees.set(sha, t);
		return sha;
	};
	for (const r of repoNames) {
		const tree = putTree({ 'README.md': `# ${r}\n` });
		const c = hash({ tree, r });
		commits.set(c, { tree, parents: [], message: 'Initial commit' });
		refs.set(r, new Map([['main', c]]));
	}
	const token = `ghs_fake_${installation}`;
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const appAuthOk = (auth: string) => {
		const jwt = auth.replace(/^Bearer /, '');
		const [h, b, s] = jwt.split('.');
		if (!h || !b || !s) return false;
		return createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s, 'base64url'));
	};

	const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = (init?.method ?? 'GET').toUpperCase();
		const auth = new Headers(init?.headers).get('authorization') ?? '';
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		const path = url.pathname;
		let m: RegExpExecArray | null;
		if ((m = /^\/app\/installations\/([^/]+)(\/access_tokens)?$/.exec(path))) {
			if (!appAuthOk(auth)) return json(401, { message: 'A JSON web token could not be decoded' });
			if (m[1] !== installation) return json(404, { message: 'Not Found' });
			return m[2]
				? json(201, { token })
				: json(200, { id: Number(installation), account: { login: account, type: 'Organization' } });
		}
		if (auth !== `token ${token}`) return json(401, { message: 'Bad credentials' });
		if (path === '/installation/repositories')
			return json(200, {
				repositories: repoNames.map((r) => ({ full_name: r, default_branch: 'main', private: true })),
			});
		if (!(m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path))) return json(404, { message: 'Not Found' });
		const repo = decodeURIComponent(m[1]);
		const rest = m[2];
		const branches = refs.get(repo);
		if (!branches) return json(404, { message: 'Not Found' });
		const fail = failing.get(repo);
		if (fail && method !== 'GET') return json(fail.status, { message: fail.message });
		let r: RegExpExecArray | null;
		if ((r = /^git\/ref\/heads\/(.+)$/.exec(rest)) && method === 'GET') {
			const sha = branches.get(decodeURIComponent(r[1]));
			return sha ? json(200, { object: { sha } }) : json(404, { message: 'Not Found' });
		}
		if ((r = /^git\/commits\/(\w+)$/.exec(rest))) {
			const c = commits.get(r[1]);
			return c
				? json(200, { sha: r[1], tree: { sha: c.tree }, message: c.message })
				: json(404, { message: 'Not Found' });
		}
		if ((r = /^git\/trees\/(\w+)$/.exec(rest))) {
			const t = trees.get(r[1]);
			return t
				? json(200, {
						tree: Object.entries(t).map(([p, content]) => {
							const sha = blobSha(content);
							blobs.set(sha, content);
							return { path: p, type: 'blob', sha, size: content.length };
						}),
					})
				: json(404, {});
		}
		if ((r = /^git\/blobs\/(\w+)$/.exec(rest))) {
			const content = blobs.get(r[1]);
			return content === undefined
				? json(404, { message: 'Not Found' })
				: json(200, { content: Buffer.from(content).toString('base64'), encoding: 'base64' });
		}
		if (rest === 'git/trees' && method === 'POST') {
			const next: Tree = { ...(trees.get(body.base_tree) ?? {}) };
			for (const e of body.tree as { path: string; content?: string; sha?: null }[]) {
				if (e.sha === null) delete next[e.path];
				else next[e.path] = e.content ?? '';
			}
			return json(201, { sha: putTree(next) });
		}
		if (rest === 'git/commits' && method === 'POST') {
			const sha = hash({ ...body, at: commits.size });
			commits.set(sha, { tree: body.tree, parents: body.parents, message: body.message });
			return json(201, { sha, html_url: `https://github.com/${repo}/commit/${sha}` });
		}
		if ((r = /^git\/refs\/heads\/(.+)$/.exec(rest)) && method === 'PATCH') {
			branches.set(decodeURIComponent(r[1]), body.sha);
			return json(200, { object: { sha: body.sha } });
		}
		if (rest === 'git/refs' && method === 'POST') {
			branches.set(String(body.ref).replace(/^refs\/heads\//, ''), body.sha);
			return json(201, {});
		}
		if (rest === 'pulls' && method === 'POST') {
			const url = `https://github.com/${repo}/pull/${pulls.length + 1}`;
			pulls.push({ repo, title: body.title, head: body.head, base: body.base, body: body.body, url });
			return json(201, { html_url: url });
		}
		return json(404, { message: 'Not Found' });
	}) as typeof fetch;

	return {
		fetch: f,
		privateKey,
		pulls,
		files: (repo, branch) => {
			const sha = refs.get(repo)?.get(branch);
			const c = sha ? commits.get(sha) : undefined;
			return { ...(c ? trees.get(c.tree) : {}) };
		},
		branches: (repo) => [...(refs.get(repo)?.keys() ?? [])],
		commits: (repo, branch) => {
			const out: { message: string }[] = [];
			let sha = refs.get(repo)?.get(branch);
			while (sha) {
				const c = commits.get(sha);
				if (!c) break;
				out.push({ message: c.message });
				sha = c.parents[0];
			}
			return out;
		},
		failWrites: (repo, status, message) => failing.set(repo, { status, message }),
		put: (repo, branch, path, content, message) => {
			const branches = refs.get(repo);
			const parent = branches?.get(branch);
			const base = parent ? (commits.get(parent)?.tree ?? '') : '';
			const tree = putTree({ ...(trees.get(base) ?? {}), [path]: content });
			const sha = hash({ tree, parent, path });
			commits.set(sha, { tree, parents: parent ? [parent] : [], message: message ?? `Add ${path}` });
			branches?.set(branch, sha);
		},
	};
}
