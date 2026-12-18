/**
 * Editing in place (§7.9.2): a change shows at once and saves in the background. A refused change goes back and
 * says why; a record someone else changed meanwhile shows their value and offers to apply this change on top.
 * Deletes, moves and bulk changes offer Undo; every change can be undone with ⌘Z.
 */

import type { ResolvedRecordType } from '@sharablework/metadata';
import { ApiError, api, type ListPage, type RecordRow, type RecordSource } from '@sharablework/renderer';
import { notify, notifyUndo } from '@sharablework/ui';
import { type InfiniteData, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useRuntimeEnv } from './env.tsx';
import { recordTitle } from './util.ts';
import { errorWords } from './words.ts';

type Cached = ListPage | InfiniteData<ListPage> | RecordRow | undefined;

function sourceHeadersFor(src: RecordSource, more: Record<string, string> = {}) {
	return src.as ? { 'sharable-preview-as': src.as, ...more } : more;
}

/** Change one record everywhere it is cached (lists, pages of lists, the record itself); `null` removes it. */
export function patchCaches(
	qc: QueryClient,
	src: RecordSource,
	recordType: string,
	id: string,
	fn: (row: RecordRow) => RecordRow | null,
): void {
	qc.setQueriesData<Cached>({ queryKey: [src.key, recordType] }, (old) => {
		if (!old) return old;
		const mapItems = (items: RecordRow[]) => {
			let changed = false;
			const out: RecordRow[] = [];
			for (const r of items) {
				if (r.id !== id) {
					out.push(r);
					continue;
				}
				changed = true;
				const next = fn(r);
				if (next) out.push(next);
			}
			return changed ? out : items;
		};
		if ('pages' in old) {
			const inf = old as InfiniteData<ListPage>;
			const pages = inf.pages.map((p) => {
				const items = mapItems(p.items);
				return items === p.items
					? p
					: { ...p, items, total: p.total !== undefined && items.length < p.items.length ? p.total - 1 : p.total };
			});
			return { ...inf, pages };
		}
		if ('items' in old) {
			const page = old as ListPage;
			const items = mapItems(page.items);
			return items === page.items ? page : { ...page, items };
		}
		if ((old as RecordRow).id === id) return fn(old as RecordRow) ?? old;
		return old;
	});
}

/** Records just made here: they animate in (§7.9.3); records that arrive by scrolling or refreshing don't. */
const fresh = new Map<string, number>();
export function markFresh(id: string): void {
	fresh.set(id, Date.now());
}
export function isFresh(id: string): boolean {
	const t = fresh.get(id);
	if (t === undefined) return false;
	if (Date.now() - t > 4000) {
		fresh.delete(id);
		return false;
	}
	return true;
}

/** Records just changed by someone (or saved here): they flash once (`highlight`). */
const changed = new Map<string, number>();
export function markChanged(id: string): void {
	changed.set(id, Date.now());
}
export function changedAt(id: string): number | undefined {
	const t = changed.get(id);
	return t !== undefined && Date.now() - t < 2000 ? t : undefined;
}

