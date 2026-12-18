/**
 * CEL for Sharable (spec §5.5). One implementation for browser and server.
 *
 * Library: @marcbachmann/cel-js (decision recorded in docs/decisions/0001-cel-library.md, D30).
 *
 * Two environments are used on purpose:
 * - a *checking* environment per variable schema, with typed variables, so that definitions are type-checked
 *   against the table schema when they are validated;
 * - one shared *evaluation* environment where every variable is `dyn`, because every field can be `null`
 *   (§5.5 "Nulls") and typed variables reject `null` values. Evaluation errors are mapped per context by
 *   `evaluateIn` and never thrown to the user.
 */
import { Environment, parse } from '@marcbachmann/cel-js';

/** CEL type names used by the semantic contract (§5.5). */
export type CelType = 'string' | 'double' | 'bool' | 'timestamp' | 'list<string>' | 'map' | 'list<map>' | 'dyn';

/** Variable declarations for a check: name → CEL type. Nested maps declare a structured variable. */
export type CelSchema = { [name: string]: CelType | CelSchema };

export interface CelOptions {
	/** IANA time zone used by `today()` and by `date` values. Defaults to UTC. */
	timeZone?: string;
	/** The current instant; tests pass a fixed value. Defaults to `new Date()`. */
	now?: Date;
}

export interface CheckResult {
	valid: boolean;
	/** The CEL type of the result, when valid. */
	type?: string;
	error?: { message: string; start?: number; end?: number };
	/** True when the expression calls `today()` or `now()` (§5.5 "Volatile formulas"). */
	volatile: boolean;
	/** Free identifiers the expression reads (variable names, before any `.` access). */
	identifiers: string[];
}

export type EvalResult = { ok: true; value: unknown } | { ok: false; error: string };

/** How an evaluation error is treated, per §5.5 "Nulls". */
export type EvalContext = 'validation' | 'visibility' | 'formula' | 'default' | 'policy';

const LIB_TIMESTAMP = 'google.protobuf.Timestamp';
const VOLATILE_FUNCTIONS = new Set(['today', 'now']);

function libType(t: CelType): string {
	switch (t) {
		case 'timestamp':
			return LIB_TIMESTAMP;
		case 'list<map>':
			return 'list<map>';
		default:
			return t;
	}
}

/** Midnight today in `timeZone`, as a UTC instant. */
export function startOfDay(date: Date, timeZone = 'UTC'): Date {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(date);
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
	return zonedMidnight(`${get('year')}-${get('month')}-${get('day')}`, timeZone);
}

/** The UTC instant of 00:00 on calendar day `ymd` (YYYY-MM-DD) in `timeZone`. */
export function zonedMidnight(ymd: string, timeZone = 'UTC'): Date {
	const utcGuess = new Date(`${ymd}T00:00:00Z`);
	if (timeZone === 'UTC') return utcGuess;
	// Offset of the zone at that instant, then correct once (handles DST edges well enough for day precision).
	const offset = zoneOffsetMs(utcGuess, timeZone);
	const candidate = new Date(utcGuess.getTime() - offset);
	const offset2 = zoneOffsetMs(candidate, timeZone);
	return offset2 === offset ? candidate : new Date(utcGuess.getTime() - offset2);
}

function zoneOffsetMs(at: Date, timeZone: string): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	}).formatToParts(at);
	const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
	return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

// ---------------------------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------------------------

/** Per-evaluation clock, read by today()/now(). Evaluation is synchronous, so a module slot is safe. */
let clock: { now: Date; timeZone: string } = { now: new Date(), timeZone: 'UTC' };

const NULLABLE_TYPES = ['string', 'double', 'bool', LIB_TIMESTAMP, 'list<string>', 'list<map>', 'map', 'int'];
const ARITH: Record<string, (a: number, b: number) => number> = {
	'+': (a, b) => a + b,
	'-': (a, b) => a - b,
	'*': (a, b) => a * b,
	'/': (a, b) => a / b,
};

