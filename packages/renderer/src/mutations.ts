/** Record mutation hooks over the Data API and Admin API (Studio). */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './client.ts';
import type { RecordRow, RecordSource } from './data.ts';

function sourceHeaders(src: RecordSource, more: Record<string, string> = {}): Record<string, string> {
	return src.as ? { 'sharable-preview-as': src.as, ...more } : more;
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