/** What ⌘Z undoes: the last changes made here, newest last. */
const undoStack: { label: string; run: () => Promise<unknown> }[] = [];
export function pushUndo(label: string, run: () => Promise<unknown>): void {
	undoStack.push({ label, run });
	if (undoStack.length > 50) undoStack.shift();
}
export async function undoLast(): Promise<string | undefined> {
	const u = undoStack.pop();
	if (!u) return undefined;
	await u.run();
	return u.label;
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
/** After a burst of edits, read the lists again once (totals, sort order, computed fields). */
function refreshSoon(qc: QueryClient, src: RecordSource) {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(() => void qc.invalidateQueries({ queryKey: [src.key] }), 1200);
}

export interface EditResult {
	ok: boolean;
	row?: RecordRow;
	/** The message to show beside the field. */
	error?: string;
	/** Per-field messages, by field name. */
	fieldErrors?: Record<string, string>;
	/** The record trail a builder's refused change made (§7.11.3), for "See why". */
	trail?: string;
}

/** Values for an optimistic row: links show their titles while the save is on its way. */
export type DisplayValues = Record<string, unknown>;

/**
 * Saving records from a view. The view's name goes with each change, so its record trail can show which view it came
 * through (§12.9).
 */
export function useRecordEditor(rt: ResolvedRecordType, view?: string) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const src = env.source;
	const headersFor = (s: RecordSource, more: Record<string, string> = {}) =>
		sourceHeadersFor(s, view ? { 'sharable-view': view, ...more } : more);
	const seeWhy = (e: unknown) => {
		const trail = e instanceof ApiError ? e.trail : undefined;
		if (trail && env.inspect?.openTrail)
			return { action: { label: 'See why', onClick: () => env.inspect?.openTrail?.(trail) } };
		const href = trail && env.trailHref?.(trail);
		return href ? { action: { label: 'See why', onClick: () => window.location.assign(href) } } : {};
	};
	const base = `${src.base}/${rt.name}`;

	return useMemo(() => {
		const save = async (
			row: RecordRow,
			values: Record<string, unknown>,
			display: DisplayValues = values,
			opts: { undoable?: boolean; quiet?: boolean; label?: string } = {},
		): Promise<EditResult> => {
			const before: Record<string, unknown> = {};
			for (const k of Object.keys(values)) before[k] = row[k];
			patchCaches(qc, src, rt.name, row.id, (r) => ({ ...r, ...display }));
			try {
				const saved = await api.patch<RecordRow>(`${base}/${row.id}`, values, {
					headers: headersFor(src, { 'if-match': `"${row.version}"` }),
				});
				patchCaches(qc, src, rt.name, row.id, () => saved);
				markChanged(row.id);
				refreshSoon(qc, src);
				const undoValues = Object.fromEntries(
					Object.entries(before).map(([k, v]) => [
						k,
						v && typeof v === 'object' && !Array.isArray(v) && 'id' in (v as object)
							? (v as { id: string }).id
							: Array.isArray(v)
								? v.map((x) => (x && typeof x === 'object' && 'id' in x ? (x as { id: string }).id : x))
								: v,
					]),
				);
				const undo = async () => {
					const current = await api.get<RecordRow>(`${base}/${row.id}`, { headers: headersFor(src) });
					const back = await api.patch<RecordRow>(`${base}/${row.id}`, undoValues, {
						headers: headersFor(src, { 'if-match': `"${current.version}"` }),
					});
					patchCaches(qc, src, rt.name, row.id, () => back);
					markChanged(row.id);
					refreshSoon(qc, src);
				};
				const label = opts.label ?? `Changed ${recordTitle(rt, saved)}`;
				pushUndo(label, undo);
				if (opts.undoable) notifyUndo(label, undo);
				return { ok: true, row: saved };
			} catch (e) {
				if (e instanceof ApiError && e.status === 409) {
					// Someone else changed it: show theirs, offer to apply this change on top.
					const theirs = await api
						.get<RecordRow>(`${base}/${row.id}`, { headers: headersFor(src) })
						.catch(() => undefined);
					if (theirs) patchCaches(qc, src, rt.name, row.id, () => theirs);
					markChanged(row.id);
					notify(`Someone else just changed ${recordTitle(rt, theirs ?? row)}`, {
						description: 'You now see their version.',
						tone: 'warning',
						duration: 10_000,
						...(theirs
							? { action: { label: 'Apply mine', onClick: () => void save(theirs, values, display, opts) } }
							: {}),
					});
					return { ok: false, error: 'Someone else changed this. You now see their version.' };
				}
				patchCaches(qc, src, rt.name, row.id, (r) => ({ ...r, ...before }));
				const fieldErrors: Record<string, string> = {};
				if (e instanceof ApiError) for (const x of e.errors) if (x.path) fieldErrors[x.path] = x.message;
				const error = errorWords(e);
				if (!opts.quiet) notify(`Couldn't save: ${error}`, { tone: 'danger', ...seeWhy(e) });
				return { ok: false, error, fieldErrors, ...(e instanceof ApiError && e.trail ? { trail: e.trail } : {}) };
			}
		};

		const remove = async (row: RecordRow, opts: { undoable?: boolean } = { undoable: true }): Promise<boolean> => {
			const title = recordTitle(rt, row);
			// `exit`: the row fades out (120 ms), then leaves the list.
			patchCaches(qc, src, rt.name, row.id, (r) => ({ ...r, __leaving: true }));
			await new Promise((r) => setTimeout(r, 170));
			patchCaches(qc, src, rt.name, row.id, () => null);
			try {
				await api.delete(`${base}/${row.id}`, { headers: headersFor(src) });
				refreshSoon(qc, src);
				const undo = async () => {
					await api.post(`${base}/${row.id}/restore`, undefined, { headers: headersFor(src) });
					markFresh(row.id);
					await qc.invalidateQueries({ queryKey: [src.key] });
				};
				pushUndo(`Deleted ${title}`, undo);
				if (opts.undoable) notifyUndo(`Deleted ${title}`, undo);
				return true;
			} catch (e) {
				await qc.invalidateQueries({ queryKey: [src.key] });
				notify(`Couldn't delete ${title}`, { tone: 'danger', description: errorWords(e) });
				return false;
			}
		};

		const create = async (values: Record<string, unknown>): Promise<EditResult> => {
			try {
				const row = await api.post<RecordRow>(base, values, { headers: headersFor(src) });
				markFresh(row.id);
				await qc.invalidateQueries({ queryKey: [src.key] });
				pushUndo(`Added ${recordTitle(rt, row)}`, async () => {
					await api.delete(`${base}/${row.id}`, { headers: headersFor(src) });
					await qc.invalidateQueries({ queryKey: [src.key] });
				});
				return { ok: true, row };
			} catch (e) {
				const fieldErrors: Record<string, string> = {};
				if (e instanceof ApiError) for (const x of e.errors) if (x.path) fieldErrors[x.path] = x.message;
				return {
					ok: false,
					error: errorWords(e),
					fieldErrors,
					...(e instanceof ApiError && e.trail ? { trail: e.trail } : {}),
				};
			}
		};

		const restore = async (row: RecordRow) => {
			await api.post(`${base}/${row.id}/restore`, undefined, { headers: headersFor(src) });
			markFresh(row.id);
			await qc.invalidateQueries({ queryKey: [src.key] });
		};

		return { save, remove, create, restore };
	}, [qc, src, base, rt]);
}
