/**
 * Data hooks over the Data API (one app) and the Admin API (builders). Every hook takes a `RecordSource`, so the
 * same list, detail and form components serve the App Runtime and the Studio data grid.
 */

import type { Filter, SortSpec } from '@sharablework/metadata';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client.ts';

export interface RecordRow {
	id: string;
	version: number;
	created_at: string;
	updated_at: string;
	created_by: string;
	updated_by: string;
	archived_at: string | null;
	[field: string]: unknown;
}

export interface ListPage {
	items: RecordRow[];
	nextCursor: string | null;
	total?: number;
	totals?: Record<string, number | null>;
}

export interface HistoryItem {
	id: string;
	at: string;
	principal: string;
	operation: 'create' | 'update' | 'delete' | 'restore';
	changed: string[];
	before: Record<string, unknown> | null;
	after: Record<string, unknown> | null;
	/** The record trail the change made, for builders (§12.9). */
	trail?: string | null;
}

/** Where records come from: an app's Data API, or the workspace's records on the draft (builders). */
export interface RecordSource {
	key: string;
	base: string;
	/** Builders' "Preview as" on the preview source: `role:<name>` or `member:<id>`. */
	as?: string;
}

function sourceHeaders(src: RecordSource, more: Record<string, string> = {}): Record<string, string> {
	return src.as ? { 'sharable-preview-as': src.as, ...more } : more;
}

export function appSource(ws: string, app: string): RecordSource {
	return { key: `app:${ws}:${app}`, base: `/api/w/${ws}/apps/${app}/v1` };
}

/** An app's unpublished changes, for its builders. */
export function previewSource(ws: string, app: string, as?: string): RecordSource {
	return { key: `preview:${ws}:${app}`, base: `/api/w/${ws}/apps/${app}/preview/v1`, ...(as ? { as } : {}) };
}

export function draftSource(ws: string): RecordSource {
	return { key: `draft:${ws}`, base: `/api/admin/v1/w/${ws}/records` };
}

export interface ListParams {
	filter?: Filter;
	sort?: SortSpec[];
	search?: string;
	limit?: number;
	cursor?: string;
	count?: boolean;
	totals?: { field: string; fn: 'sum' | 'avg' | 'min' | 'max' }[];
}

export function listQueryString(p: ListParams): string {
	const q = new URLSearchParams();
	if (p.filter) q.set('filter', JSON.stringify(p.filter));
	if (p.sort?.length) q.set('sort', p.sort.map((s) => (s.direction === 'desc' ? `-${s.field}` : s.field)).join(','));
	if (p.search) q.set('q', p.search);
	if (p.limit) q.set('limit', String(p.limit));
	if (p.cursor) q.set('cursor', p.cursor);
	if (p.count) q.set('count', 'true');
	if (p.totals?.length) q.set('totals', p.totals.map((t) => `${t.fn}:${t.field}`).join(','));
	const s = q.toString();
	return s ? `?${s}` : '';
}

export function useRecords(src: RecordSource, recordType: string, params: ListParams, enabled = true) {
	return useQuery({
		queryKey: [src.key, recordType, 'list', params, src.as ?? null],
		queryFn: ({ signal }) =>
			api.get<ListPage>(`${src.base}/${recordType}${listQueryString(params)}`, { signal, headers: sourceHeaders(src) }),
		placeholderData: keepPreviousData,
		enabled,
	});
}

export function useRecord(src: RecordSource, recordType: string, id: string | undefined) {
	return useQuery({
		queryKey: [src.key, recordType, 'one', id, src.as ?? null],
		queryFn: ({ signal }) =>
			api.get<RecordRow>(`${src.base}/${recordType}/${id}`, { signal, headers: sourceHeaders(src) }),
		enabled: Boolean(id),
	});
}

export function useRecordHistory(src: RecordSource, recordType: string, id: string | undefined) {
	return useQuery({
		queryKey: [src.key, recordType, 'history', id, src.as ?? null],
		queryFn: ({ signal }) =>
			api.get<{ items: HistoryItem[] }>(`${src.base}/${recordType}/${id}/history`, {
				signal,
				headers: sourceHeaders(src),
			}),
		enabled: Boolean(id),
	});
}

/** Create, update, delete and restore, refreshing every list and record of the source afterwards. */
export function useRecordMutations(src: RecordSource, recordType: string) {
	const qc = useQueryClient();
	const done = () => qc.invalidateQueries({ queryKey: [src.key] });
	const create = useMutation({
		mutationFn: (values: Record<string, unknown>) =>
			api.post<RecordRow>(`${src.base}/${recordType}`, values, { headers: sourceHeaders(src) }),
		onSuccess: done,
	});
	const update = useMutation({
		mutationFn: (v: { id: string; values: Record<string, unknown>; version?: number }) =>
			api.patch<RecordRow>(`${src.base}/${recordType}/${v.id}`, v.values, {
				headers: sourceHeaders(src, v.version !== undefined ? { 'if-match': `"${v.version}"` } : {}),
			}),
		onSuccess: done,
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.delete(`${src.base}/${recordType}/${id}`, { headers: sourceHeaders(src) }),
		onSuccess: done,
	});
	const restore = useMutation({
		mutationFn: (id: string) =>
			api.post<RecordRow>(`${src.base}/${recordType}/${id}/restore`, undefined, { headers: sourceHeaders(src) }),
		onSuccess: done,
	});
	return { create, update, remove, restore };
}

/** A query's answer (§7.3). */
export interface QueryResult {
	recordType: string;
	columns: {
		name: string;
		label: string;
		type: string;
		kind: 'group' | 'measure';
		field?: string;
		/** For measures: count, countDistinct, sum, avg, min or max. */
		fn?: string;
		/** For date groups: day, week, month, quarter or year. */
		bucket?: string;
	}[];
	rows: Record<string, unknown>[];
	labels: Record<string, Record<string, string>>;
}

/** Run a query through the source (an app, or its preview), as the person. */
/**
 * A query's answer. `pageFilter`: a dashboard's filter bar, conditions on columns by name; the server applies each
 * where the query's data type has that column.
 */
export function useQueryResult(
	src: RecordSource,
	query: string | undefined,
	params?: Record<string, unknown>,
	pageFilter?: { field: string; op: string; value?: unknown }[],
) {
	const search = new URLSearchParams();
	if (params) search.set('params', JSON.stringify(params));
	if (pageFilter?.length) search.set('pageFilter', JSON.stringify(pageFilter));
	const qs = search.toString();
	return useQuery({
		queryKey: [src.key, '_queries', query, params ?? null, pageFilter ?? null, src.as ?? null],
		queryFn: ({ signal }) =>
			api.get<QueryResult>(`${src.base}/_queries/${query}${qs ? `?${qs}` : ''}`, {
				signal,
				headers: sourceHeaders(src),
			}),
		enabled: Boolean(query),
	});
}
