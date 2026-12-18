/**
 * The address holds the state (§11.6.5): everything that decides what a screen shows lives in its URL, so a copied
 * link opens exactly the same screen. Lists, their sort, the calendar's span and day, dashboard filters and the
 * record open in the peek panel are all here. Lists inside a page or a record use the same keys behind a prefix
 * (`b0-1.q=`, `peek.s2.sort=`), so several lists on one screen keep their own state.
 *
 * Writes compose: the router's own setter works from the address as it was at the last render, so two writes in one
 * event would lose the first. Each write here starts from the previous one until the router catches up.
 */
import type { SortSpec } from '@sharablework/metadata';
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

let pending: { from: string; next: string } | undefined;

/** Write to the address, composing with writes not yet rendered. `replace` (the default) keeps Back for pages. */
export function useAddressWriter() {
	const [params, setParams] = useSearchParams();
	return useCallback(
		(change: (next: URLSearchParams) => void, opts: { replace?: boolean } = {}) => {
			const from = params.toString();
			const next = new URLSearchParams(pending && pending.from === from ? pending.next : from);
			const before = next.toString();
			change(next);
			const after = next.toString();
			if (after === before) return;
			pending = { from, next: after };
			setParams(next, { replace: opts.replace ?? true });
		},
		[params, setParams],
	);
}

export interface Address {
	get(key: string): string | undefined;
	/** Set several keys at once; `undefined` or '' removes a key. */
	set(values: Record<string, string | undefined>): void;
	/** Remove every key of this scope. */
	clear(): void;
}

/** Keys of one part of the screen. `scope` prefixes them, as `<scope>.<key>`. */
export function useAddress(scope?: string): Address {
	const [params] = useSearchParams();
	const write = useAddressWriter();
	const prefix = scope ? `${scope}.` : '';
	return useMemo(
		() => ({
			get: (k) => params.get(prefix + k) ?? undefined,
			set: (values) =>
				write((n) => {
					for (const [k, v] of Object.entries(values)) {
						if (v) n.set(prefix + k, v);
						else n.delete(prefix + k);
					}
				}),
			clear: () => write((n) => clearScope(n, scope)),
		}),
		[params, write, prefix, scope],
	);
}

/** Remove the keys of a scope (all keys starting `<scope>.`). Without a scope, nothing. */
export function clearScope(params: URLSearchParams, scope: string | undefined): void {
	if (!scope) return;
	for (const k of [...params.keys()]) if (k.startsWith(`${scope}.`)) params.delete(k);
}

/** `stage,amount:desc`: fields in order, `:desc` where descending. */
export function formatSort(sort: SortSpec[] | undefined): string | undefined {
	if (!sort?.length) return undefined;
	return sort.map((s) => (s.direction === 'desc' ? `${s.field}:desc` : s.field)).join(',');
}

/** The sort in an address; fields the data type doesn't have are dropped (an old link after a field was removed). */
export function parseSort(raw: string | undefined, fields?: { name: string }[]): SortSpec[] | undefined {
	if (!raw) return undefined;
	const out = raw
		.split(',')
		.map((part) => {
			const [field = '', dir] = part.split(':');
			return { field, direction: dir === 'desc' ? 'desc' : 'asc' } as SortSpec;
		})
		.filter((s) => s.field && (!fields || fields.some((f) => f.name === s.field)));
	return out.length ? out : undefined;
}

export function sameSort(a: SortSpec[] | undefined, b: SortSpec[] | undefined): boolean {
	return formatSort(a) === formatSort(b);
}

/** A calendar day in the address: `2026-12-14`, read as midnight UTC like the calendar's own days. */
export function parseDay(raw: string | undefined): Date | undefined {
	const m = raw?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!m) return undefined;
	const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	return Number.isNaN(d.getTime()) ? undefined : d;
}

export function formatDay(d: Date): string {
	return d.toISOString().slice(0, 10);
}

/**
 * The link to this screen for someone else: the same path and address under the app's shared root. In the preview
 * the root is the preview's, and the link points at the published app instead.
 */
export function linkToScreen(
	where: { origin: string; pathname: string; search: string },
	root: string,
	shareRoot = root,
	/** Who is copying it (a member id): replaces whoever passed it on before. */
	from?: string,
): string {
	const path = where.pathname.startsWith(root) ? shareRoot + where.pathname.slice(root.length) : where.pathname;
	const search = new URLSearchParams(where.search);
	// Design mode is the builder's own, never part of what they share.
	search.delete('edit');
	search.delete('from');
	if (from) search.set('from', from);
	const q = search.toString();
	return `${where.origin}${path}${q ? `?${q}` : ''}`;
}
