/** A list's records, loaded as the person scrolls (§7.9.1): no page buttons, and the total count up front. */

import type { Filter, ListViewDef, ResolvedField, SortSpec, TotalFn } from '@sharablework/metadata';
import { api, type ListPage, listQueryString, type RecordRow } from '@sharablework/renderer';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useRuntimeEnv } from '../env.tsx';

export interface ListQuery {
	filter?: Filter;
	search?: string;
	sort?: SortSpec[];
	pageSize?: number;
	totals?: { field: string; fn: TotalFn }[];
}

export function useInfiniteRecords(recordType: string, q: ListQuery, enabled = true) {
	const env = useRuntimeEnv();
	const src = env.source;
	const limit = q.pageSize ?? 100;
	const params = { filter: q.filter, search: q.search || undefined, sort: q.sort, limit, totals: q.totals };
	const query = useInfiniteQuery({
		queryKey: [src.key, recordType, 'infinite', params, src.as ?? null],
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			api.get<ListPage>(
				`${src.base}/${recordType}${listQueryString({
					...params,
					cursor: pageParam,
					count: pageParam === undefined,
					totals: pageParam === undefined && params.totals?.length ? params.totals : undefined,
				})}`,
				{ signal, headers: src.as ? { 'sharable-preview-as': src.as } : {} },
			),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
		placeholderData: keepPreviousData,
		enabled,
	});
	const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
	const first = query.data?.pages[0];
	return {
		rows,
		total: first?.total,
		sums: first?.totals,
		isPending: query.isPending,
		isRefreshing: query.isPlaceholderData,
		error: query.error,
		hasMore: query.hasNextPage,
		loadMore: () => {
			if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
		},
		loadingMore: query.isFetchingNextPage,
	};
}

/** The fields cards show: the data type's chosen card fields, or the first few after the title. */
export function cardFieldsOf(rt: { fields: ResolvedField[]; display: { cardFields: string[] } }): ResolvedField[] {
	const names = rt.display.cardFields.length ? rt.display.cardFields : rt.fields.slice(1, 4).map((f) => f.name);
	return names.map((n) => rt.fields.find((f) => f.name === n)).filter((f): f is ResolvedField => Boolean(f));
}

/** An image field on the data type, for card covers. */
export function coverOf(rt: { fields: ResolvedField[] }, row: RecordRow, base?: string): string | undefined {
	for (const f of rt.fields) {
		if (f.type !== 'file') continue;
		const v = row[f.name] as { id?: string; url?: string; contentType?: string; mime?: string; name?: string } | null;
		const mime = v?.mime ?? v?.contentType;
		const isImg = Boolean(mime?.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif)$/i.test(v?.name ?? ''));
		if (!isImg) continue;
		if (v?.url) return v.url;
		if (v?.id && base) return `${base}/_files/${encodeURIComponent(v.id)}`;
	}
	return undefined;
}

export type { ListViewDef };