function registerCommon(env: Environment): Environment {
	// Every field can be null: allow `x == null` / `x != null` for every field type (§5.5).
	// Registering `==` also provides `!=`; the library may add the mirrored order itself, so ignore duplicates.
	for (const t of NULLABLE_TYPES) {
		tryRegister(() => env.registerOperator(`${t} == null`, (a: unknown) => a === null));
		tryRegister(() => env.registerOperator(`null == ${t}`, (_: unknown, b: unknown) => b === null));
	}
	// Numbers are doubles (§5.5), but authors write integer literals: `amount * 2` must work.
	for (const [op, fn] of Object.entries(ARITH)) {
		env.registerOperator(`double ${op} int`, (a: number, b: bigint) => fn(a, Number(b)));
		env.registerOperator(`int ${op} double`, (a: bigint, b: number) => fn(Number(a), b));
	}
	env.registerFunction(`today(): ${LIB_TIMESTAMP}`, () => startOfDay(clock.now, clock.timeZone));
	env.registerFunction(`now(): ${LIB_TIMESTAMP}`, () => new Date(clock.now.getTime()));
	env.registerFunction(`daysBetween(${LIB_TIMESTAMP}, ${LIB_TIMESTAMP}): int`, (a: Date, b: Date) =>
		BigInt(Math.round((b.getTime() - a.getTime()) / 86_400_000)),
	);
	env.registerFunction('isEmpty(dyn): bool', (x: unknown) => isEmptyValue(x));
	env.registerFunction('round(double, int): double', (x: number, digits: bigint) => {
		const f = 10 ** Number(digits);
		return Math.round(x * f) / f;
	});
	env.registerFunction('round(int, int): double', (x: bigint, _digits: bigint) => Number(x));
	return env;
}

function tryRegister(fn: () => unknown): void {
	try {
		fn();
	} catch (e) {
		if (!String((e as Error).message).includes('already registered')) throw e;
	}
}

export function isEmptyValue(x: unknown): boolean {
	if (x === null || x === undefined) return true;
	if (typeof x === 'string') return x.trim().length === 0;
	if (Array.isArray(x)) return x.length === 0;
	if (x instanceof Map) return x.size === 0;
	// A date is a value, not a container: it has no own keys but is never empty.
	if (x instanceof Date) return Number.isNaN(x.getTime());
	if (typeof x === 'object') return Object.keys(x as object).length === 0;
	return false;
}

const evalEnv = registerCommon(new Environment({ unlistedVariablesAreDyn: true, homogeneousAggregateLiterals: false }));

const checkEnvCache = new Map<string, Environment>();

function checkEnvFor(schema: CelSchema): Environment {
	const key = JSON.stringify(schema);
	const cached = checkEnvCache.get(key);
	if (cached) return cached;
	const env = registerCommon(new Environment({ homogeneousAggregateLiterals: false }));
	for (const [name, type] of Object.entries(schema)) {
		if (typeof type === 'string') env.registerVariable(name, libType(type));
		else env.registerVariable({ name, schema: toLibSchema(type) });
	}
	if (checkEnvCache.size > 500) checkEnvCache.clear();
	checkEnvCache.set(key, env);
	return env;
}

type LibSchema = { [key: string]: string | LibSchema };
function toLibSchema(schema: CelSchema): LibSchema {
	const out: LibSchema = {};
	for (const [k, v] of Object.entries(schema)) out[k] = typeof v === 'string' ? libType(v) : toLibSchema(v);
	return out;
}

// ---------------------------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------------------------

interface AstNode {
	op: string;
	args: unknown;
	start?: number;
	end?: number;
}

function isNode(x: unknown): x is AstNode {
	return typeof x === 'object' && x !== null && 'op' in x && 'args' in x;
}

