/**
 * The CLI (§8.6): `sharable pull` writes an app package to a folder; `sharable push` sends local edits to the
 * draft as change-log entries from the CLI. The folder remembers which app it is in `.sharable/app.json`.
 * Plain HTTP against the Admin API, so it works with any Sharable deployment.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';

export interface Credentials {
	url: string;
	token: string;
	workspace?: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class CliError extends Error {}

// Plain fields, not constructor parameter properties: Node runs this file with type stripping only.
export class Api {
	readonly creds: Credentials;
	private readonly fetchImpl: FetchLike;

	constructor(creds: Credentials, fetchImpl: FetchLike = (u, i) => fetch(u, i)) {
		this.creds = creds;
		this.fetchImpl = fetchImpl;
	}

	async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
		const res = await this.fetchImpl(`${this.creds.url}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${this.creds.token}`,
				'sharable-origin': 'cli',
				'sharable-host': 'sharable-cli',
				...(body !== undefined ? { 'content-type': 'application/json' } : {}),
				...headers,
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		const text = await res.text();
		const data = text ? JSON.parse(text) : null;
		if (!res.ok) {
			const lines = [data?.detail ?? data?.title ?? `HTTP ${res.status}`];
			for (const e of data?.errors ?? []) lines.push(`  ${e.path}: ${e.message}`);
			throw new CliError(lines.join('\n'));
		}
		return data as T;
	}

	async requestBytes(method: string, path: string): Promise<Uint8Array> {
		const res = await this.fetchImpl(`${this.creds.url}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${this.creds.token}`,
				'sharable-origin': 'cli',
				'sharable-host': 'sharable-cli',
			},
		});
		if (!res.ok) throw new CliError(`HTTP ${res.status} downloading ${path}`);
		return new Uint8Array(await res.arrayBuffer());
	}

	async workspace(): Promise<string> {
		if (this.creds.workspace) return this.creds.workspace;
		const me = await this.request<{ workspaces: { slug: string }[] }>('GET', '/api/me');
		const ws = me.workspaces[0]?.slug;
		if (!ws) throw new CliError('You have no workspace yet.');
		return ws;
	}
}

// Credentials -----------------------------------------------------------------------------------

export function credentialsPath(): string {
	return join(process.env.SHARABLE_CONFIG_DIR ?? join(homedir(), '.config', 'sharable'), 'credentials.json');
}

export async function loadCredentials(): Promise<Credentials> {
	if (process.env.SHARABLE_TOKEN) {
		return {
			url: process.env.SHARABLE_URL ?? 'http://localhost:4000',
			token: process.env.SHARABLE_TOKEN,
			workspace: process.env.SHARABLE_WORKSPACE,
		};
	}
	try {
		return JSON.parse(await readFile(credentialsPath(), 'utf8'));
	} catch {
		throw new CliError('Not signed in. Run `sharable login`.');
	}
}

export async function login(
	url: string,
	email: string,
	password: string,
	fetchImpl: FetchLike = (u, i) => fetch(u, i),
): Promise<Credentials> {
	const res = await fetchImpl(`${url}/api/auth/sign-in/email`, {
		method: 'POST',
		// Not a browser: name the server's own origin, which its CSRF check trusts (Node's fetch sends fetch metadata).
		headers: { 'content-type': 'application/json', origin: new URL(url).origin },
		body: JSON.stringify({ email, password }),
	});
	const token = res.headers.get('set-auth-token');
	if (!res.ok || !token) throw new CliError('That email and password did not match.');
	const creds: Credentials = { url, token };
	await mkdir(dirname(credentialsPath()), { recursive: true });
	await writeFile(credentialsPath(), JSON.stringify(creds, null, 2), { mode: 0o600 });
	return creds;
}

// Packages --------------------------------------------------------------------------------------

interface FolderState {
	app: string;
	workspace: string;
	url: string;
	version?: number;
}

const STATE_DIR = '.sharable';
const STATE = join(STATE_DIR, 'app.json');
/** Files the package owns; anything else in the folder (notes, node_modules) is left alone. */
const OWNED =
	/^(sharable\.yaml|sharable\.lock\.yaml|README\.md|(tables|record-types|views|queries|pages|pipelines|connectors)\/[^/]+\.yaml|(functions|components)\/[^/]+\.(yaml|tsx?|test\.ts)|shared\/.+\.yaml)$/;

