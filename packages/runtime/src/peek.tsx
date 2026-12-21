/**
 * The peek panel (§7.9.1): opening a record from a list shows it beside the list, with the full page one click away.
 * Which record is open lives in the address (`?open=<data type>:<id>`), so a copied link opens the same thing.
 * Lists say which records they show, in order, so arrow keys move through them with the panel open.
 */

import { viewTransition } from '@sharablework/ui';
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from 'react';
import { Link, type LinkProps, useSearchParams } from 'react-router';
import { clearScope, useAddressWriter } from './address.ts';

export interface PeekTarget {
	recordType: string;
	id: string;
}

export function parsePeek(raw: string | null): PeekTarget | undefined {
	if (!raw) return undefined;
	const i = raw.indexOf(':');
	return i > 0 ? { recordType: raw.slice(0, i), id: raw.slice(i + 1) } : undefined;
}

/**
 * The record being opened, before the address says so. The router applies address changes a moment later (in a
 * deferred update), but a View Transition needs the panel there at once, so opening writes here first, synchronously,
 * and the address catches up.
 */
let opening: PeekTarget | undefined;
const openingListeners = new Set<() => void>();
const openingStore = {
	get: () => opening,
	set(v: PeekTarget | undefined) {
		opening = v;
		for (const l of openingListeners) l();
	},
	subscribe(l: () => void) {
		openingListeners.add(l);
		return () => openingListeners.delete(l);
	},
};

/** Optional cross-filter interceptor (Phase 11d): master list blocks select a row to filter sibling blocks. */
const CrossFilterCtx = createContext<((recordType: string, id: string) => void) | undefined>(undefined);
export const CrossFilterProvider = CrossFilterCtx.Provider;

export function usePeek() {
	const [search] = useSearchParams();
	const write = useAddressWriter();
	const crossFilter = useContext(CrossFilterCtx);
	const fromAddress = parsePeek(search.get('open'));
	const pending = useSyncExternalStore(openingStore.subscribe, openingStore.get, openingStore.get);
	const current = pending ?? fromAddress;
	// Once the address has caught up, it is what counts again.
	useEffect(() => {
		if (pending && fromAddress && fromAddress.id === pending.id && fromAddress.recordType === pending.recordType)
			openingStore.set(undefined);
	}, [pending, fromAddress?.id, fromAddress?.recordType]);
	const open = useCallback(
		(recordType: string, id: string) => {
			if (crossFilter) {
				crossFilter(recordType, id);
				return;
			}
			const already = Boolean(parsePeek(new URLSearchParams(window.location.search).get('open')));
			const go = () => {
				openingStore.set({ recordType, id });
				// The panel's own lists start afresh with each record.
				write(
					(next) => {
						clearScope(next, 'peek');
						next.set('open', `${recordType}:${id}`);
					},
					{ replace: already },
				);
			};
			// `morph` (§7.9.3): the title clicked in a list flies to the panel's title. Lists mark titles `data-hero`.
			const from = already ? null : document.querySelector<HTMLElement>(`[data-hero="${CSS.escape(id)}"]`);
			if (
				!from ||
				!('startViewTransition' in document) ||
				window.matchMedia('(prefers-reduced-motion: reduce)').matches
			) {
				go();
				return;
			}
			// Only the title flies: the page itself stays out of this transition. It waits for the panel's title.
			from.style.viewTransitionName = 'ui-hero';
			document.documentElement.dataset.vt = 'peek';
			viewTransition(go, {
				before: () => {
					from.style.viewTransitionName = '';
				},
				ready: () => Boolean(document.querySelector('aside[aria-label="Record"] h1')),
				after: () => {
					delete document.documentElement.dataset.vt;
				},
			});
		},
		[write, crossFilter],
	);
	const close = useCallback(() => {
		openingStore.set(undefined);
		write((next) => {
			clearScope(next, 'peek');
			next.delete('open');
		});
	}, [write]);
	return { current, open, close };
}

/** A link that opens a record in the peek panel, keeping the rest of the address (filters, tabs). */
export function PeekLink({ recordType, id, onClick, ...props }: Omit<LinkProps, 'to'> & PeekTarget) {
	const [search] = useSearchParams();
	const crossFilter = useContext(CrossFilterCtx);
	if (crossFilter) {
		return (
			<a
				href={`#${id}`}
				onClick={(e) => {
					e.preventDefault();
					crossFilter(recordType, id);
					onClick?.(e as never);
				}}
				{...(props as Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>)}
			/>
		);
	}
	const next = new URLSearchParams(search);
	clearScope(next, 'peek');
	next.set('open', `${recordType}:${id}`);
	return <Link to={{ search: `?${next}` }} onClick={onClick} {...props} />;
}

/** The order of the records the list on screen shows, so the panel can step through them. */
interface Sequence {
	set(recordType: string, ids: string[]): void;
	neighbour(t: PeekTarget, step: 1 | -1): string | undefined;
}

const SequenceCtx = createContext<Sequence>({ set: () => {}, neighbour: () => undefined });

export function PeekSequenceProvider({ children }: { children: ReactNode }) {
	const lists = useRef(new Map<string, string[]>());
	const value = useMemo<Sequence>(
		() => ({
			set: (rt, ids) => {
				lists.current.set(rt, ids);
			},
			neighbour: (t, step) => {
				const ids = lists.current.get(t.recordType) ?? [];
				const i = ids.indexOf(t.id);
				return i < 0 ? undefined : ids[i + step];
			},
		}),
		[],
	);
	return <SequenceCtx.Provider value={value}>{children}</SequenceCtx.Provider>;
}

export function usePeekSequence(): Sequence {
	return useContext(SequenceCtx);
}
