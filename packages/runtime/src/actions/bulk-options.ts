/** Pure bulk-option helpers split from `BulkBar.tsx` so `Grid` can lazy-load the bulk UI only when rows are selected. */
import type { ActionRef, ListViewDef, ResolvedField, ResolvedRecordType } from '@sharablework/metadata';

/** Fields one value can be set on for many records at once. */
export function bulkEditable(rt: ResolvedRecordType): ResolvedField[] {
	return rt.fields.filter(
		(f) =>
			!f.readOnly &&
			!f.computed &&
			!f.formula &&
			!f.unavailable &&
			!f.mask &&
			!f.unique &&
			f.type !== 'file' &&
			f.type !== 'json' &&
			f.type !== 'richText',
	);
}

/** What a list offers for ticked rows: the view's own choice, or everything the person may do to many. */
export function bulkOptions(
	view: Pick<ListViewDef, 'bulkActions'>,
	rt: ResolvedRecordType,
	actions: { name: string; recordType?: string; bulk: boolean }[],
): { edit: boolean; delete: boolean; actions: string[] } {
	const mine = actions.filter((a) => a.recordType === rt.name && a.bulk).map((a) => a.name);
	const refs: ActionRef[] | undefined = view.bulkActions;
	const has = (b: string) => !refs || refs.some((r) => 'builtin' in r && r.builtin === b);
	return {
		edit: rt.operations.update && has('edit') && bulkEditable(rt).length > 0,
		delete: rt.operations.delete && has('delete'),
		actions: refs ? mine.filter((n) => refs.some((r) => 'action' in r && r.action === n)) : mine,
	};
}

export function anyBulk(o: ReturnType<typeof bulkOptions>): boolean {
	return o.edit || o.delete || o.actions.length > 0;
}