async function listFiles(dir: string, base = dir): Promise<string[]> {
	const out: string[] = [];
	for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
		if (['node_modules', STATE_DIR, '.git'].includes(e.name)) continue;
		const full = join(dir, e.name);
		if (e.isDirectory()) out.push(...(await listFiles(full, base)));
		else out.push(relative(base, full).split(sep).join('/'));
	}
	return out;
}

export async function pull(
	api: Api,
	app: string,
	dir: string,
	opts: { version?: number } = {},
): Promise<{ written: number; removed: number; version?: number }> {
	const ws = await api.workspace();
	const q = opts.version ? `?version=${opts.version}` : '';
	const pkg = await api.request<{ files: Record<string, string>; version?: number }>(
		'GET',
		`/api/admin/v1/w/${ws}/apps/${app}/package${q}`,
	);
	await mkdir(dir, { recursive: true });
	let removed = 0;
	for (const f of await listFiles(dir)) {
		if (OWNED.test(f) && !(f in pkg.files)) {
			await rm(join(dir, f));
			removed++;
		}
	}
	for (const [path, content] of Object.entries(pkg.files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	const state: FolderState = { app, workspace: ws, url: api.creds.url, version: pkg.version };
	await mkdir(join(dir, STATE_DIR), { recursive: true });
	await writeFile(join(dir, STATE), JSON.stringify(state, null, 2));
	return { written: Object.keys(pkg.files).length, removed, version: pkg.version };
}

export async function push(
	api: Api,
	dir: string,
): Promise<{
	app: string;
	changed: { kind: string; name: string; created: boolean }[];
	errors: { path: string; message: string }[];
}> {
	let state: FolderState;
	try {
		state = JSON.parse(await readFile(join(dir, STATE), 'utf8'));
	} catch {
		throw new CliError(`${dir} is not an app folder. Run \`sharable pull <app>\` first.`);
	}
	const files: Record<string, string> = {};
	for (const f of await listFiles(dir)) if (OWNED.test(f)) files[f] = await readFile(join(dir, f), 'utf8');
	return api.request('POST', `/api/admin/v1/w/${state.workspace}/apps/${state.app}/package`, { files });
}

export async function publish(api: Api, app: string, note?: string) {
	const ws = await api.workspace();
	return api.request<{ version: { number: number }; impact: { appName: string; summary: string }[] }>(
		'POST',
		`/api/admin/v1/w/${ws}/apps/${app}/publish`,
		{ note },
	);
}

export async function apps(api: Api) {
	const ws = await api.workspace();
	return (await api.request<{ items: { slug: string; name: string }[] }>('GET', `/api/w/${ws}/apps`)).items;
}

export interface CliDeletePlan {
	app: { id: string; slug: string; name: string; published: boolean };
	canDelete: boolean;
	blockers: { code: string; message: string; tables?: string[] }[];
	willDelete: {
		tables: { name: string; label: string; storage: string; recordCount: number }[];
		assets: { kind: string; name: string; label: string }[];
		versions: number;
		peopleWithAccess: number;
		recordGrants: number;
		apiKeys: number;
		webhooks: number;
		customDomains: string[];
		githubRepo?: string;
		conversations: number;
		runningLongTasks: number;
	};
	willKeep: { kind: string; name: string; label: string; reasons: string[] }[];
}

export async function planDeleteApp(api: Api, app: string, opts: { keepTables?: string[] } = {}) {
	const ws = await api.workspace();
	const q = opts.keepTables?.length ? `?keepTables=${encodeURIComponent(opts.keepTables.join(','))}` : '';
	return api.request<CliDeletePlan>('GET', `/api/admin/v1/w/${ws}/apps/${encodeURIComponent(app)}/delete-plan${q}`);
}

export async function deleteApp(api: Api, app: string, opts: { confirm: string; keepTables?: string[] }) {
	const ws = await api.workspace();
	return api.request<{
		deleted: true;
		app: { id: string; slug: string; name: string };
		deletedAssets: { kind: string; name: string }[];
		keptAssets: { kind: string; name: string; reasons: string[] }[];
		recordCounts: Record<string, number>;
		detachedDomains: string[];
	}>('DELETE', `/api/admin/v1/w/${ws}/apps/${encodeURIComponent(app)}`, {
		confirm: opts.confirm,
		...(opts.keepTables?.length ? { keepTables: opts.keepTables } : {}),
	});
}

export * from './feedback.ts';
export * from './typegen.ts';