function walk(node: unknown, visit: (n: AstNode) => void): void {
	if (Array.isArray(node)) {
		for (const n of node) walk(n, visit);
		return;
	}
	if (!isNode(node)) return;
	visit(node);
	walk(node.args, visit);
}

export interface Analysis {
	identifiers: { name: string; start: number; end: number }[];
	calls: string[];
}

/** Parse and list identifiers and function calls. Throws a ParseError-like Error on bad syntax. */
export function analyze(expression: string): Analysis {
	const compiled = parse(expression) as unknown as { ast: unknown };
	const identifiers: Analysis['identifiers'] = [];
	const calls: string[] = [];
	const bound = new Set<string>();
	walk(compiled.ast, (n) => {
		if (n.op === 'rcall' || n.op === 'call') {
			const args = n.args as unknown[];
			if (typeof args[0] === 'string') calls.push(args[0]);
			// Comprehension variables (e.g. `t` in `tags.exists(t, ...)`) are bound, not fields.
			const params = n.op === 'rcall' ? (args[2] as unknown[]) : undefined;
			const first = Array.isArray(params) ? params[0] : undefined;
			if (
				isNode(first) &&
				first.op === 'id' &&
				['exists', 'all', 'exists_one', 'map', 'filter'].includes(args[0] as string)
			) {
				bound.add(first.args as string);
			}
		}
		if (n.op === 'id' && typeof n.args === 'string') {
			identifiers.push({ name: n.args, start: n.start ?? 0, end: n.end ?? 0 });
		}
	});
	return { identifiers: identifiers.filter((i) => !bound.has(i.name)), calls };
}

