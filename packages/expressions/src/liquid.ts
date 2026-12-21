/**
 * Liquid text templates (spec §5.5): record titles, subtitles and `template` value sources.
 * Output is HTML-escaped and the filters are a fixed allow-list. There is no file system access.
 */
import { Liquid } from 'liquidjs';

export const LIQUID_FILTERS = [
	'date',
	'number',
	'currency',
	'percent',
	'default',
	'truncate',
	'upcase',
	'downcase',
] as const;
const ALLOWED_TAGS = new Set([
	'if',
	'unless',
	'elsif',
	'else',
	'case',
	'when',
	'for',
	'assign',
	'capture',
	'raw',
	'comment',
]);

export interface LiquidOptions {
	locale?: string;
	/** Default ISO currency code for the `currency` filter when none is given. */
	currencyCode?: string;
	timeZone?: string;
}

function makeEngine(): Liquid {
	const engine = new Liquid({
		outputEscape: 'escape',
		strictFilters: true,
		strictVariables: false,
		ownPropertyOnly: true,
		templates: {},
		jsTruthy: false,
	});
	for (const name of Object.keys(engine.filters)) {
		if (!(LIQUID_FILTERS as readonly string[]).includes(name) || name === 'date') engine.unregisterFilter(name);
	}
	for (const name of Object.keys(engine.tags)) {
		if (!ALLOWED_TAGS.has(name)) delete (engine.tags as Record<string, unknown>)[name];
	}
	return engine;
}

const engine = makeEngine();
let current: Required<LiquidOptions> = { locale: 'en-US', currencyCode: 'USD', timeZone: 'UTC' };

engine.registerFilter('number', (v: unknown, digits?: number) => {
	const n = toNumber(v);
	if (n === null) return '';
	return new Intl.NumberFormat(current.locale, {
		maximumFractionDigits: digits ?? 2,
		minimumFractionDigits: digits ?? 0,
	}).format(n);
});
engine.registerFilter('currency', (v: unknown, code?: string) => {
	const n = toNumber(v);
	if (n === null) return '';
	return new Intl.NumberFormat(current.locale, { style: 'currency', currency: code ?? current.currencyCode }).format(n);
});
engine.registerFilter('percent', (v: unknown, digits?: number) => {
	const n = toNumber(v);
	if (n === null) return '';
	return `${new Intl.NumberFormat(current.locale, {
		maximumFractionDigits: digits ?? 1,
		minimumFractionDigits: digits ?? 0,
	}).format(n)}%`;
});
/** `date` takes a preset ('short' | 'medium' | 'long' | 'iso') rather than strftime, so output is locale-aware. */
engine.registerFilter('date', (v: unknown, style: string = 'medium') => {
	if (v === null || v === undefined || v === '') return '';
	const s = String(v);
	const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
	const d = new Date(isDateOnly ? `${s}T00:00:00Z` : s);
	if (Number.isNaN(d.getTime())) return s;
	if (style === 'iso') return isDateOnly ? s : d.toISOString();
	const dateStyle = (['short', 'medium', 'long', 'full'].includes(style) ? style : 'medium') as 'short';
	return new Intl.DateTimeFormat(current.locale, {
		dateStyle,
		...(isDateOnly ? { timeZone: 'UTC' } : { timeStyle: 'short', timeZone: current.timeZone }),
	}).format(d);
});

function toNumber(v: unknown): number | null {
	if (v === null || v === undefined || v === '') return null;
	const n = typeof v === 'number' ? v : Number(v);
	return Number.isFinite(n) ? n : null;
}

export interface TemplateCheck {
	valid: boolean;
	error?: string;
	variables: string[];
}

/** Parse a template and list the top-level variables it reads. */
export function checkTemplate(template: string): TemplateCheck {
	try {
		engine.parse(template);
		const variables = engine.variablesSync(template).map((v) => String(v).split('.')[0]);
		return { valid: true, variables: [...new Set(variables)] };
	} catch (e) {
		return { valid: false, error: (e as Error).message.split('\n')[0], variables: [] };
	}
}

/** Render synchronously. Errors render as an empty string, never thrown to the user. */
export function renderTemplate(template: string, vars: Record<string, unknown>, options: LiquidOptions = {}): string {
	const previous = current;
	current = { ...current, ...options } as Required<LiquidOptions>;
	try {
		return engine.parseAndRenderSync(template, vars);
	} catch {
		return '';
	} finally {
		current = previous;
	}
}
