/**
 * Load one definition of the app's draft and save changes to it, for design mode. Each save sends only the keys that
 * change, with the revision it was based on, then refreshes the preview so the change shows at once.
 */
import { notifications } from '@mantine/notifications';
import type { DefinitionKind } from '@sharablework/metadata';
import { ApiError, api } from '@sharablework/renderer';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

const PATHS: Record<DefinitionKind, string> = {
	table: 'tables',
	recordType: 'record-types',
	view: 'views',
	query: 'queries',
	page: 'pages',
	function: 'functions',
	pipeline: 'pipelines',
	component: 'components',
	connector: 'connectors',
	app: 'apps',
};

interface Conversion {
	label: string;
	converted: number;
	failed: number;
	examples: string[];
}

export interface Envelope<T> {
	definition: T;
	revision: number;
}

export function problemText(e: unknown): string {
	if (e instanceof ApiError) return [e.message, ...e.errors.map((x) => x.message)].join(' ');
	return e instanceof Error ? e.message : String(e);
}

/** Refresh everything that shows the draft: the preview runtime, Studio lists and record queries. */
function refreshDraft(qc: QueryClient, ws: string, app: string) {
	return Promise.all([
		qc.invalidateQueries({ queryKey: [`preview:${ws}:${app}`] }),
		qc.invalidateQueries({ queryKey: [`draft:${ws}`] }),
	]);
}

export function useRefreshDraft(ws: string, app: string) {
	const qc = useQueryClient();
	return () => refreshDraft(qc, ws, app);
}

/**
 * How a save to one definition runs: one after another, each on the revision the last one left, and showing at once,
 * so a quick second change (a colour straight after a personality) neither starts from stale state nor clashes.
 */
function saveOptions<T>(
	qc: QueryClient,
	refresh: () => Promise<unknown>,
	ws: string,
	kind: DefinitionKind,
	name: string | undefined,
) {
	const url = `/api/admin/v1/w/${ws}/${PATHS[kind]}/${name}`;
	const key = [`draft:${ws}`, 'definition', kind, name];
	return {
		url,
		key,
		mutation: {
			mutationKey: key,
			scope: { id: key.join('|') },
			onMutate: async (patch: Partial<T>) => {
				await qc.cancelQueries({ queryKey: key });
				const current = qc.getQueryData(key) as Envelope<T> | undefined;
				if (current) qc.setQueryData(key, { ...current, definition: { ...current.definition, ...patch } });
			},
			mutationFn: async (patch: Partial<T>) => {
				const rev = (qc.getQueryData(key) as Envelope<T> | undefined)?.revision;
				try {
					return await api.put<Envelope<T>>(url, patch, rev ? { headers: { 'if-match': `"${rev}"` } } : undefined);
				} catch (e) {
					if (!(e instanceof ApiError && e.status === 409)) throw e;
					// Another writer (e.g. the build assistant) updated this definition while editing: rebase this patch once.
					const latest = await api.get<Envelope<T>>(url);
					qc.setQueryData(key, { ...latest, definition: { ...latest.definition, ...patch } });
					return api.put<Envelope<T>>(url, patch, { headers: { 'if-match': `"${latest.revision}"` } });
				}
			},
			onSuccess: async (r: Envelope<T>) => {
				qc.setQueryData(key, { definition: r.definition, revision: r.revision });
				// A field whose type changed: say how its values converted (§8.12).
				for (const c of (r as Envelope<T> & { conversions?: Conversion[] }).conversions ?? [])
					notifications.show({
						color: c.failed ? 'orange' : 'teal',
						title: `${c.label}: values converted`,
						message: c.failed
							? `${c.converted} converted. ${c.failed} couldn't be, so they're now empty (for example "${c.examples[0]}").`
							: `All ${c.converted} values converted.`,
					});
				// The preview catches up once the last queued change is in; refreshing between them would show the older state.
				if (qc.isMutating({ mutationKey: key }) <= 1) await refresh();
			},
			onError: async (e: unknown) => {
				notifications.show({ color: 'red', title: "Couldn't save that", message: problemText(e) });
				await qc.invalidateQueries({ queryKey: key });
			},
		},
	};
}

export function useDefinition<T>(ws: string, app: string, kind: DefinitionKind, name: string | undefined) {
	const qc = useQueryClient();
	const refresh = useRefreshDraft(ws, app);
	const { url, key, mutation } = saveOptions<T>(qc, refresh, ws, kind, name);
	const q = useQuery({ queryKey: key, queryFn: () => api.get<Envelope<T>>(url), enabled: Boolean(name) });
	const save = useMutation(mutation);
	return { def: q.data?.definition, loading: q.isPending, error: q.error, save: save.mutate, saving: save.isPending };
}

/**
 * Save to any definition of the draft by name, outside a component that loads it: design mode's page grid, when a
 * block is dragged or resized. It queues with the panels' own saves to the same definition.
 */
export function useSaveDefinition(ws: string, app: string, kind: DefinitionKind) {
	const qc = useQueryClient();
	return useCallback(
		async <T>(name: string, patch: Partial<T>): Promise<void> => {
			const { url, key, mutation } = saveOptions<T>(qc, () => refreshDraft(qc, ws, app), ws, kind, name);
			// The revision to save on.
			await qc.ensureQueryData({ queryKey: key, queryFn: () => api.get<Envelope<T>>(url) });
			await qc.getMutationCache().build(qc, mutation).execute(patch);
		},
		[qc, ws, app, kind],
	);
}
