/**
 * The test runner for function tests (spec §9.8 step 7), with Vitest's API: `describe`, `it`/`test`, `beforeEach`,
 * `expect`. Function bundles map `import … from 'vitest'` here, so tests run inside the function's own sandbox
 * (Lambda or the local child process) on the test host, never in the platform's process.
 */

export interface TestResult {
	name: string;
	ok: boolean;
	error?: string;
	ms: number;
}

type Fn = () => unknown | Promise<unknown>;
interface Suite {
	name: string;
	tests: { name: string; fn: Fn }[];
	before: Fn[];
	suites: Suite[];
}

const root: Suite = { name: '', tests: [], before: [], suites: [] };
let current = root;

export function describe(name: string, body: () => void): void {
	const suite: Suite = { name, tests: [], before: [], suites: [] };
	current.suites.push(suite);
	const parent = current;
	current = suite;
	try {
		body();
	} finally {
		current = parent;
	}
}

export function it(name: string, fn: Fn): void {
	current.tests.push({ name, fn });
}
export const test = it;

export function beforeEach(fn: Fn): void {
	current.before.push(fn);
}

/** Run every registered test, in order. */
export async function runRegisteredTests(timeoutMs = 10_000): Promise<TestResult[]> {
	const out: TestResult[] = [];
	const walk = async (s: Suite, prefix: string[], before: Fn[]) => {
		const path = s.name ? [...prefix, s.name] : prefix;
		const hooks = [...before, ...s.before];
		for (const t of s.tests) {
			const started = Date.now();
			try {
				for (const h of hooks) await h();
				await Promise.race([
					Promise.resolve().then(t.fn),
					new Promise((_, reject) =>
						setTimeout(() => reject(new Error(`Took longer than ${timeoutMs} ms.`)), timeoutMs),
					),
				]);
				out.push({ name: [...path, t.name].join(' › '), ok: true, ms: Date.now() - started });
			} catch (e) {
				out.push({
					name: [...path, t.name].join(' › '),
					ok: false,
					error: e instanceof Error ? e.message : String(e),
					ms: Date.now() - started,
				});
			}
		}
		for (const child of s.suites) await walk(child, path, hooks);
	};
	await walk(root, [], []);
	root.tests = [];
	root.suites = [];
	root.before = [];
	return out;
}

// ---------------------------------------------------------------------------------------------
// expect
// ---------------------------------------------------------------------------------------------

function show(v: unknown): string {
	try {
		return typeof v === 'string' ? JSON.stringify(v) : (JSON.stringify(v) ?? String(v));
	} catch {
		return String(v);
	}
}

export function equal(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
	if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
	const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
	if (ka.length !== kb.length) return false;
	return ka.every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function matchesObject(actual: unknown, expected: unknown): boolean {
	if (typeof expected !== 'object' || expected === null) return equal(actual, expected);
	if (typeof actual !== 'object' || actual === null) return false;
	if (Array.isArray(expected))
		return (
			Array.isArray(actual) &&
			actual.length === expected.length &&
			expected.every((e, i) => matchesObject(actual[i], e))
		);
	return Object.entries(expected).every(([k, v]) => matchesObject((actual as Record<string, unknown>)[k], v));
}

type Matchers = {
	toBe(v: unknown): void;
	toEqual(v: unknown): void;
	toStrictEqual(v: unknown): void;
	toMatchObject(v: unknown): void;
	toBeTruthy(): void;
	toBeFalsy(): void;
	toBeNull(): void;
	toBeUndefined(): void;
	toBeDefined(): void;
	toContain(v: unknown): void;
	toHaveLength(n: number): void;
	toBeGreaterThan(n: number): void;
	toBeGreaterThanOrEqual(n: number): void;
	toBeLessThan(n: number): void;
	toBeLessThanOrEqual(n: number): void;
	toBeCloseTo(n: number, digits?: number): void;
	toThrow(match?: string | RegExp): void;
};

function matchers(actual: unknown, negate: boolean): Matchers {
	const check = (pass: boolean, message: string) => {
		if (pass === negate) throw new Error(negate ? `Expected not: ${message}` : message);
	};
	const num = () => Number(actual);
	return {
		toBe: (v) => check(Object.is(actual, v), `expected ${show(actual)} to be ${show(v)}`),
		toEqual: (v) => check(equal(actual, v), `expected ${show(actual)} to equal ${show(v)}`),
		toStrictEqual: (v) => check(equal(actual, v), `expected ${show(actual)} to equal ${show(v)}`),
		toMatchObject: (v) => check(matchesObject(actual, v), `expected ${show(actual)} to match ${show(v)}`),
		toBeTruthy: () => check(Boolean(actual), `expected ${show(actual)} to be truthy`),
		toBeFalsy: () => check(!actual, `expected ${show(actual)} to be falsy`),
		toBeNull: () => check(actual === null, `expected ${show(actual)} to be null`),
		toBeUndefined: () => check(actual === undefined, `expected ${show(actual)} to be undefined`),
		toBeDefined: () => check(actual !== undefined, 'expected a value'),
		toContain: (v) =>
			check(
				typeof actual === 'string'
					? actual.includes(String(v))
					: Array.isArray(actual) && actual.some((x) => equal(x, v)),
				`expected ${show(actual)} to contain ${show(v)}`,
			),
		toHaveLength: (n) =>
			check(
				(actual as { length?: number })?.length === n,
				`expected length ${n}, got ${(actual as { length?: number })?.length}`,
			),
		toBeGreaterThan: (n) => check(num() > n, `expected ${show(actual)} > ${n}`),
		toBeGreaterThanOrEqual: (n) => check(num() >= n, `expected ${show(actual)} >= ${n}`),
		toBeLessThan: (n) => check(num() < n, `expected ${show(actual)} < ${n}`),
		toBeLessThanOrEqual: (n) => check(num() <= n, `expected ${show(actual)} <= ${n}`),
		toBeCloseTo: (n, digits = 2) =>
			check(Math.abs(num() - n) < 10 ** -digits / 2, `expected ${show(actual)} to be close to ${n}`),
		toThrow: (match) => {
			let threw = false;
			let message = '';
			try {
				(actual as () => unknown)();
			} catch (e) {
				threw = true;
				message = e instanceof Error ? e.message : String(e);
			}
			const ok =
				threw && (match === undefined || (typeof match === 'string' ? message.includes(match) : match.test(message)));
			check(ok, threw ? `threw "${message}"` : 'expected it to throw');
		},
	};
}

type Expect = Matchers & {
	not: Matchers;
	resolves: { [K in keyof Matchers]: (...a: Parameters<Matchers[K]>) => Promise<void> };
	rejects: { [K in keyof Matchers]: (...a: Parameters<Matchers[K]>) => Promise<void> };
};

export function expect(actual: unknown): Expect {
	const later = (settle: () => Promise<unknown>) =>
		new Proxy({} as Expect['resolves'], {
			get:
				(_t, key: string) =>
				async (...args: unknown[]) => {
					const v = await settle();
					(matchers(v, false) as unknown as Record<string, (...a: unknown[]) => void>)[key](...args);
				},
		});
	return {
		...matchers(actual, false),
		not: matchers(actual, true),
		resolves: later(() => Promise.resolve(actual)),
		rejects: later(async () => {
			try {
				await actual;
			} catch (e) {
				return () => {
					throw e;
				};
			}
			throw new Error('expected it to reject');
		}),
	};
}
