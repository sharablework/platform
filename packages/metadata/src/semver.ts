/**
 * Versions and ranges (§8.9): a subset of npm semver. Exact (`3.2.1`), caret (`^3`, `^3.2`), tilde (`~3.2`) and
 * `>=`. No prerelease versions. Plus the resolver, which picks one version of each asset per app.
 */

export type Level = 'patch' | 'minor' | 'major';
type V = [number, number, number];

export function parseVersion(v: string): V {
	const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
	if (!m) throw new Error(`Invalid version '${v}'`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isVersion(v: string): boolean {
	return /^\d+\.\d+\.\d+$/.test(v.trim());
}

export function compareVersions(a: string, b: string): number {
	const x = parseVersion(a);
	const y = parseVersion(b);
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
	return 0;
}

export function bump(v: string | undefined, level: Level): string {
	if (!v) return '1.0.0';
	const [a, b, c] = parseVersion(v);
	if (level === 'major') return `${a + 1}.0.0`;
	if (level === 'minor') return `${a}.${b + 1}.0`;
	return `${a}.${b}.${c + 1}`;
}

export function majorOf(v: string): number {
	return parseVersion(v)[0];
}

/** A range's lower bound and exclusive upper bound. */
function bounds(range: string): { lo: V; hi?: V; exact?: boolean } {
	const r = range.trim();
	const parts = (s: string): number[] => s.split('.').map(Number);
	if (r.startsWith('>=')) return { lo: pad(parts(r.slice(2))) };
	if (r.startsWith('^')) {
		const p = parts(r.slice(1));
		const lo = pad(p);
		if (lo[0] > 0 || p.length === 1) return { lo, hi: [lo[0] + 1, 0, 0] };
		if (lo[1] > 0 || p.length === 2) return { lo, hi: [0, lo[1] + 1, 0] };
		return { lo, hi: [0, 0, lo[2] + 1] };
	}
	if (r.startsWith('~')) {
		const p = parts(r.slice(1));
		const lo = pad(p);
		return p.length === 1 ? { lo, hi: [lo[0] + 1, 0, 0] } : { lo, hi: [lo[0], lo[1] + 1, 0] };
	}
	return { lo: parseVersion(r), exact: true };
}

function pad(p: number[]): V {
	if (p.some((n) => !Number.isInteger(n) || n < 0) || p.length < 1 || p.length > 3) throw new Error('Invalid range');
	return [p[0], p[1] ?? 0, p[2] ?? 0];
}

function cmp(a: V, b: V): number {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}

export function isRange(range: string): boolean {
	try {
		bounds(range);
		return true;
	} catch {
		return false;
	}
}

export function satisfies(version: string, range: string): boolean {
	const v = parseVersion(version);
	const b = bounds(range);
	if (b.exact) return cmp(v, b.lo) === 0;
	return cmp(v, b.lo) >= 0 && (!b.hi || cmp(v, b.hi) < 0);
}

export function maxSatisfying(versions: string[], ranges: string[]): string | undefined {
	return versions
		.filter((v) => ranges.every((r) => satisfies(v, r)))
		.sort(compareVersions)
		.at(-1);
}

export function caret(version: string): string {
	return `^${majorOf(version)}`;
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

export interface ResolveInput {
	/** The app's direct ranges: `uses`. */
	uses: { asset: string; range: string }[];
	/** Every published version of every asset, with the dependency ranges recorded on that version. */
	versions: Record<string, { version: string; dependencies: { asset: string; range: string }[] }[]>;
	/** The previous lock, kept for assets whose ranges conflict (§8.9). */
	previous?: Record<string, string>;
}

export interface ResolveConflict {
	asset: string;
	ranges: { from: string; range: string }[];
	kept?: string;
}

export interface ResolveResult {
	lock: Record<string, string>;
	conflicts: ResolveConflict[];
}

/**
 * Choose exactly one version per asset: the newest version that satisfies every range in the dependency graph.
 * Iterates to a fixed point, because a chosen version brings its own dependency ranges.
 */
export function resolveLock(input: ResolveInput): ResolveResult {
	const lock: Record<string, string> = {};
	const conflicts = new Map<string, ResolveConflict>();
	for (let round = 0; round < 20; round++) {
		const ranges = new Map<string, { from: string; range: string }[]>();
		const add = (asset: string, from: string, range: string) =>
			ranges.set(asset, [...(ranges.get(asset) ?? []), { from, range }]);
		for (const u of input.uses) add(u.asset, 'app', u.range);
		for (const [asset, version] of Object.entries(lock)) {
			const v = input.versions[asset]?.find((x) => x.version === version);
			for (const d of v?.dependencies ?? []) add(d.asset, `${asset}@${version}`, d.range);
		}
		const next: Record<string, string> = {};
		for (const [asset, rs] of ranges) {
			const all = (input.versions[asset] ?? []).map((v) => v.version);
			const chosen = maxSatisfying(
				all,
				rs.map((r) => r.range),
			);
			if (chosen) {
				next[asset] = chosen;
				conflicts.delete(asset);
				continue;
			}
			const kept = input.previous?.[asset];
			conflicts.set(asset, { asset, ranges: rs, ...(kept ? { kept } : {}) });
			if (kept) next[asset] = kept;
		}
		const same =
			Object.keys(next).length === Object.keys(lock).length && Object.entries(next).every(([k, v]) => lock[k] === v);
		Object.keys(lock).forEach((k) => {
			delete lock[k];
		});
		Object.assign(lock, next);
		if (same) break;
	}
	return { lock, conflicts: [...conflicts.values()] };
}
