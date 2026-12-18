/**
 * Components (§9.4): render functions. They are checked like functions (types, then their tests in the sandbox),
 * and reach the browser as small scripts that a worker runs: a field's value in, a `DisplayValue` out.
 */
import { createHash } from 'node:crypto';
import type { ComponentDef, PathError } from '@sharablework/metadata';
import { bundleComponent, bundleRenderer, typeCheck } from './build.ts';

export interface ComponentCheck {
	ok: boolean;
	errors: PathError[];
	tests: { name: string; ok: boolean; error?: string }[];
}

export interface RendererScript {
	appliesTo: string[];
	/** The script: it sets `globalThis.__sharableRenderer`. */
	code: string;
	hash: string;
}

const scripts = new Map<string, Promise<{ ok: boolean; errors: PathError[]; code?: string }>>();

/** The browser script for a render function, built once per source. */
export async function rendererScript(c: ComponentDef): Promise<RendererScript | undefined> {
	if (c.kind !== 'renderer') return undefined;
	const hash = createHash('sha256').update(c.source).digest('hex').slice(0, 16);
	let b = scripts.get(hash);
	if (!b) {
		b = bundleRenderer(c.source);
		if (scripts.size > 200) scripts.clear();
		scripts.set(hash, b);
	}
	const r = await b;
	return r.ok && r.code ? { appliesTo: c.appliesTo, code: r.code, hash } : undefined;
}

/** A component's build key: its kind and code. */
export function componentKey(c: ComponentDef): string {
	return `component:${createHash('sha256')
		.update(`${c.kind}\0${c.source}\0${c.test ?? ''}`)
		.digest('hex')}`;
}

/** Use a bundle the build service made for a component, instead of building it here. */
export function primeComponentScript(c: ComponentDef, code: string): void {
	if (c.kind === 'ui') uiScripts.set(uiHash(c), Promise.resolve({ ok: true, errors: [], code }));
	else scripts.set(rendererHash(c), Promise.resolve({ ok: true, errors: [], code }));
}

const rendererHash = (c: ComponentDef) => createHash('sha256').update(c.source).digest('hex').slice(0, 16);
const uiHash = (c: ComponentDef) => createHash('sha256').update(`ui\0${c.source}`).digest('hex').slice(0, 16);

/** Type errors in the code and its tests, and whether it bundles for the browser. */
export async function checkComponentCode(c: ComponentDef): Promise<PathError[]> {
	const ui = c.kind === 'ui';
	const [types, b] = await Promise.all([
		typeCheck({ fn: { name: c.name, source: c.source, test: ui ? undefined : c.test }, types: '', tsx: ui }),
		ui ? bundleComponent(c.source) : bundleRenderer(c.source),
	]);
	return [...types, ...b.errors];
}

export interface ComponentScript {
	label: string;
	description?: string;
	/** The script: it hands the component to the frame's runtime. */
	code: string;
	hash: string;
	slots: string[];
	/** What it declares it may use through the bridge. */
	capabilities: { data?: Record<string, string[]>; actions?: string[] };
}

const uiScripts = new Map<string, Promise<{ ok: boolean; errors: PathError[]; code?: string }>>();

/** The frame script for a UI component, built once per source. */
export async function componentScript(c: ComponentDef): Promise<ComponentScript | undefined> {
	if (c.kind !== 'ui') return undefined;
	const hash = createHash('sha256').update(`ui\0${c.source}`).digest('hex').slice(0, 16);
	let b = uiScripts.get(hash);
	if (!b) {
		b = bundleComponent(c.source);
		if (uiScripts.size > 200) uiScripts.clear();
		uiScripts.set(hash, b);
	}
	const r = await b;
	return r.ok && r.code
		? {
				label: c.label,
				...(c.description ? { description: c.description } : {}),
				code: r.code,
				hash,
				slots: c.slots,
				capabilities: c.capabilities ?? {},
			}
		: undefined;
}