/** Rewrite free identifiers, e.g. after a field rename. Unknown names are left as they are. */
export function renameIdentifiers(expression: string, renames: Record<string, string>): string {
	const { identifiers } = analyze(expression);
	let out = expression;
	for (const id of [...identifiers].sort((a, b) => b.start - a.start)) {
		const next = renames[id.name];
		if (next && next !== id.name) out = out.slice(0, id.start) + next + out.slice(id.end);
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Check and evaluate
// ---------------------------------------------------------------------------------------------

/**
 * Names CEL keeps for its own types. Fields are often called `type` (Salesforce's Case.Type), so a field with one of
 * these names is renamed, inside the expression only, to a name CEL accepts; people write `type` as they see it.
 */
const RESERVED = new Set([
	'type',
	'int',
	'uint',
	'double',
	'bool',
	'string',
	'bytes',
	'list',
	'map',
	'null_type',
	'google',
]);
const shieldName = (n: string) => `f__${n}`;
const shieldCache = new Map<string, string>();

/** The expression and names with any reserved field names renamed (`names` are the schema's or the variables'). */
function shield<T>(expression: string, names: Record<string, T>): { expression: string; names: Record<string, T> } {
	const reserved = Object.keys(names).filter((n) => RESERVED.has(n));
	if (!reserved.length) return { expression, names };
	const key = `${reserved.join(',')}\u0000${expression}`;
	let shielded = shieldCache.get(key);
	if (shielded === undefined) {
		shielded = renameIdentifiers(expression, Object.fromEntries(reserved.map((n) => [n, shieldName(n)])));
		if (shieldCache.size > 5000) shieldCache.clear();
		shieldCache.set(key, shielded);
	}
	const renamed: Record<string, T> = {};
	for (const [k, v] of Object.entries(names)) renamed[RESERVED.has(k) ? shieldName(k) : k] = v;
	return { expression: shielded, names: renamed };
}

/** Type-check `expression` against `schema`. Never throws. */
export function check(expression: string, schema: CelSchema, expected?: CelType): CheckResult {
	let analysis: Analysis;
	try {
		analysis = analyze(expression);
	} catch (e) {
		return { valid: false, error: errorOf(e), volatile: false, identifiers: [] };
	}
	const volatile = analysis.calls.some((c) => VOLATILE_FUNCTIONS.has(c));
	const identifiers = [...new Set(analysis.identifiers.map((i) => i.name))];
	try {
		const s = shield(expression, schema);
		const result = checkEnvFor(s.names).check(s.expression) as { valid: boolean; type?: unknown; error?: unknown };
		if (!result.valid) return { valid: false, error: errorOf(result.error), volatile, identifiers };
		const type = String(result.type);
		if (expected && !typeMatches(type, expected)) {
			return {
				valid: false,
				type,
				error: { message: `Expected the expression to return ${expected}, but it returns ${type}.` },
				volatile,
				identifiers,
			};
		}
		return { valid: true, type, volatile, identifiers };
	} catch (e) {
		return { valid: false, error: errorOf(e), volatile, identifiers };
	}
}

function typeMatches(actual: string, expected: CelType): boolean {
	if (expected === 'dyn' || actual === 'dyn' || actual.startsWith('dyn')) return true;
	if (expected === 'double') return actual === 'double' || actual === 'int';
	if (expected === 'timestamp') return actual === LIB_TIMESTAMP || actual === 'timestamp';
	return actual === libType(expected) || actual.startsWith(expected);
}

function errorOf(e: unknown): CheckResult['error'] {
	if (e && typeof e === 'object') {
		const err = e as { message?: string; summary?: string; range?: { start?: number; end?: number } };
		const message = err.summary ?? (err.message ?? String(e)).split('\n')[0];
		return { message, start: err.range?.start, end: err.range?.end };
	}
	return { message: String(e) };
}

const compiledCache = new Map<string, (vars: Record<string, unknown>) => unknown>();

function compiled(expression: string) {
	let fn = compiledCache.get(expression);
	if (!fn) {
		fn = evalEnv.parse(expression) as unknown as (vars: Record<string, unknown>) => unknown;
		if (compiledCache.size > 5000) compiledCache.clear();
		compiledCache.set(expression, fn);
	}
	return fn;
}

/** Evaluate with CEL-ready variables (see `toCelValue`). Never throws. */
export function evaluate(expression: string, vars: Record<string, unknown>, options: CelOptions = {}): EvalResult {
	const previous = clock;
	clock = { now: options.now ?? new Date(), timeZone: options.timeZone ?? 'UTC' };
	try {
		const s = shield(expression, vars);
		const value = compiled(s.expression)(s.names);
		return { ok: true, value: fromCel(value) };
	} catch (e) {
		return { ok: false, error: errorOf(e)?.message ?? String(e) };
	} finally {
		clock = previous;
	}
}

/**
 * Evaluate in a named context, applying the §5.5 null and error rules:
 * validation → invalid (false); visibleWhen/requiredWhen → false; formula/default → null; policy → true.
 */
export function evaluateIn(
	context: EvalContext,
	expression: string,
	vars: Record<string, unknown>,
	options: CelOptions = {},
): unknown {
	const r = evaluate(expression, vars, options);
	switch (context) {
		case 'validation':
		case 'visibility':
			return r.ok && r.value === true;
		case 'policy':
			return r.ok ? r.value === true : true;
		case 'formula':
		case 'default':
			return r.ok ? (r.value ?? null) : null;
	}
}

/** Convert a CEL result to plain JSON-friendly JS: bigint → number, Map → object. Dates stay Dates. */
export function fromCel(value: unknown): unknown {
	if (typeof value === 'bigint') return Number(value);
	if (value instanceof Date) return value;
	if (Array.isArray(value)) return value.map(fromCel);
	if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), fromCel(v)]));
	if (value && typeof value === 'object') {
		const v = value as { seconds?: unknown; nanos?: unknown; constructor?: { name?: string } };
		if (v.constructor?.name?.includes('Duration') && v.seconds !== undefined) {
			return Number(v.seconds) * 1000 + Math.round(Number(v.nanos ?? 0) / 1e6); // milliseconds
		}
	}
	return value;
}
