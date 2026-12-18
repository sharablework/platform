/**
 * Bulk actions on a list (§7.1 `bulkActions`): with rows ticked, change a field on all of them, delete them, or run
 * an action made for many records. Each change goes through the data API as the person, one record at a time, so
 * every rule, hook and permission applies. Bulk changes and deletes offer Undo (§7.9.2).
 */

import type { ActionRef, ListViewDef, ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import { ApiError, api, type RecordRow } from '@sharablework/renderer';
import {
	Button,
	Combobox,
	CountUp,
	Dialog,
	DialogContent,
	DialogFooter,
	Field,
	notify,
	notifyUndo,
} from '@sharablework/ui';
import { IconPencil, IconTrash, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { FieldEditor, referenceIds } from '../fields/FieldEditor.tsx';
import { ActionButtons } from './ActionButtons.tsx';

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

/** Fields one value can be set on for many records at once. */
function bulkEditable(rt: ResolvedRecordType): ResolvedField[] {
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

export function BulkBar({
	rt,
	rows,
	options,
	onClear,
}: {
	rt: ResolvedRecordType;
	rows: RecordRow[];
	options: ReturnType<typeof bulkOptions>;
	onClear: () => void;
}) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [editing, setEditing] = useState(false);
	const [field, setField] = useState<string | null>(null);
	const [value, setValue] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);
	const headers: Record<string, string> = env.source.as ? { 'sharable-preview-as': env.source.as } : {};
	const n = rows.length;
	const noun = n === 1 ? rt.label.toLowerCase() : rt.pluralLabel.toLowerCase();
	const editable = bulkEditable(rt);
	const chosen = editable.find((f) => f.name === field);
	const base = `${env.source.base}/${rt.name}`;

	/** Do one thing to each row; say how many worked and why the first that didn't; offer Undo. */
	const each = async (
		what: string,
		fn: (row: RecordRow) => Promise<unknown>,
		undo?: (row: RecordRow) => Promise<unknown>,
	) => {
		setBusy(true);
		const done: RecordRow[] = [];
		const failed: string[] = [];
		for (const row of rows) {
			try {
				await fn(row);
				done.push(row);
			} catch (e) {
				const fields = e instanceof ApiError ? e.errors.map((x) => x.message).join(' ') : '';
				failed.push(fields || (e as Error).message);
			}
		}
		await qc.invalidateQueries({ queryKey: [env.source.key] });
		setBusy(false);
		const message = `${what} ${done.length} ${done.length === 1 ? rt.label.toLowerCase() : rt.pluralLabel.toLowerCase()}`;
		if (failed.length)
			notify(`${message}; ${failed.length} didn't change`, { tone: 'warning', description: failed[0] });
		else if (undo)
			notifyUndo(message, async () => {
				for (const row of done) await undo(row);
				await qc.invalidateQueries({ queryKey: [env.source.key] });
			});
		else notify(message, { tone: 'success' });
		if (!failed.length) onClear();
	};

	const before = (row: RecordRow, name: string) => {
		const v = row[name];
		const f = rt.fields.find((x) => x.name === name);
		if (f?.type === 'reference')
			return f.reference?.cardinality === 'many' ? referenceIds(v) : (referenceIds(v)[0] ?? null);
		return v ?? null;
	};

	return (
		<div
			className="animate-sheet flex flex-wrap items-center justify-between gap-2 rounded-ui border border-line bg-soft px-3 py-2 text-on-soft shadow-ui-lg"
			role="toolbar"
			aria-label={`${n} selected`}
		>
			<span className="text-sm font-medium">
				<CountUp value={n} format={(x) => String(x)} /> {noun} selected
			</span>
			<div className="flex flex-wrap items-center gap-1.5">
				{options.edit && (
					<Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
						<IconPencil className="size-4" /> Change…
					</Button>
				)}
				<ActionButtons
					recordType={rt.name}
					ids={rows.map((r) => r.id)}
					only={options.actions}
					onDone={onClear}
					size="sm"
				/>
				{options.delete && (
					<Button
						size="sm"
						variant="danger-ghost"
						loading={busy && !editing}
						onClick={() =>
							void each(
								'Deleted',
								(row) => api.delete(`${base}/${row.id}`, { headers }),
								(row) => api.post(`${base}/${row.id}/restore`, undefined, { headers }),
							)
						}
					>
						<IconTrash className="size-4" /> Delete
					</Button>
				)}
				<Button size="icon-sm" variant="ghost" aria-label="Clear selection" onClick={onClear}>
					<IconX className="size-4" />
				</Button>
			</div>
			<Dialog open={editing} onOpenChange={setEditing}>
				<DialogContent title={`Change ${n} ${noun}`} description="Each one is changed as if you did it by hand.">
					<div className="flex flex-col gap-4">
						<Field label="Field">
							{({ id }) => (
								<Combobox
									id={id}
									options={editable.map((f) => ({ value: f.name, label: f.label }))}
									value={field}
									onChange={(v) => {
										setField(v);
										setValue(null);
									}}
								/>
							)}
						</Field>
						{chosen && (
							<FieldEditor field={{ ...chosen, editor: undefined }} value={value} onChange={(v) => setValue(v)} />
						)}
					</div>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setEditing(false)}>
							Cancel
						</Button>
						<Button
							variant="primary"
							disabled={!chosen}
							loading={busy}
							onClick={async () => {
								if (!chosen) return;
								const previous = new Map(rows.map((r) => [r.id, before(r, chosen.name)]));
								await each(
									'Changed',
									(row) =>
										api.patch(
											`${base}/${row.id}`,
											{ [chosen.name]: value },
											{
												headers: { ...headers, 'if-match': `"${row.version}"` },
											},
										),
									async (row) => {
										const current = await api.get<RecordRow>(`${base}/${row.id}`, { headers });
										return api.patch(
											`${base}/${row.id}`,
											{ [chosen.name]: previous.get(row.id) },
											{
												headers: { ...headers, 'if-match': `"${current.version}"` },
											},
										);
									},
								);
								setEditing(false);
							}}
						>
							Change {n}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
