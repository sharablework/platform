/**
 * A list's toolbar menus (§7.9.1): the person's own display settings (how the list shows, its order, its columns)
 * and its quick filters, each behind one small button so they don't crowd the list itself.
 */

import type { ResolvedField, SortSpec } from '@sharablework/metadata';
import { Button, Chip, Combobox, cn, Popover, PopoverContent, PopoverTrigger, Tooltip } from '@sharablework/ui';
import { IconAdjustmentsHorizontal, IconArrowDown, IconArrowUp, IconFilter, IconX } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { optionColor } from '../fields/FieldValue.tsx';
import { MODE_LABELS } from '../words.ts';

/** A small dot on a toolbar button: something here differs from the list's own defaults. */
function Dot() {
	return <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-3">
			<span className="text-[13px] text-muted">{label}</span>
			<div className="flex items-center gap-1">{children}</div>
		</div>
	);
}

export function DisplayMenu<M extends string>({
	modes,
	mode,
	setMode,
	modeIcons,
	sortFields,
	sort,
	setSort,
	columns,
	changed,
	resetAll,
}: {
	modes: M[];
	mode: M;
	setMode: (m: M) => void;
	modeIcons: Record<string, ReactNode>;
	/** Fields the list can be ordered by; none hides ordering (board, calendar). */
	sortFields: ResolvedField[];
	sort: SortSpec[] | undefined;
	setSort: (s: SortSpec[] | undefined) => void;
	/** Columns of the table the person can show or hide; the first always shows. */
	columns?: {
		all: { name: string; label: string }[];
		visible: Set<string>;
		toggle: (name: string, on: boolean) => void;
	};
	changed: boolean;
	resetAll: () => void;
}) {
	const first = sort?.[0];
	return (
		<Popover>
			<Tooltip label="Display">
				<PopoverTrigger asChild>
					<Button variant="ghost" size="sm" className="relative shrink-0" aria-label="Display options">
						<IconAdjustmentsHorizontal className="size-4" />
						<span className="sr-only @xl:not-sr-only">Display</span>
						{changed && <Dot />}
					</Button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent align="end" className="w-80 p-0">
				{modes.length > 1 && (
					<fieldset aria-label="Show as" className="m-0 flex min-w-0 gap-1 border-0 border-b border-line p-2">
						{modes.map((m) => (
							<button
								key={m}
								type="button"
								aria-pressed={m === mode}
								onClick={() => setMode(m)}
								className={cn(
									'press flex flex-1 flex-col items-center gap-1 rounded-control px-1 py-2 text-xs font-medium transition-colors [&_svg]:size-4',
									m === mode ? 'bg-subtle text-fg ring-1 ring-line' : 'text-muted hover:bg-subtle hover:text-fg',
								)}
							>
								{modeIcons[m]}
								{MODE_LABELS[m]}
							</button>
						))}
					</fieldset>
				)}
				<div className="flex flex-col gap-3 p-3">
					{sortFields.length > 0 && (
						<Row label="Ordering">
							<Tooltip label={first?.direction === 'desc' ? 'Descending' : 'Ascending'}>
								<Button
									variant="ghost"
									size="icon-sm"
									disabled={!first}
									aria-label={first?.direction === 'desc' ? 'Sorted descending' : 'Sorted ascending'}
									onClick={() =>
										first && setSort([{ ...first, direction: first.direction === 'desc' ? 'asc' : 'desc' }])
									}
								>
									{first?.direction === 'desc' ? (
										<IconArrowDown className="size-4" />
									) : (
										<IconArrowUp className="size-4" />
									)}
								</Button>
							</Tooltip>
							<Combobox
								className="min-h-8! w-40 py-0.5 text-[13px]"
								placeholder="No order"
								clearable
								value={first?.field ?? null}
								onChange={(v) => setSort(v ? [{ field: v, direction: first?.direction ?? 'asc' }] : undefined)}
								options={sortFields.map((f) => ({ value: f.name, label: f.label }))}
							/>
						</Row>
					)}
					{columns && (
						<div className="flex flex-col gap-2">
							<span className="text-[13px] text-muted">Columns</span>
							<div className="flex flex-wrap gap-1.5">
								{columns.all.map((c, i) => {
									const on = columns.visible.has(c.name);
									return (
										<button
											key={c.name}
											type="button"
											aria-pressed={on}
											disabled={i === 0}
											onClick={() => columns.toggle(c.name, !on)}
											className={cn(
												'press rounded-control border px-2 py-0.5 text-xs font-medium transition-colors disabled:cursor-default',
												on
													? 'border-line-strong bg-surface text-fg shadow-ui'
													: 'border-dashed border-line text-faint hover:text-fg',
											)}
										>
											{c.label}
										</button>
									);
								})}
							</div>
						</div>
					)}
				</div>
				{changed && (
					<div className="flex justify-end border-t border-line p-2">
						<Button variant="ghost" size="sm" onClick={resetAll}>
							Reset to default
						</Button>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}

const filterOptions = (f: ResolvedField): { value: string; label: string; color?: string }[] =>
	f.type === 'boolean'
		? [
				{ value: 'true', label: 'Yes' },
				{ value: 'false', label: 'No' },
			]
		: (f.options ?? []).map((o) => ({ value: o.value, label: o.label, color: optionColor(f, o.label, o.color) }));

/** The list's quick filters (select and yes/no fields) in one menu. */
export function FilterMenu({
	fields,
	values,
	set,
}: {
	fields: ResolvedField[];
	values: Record<string, string | undefined>;
	set: (field: string, value: string | undefined) => void;
}) {
	const active = fields.some((f) => values[f.name]);
	return (
		<Popover>
			<Tooltip label="Filter">
				<PopoverTrigger asChild>
					<Button variant="ghost" size="sm" className="relative shrink-0" aria-label="Filter">
						<IconFilter className="size-4" />
						<span className="sr-only @xl:not-sr-only">Filter</span>
						{active && <Dot />}
					</Button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent align="end" className="flex w-72 flex-col gap-3">
				{fields.map((f) => (
					<Row key={f.name} label={f.label}>
						<Combobox
							className="min-h-8! w-40 py-0.5 text-[13px]"
							placeholder="Any"
							clearable
							value={values[f.name] ?? null}
							onChange={(v) => set(f.name, v ?? undefined)}
							options={filterOptions(f)}
						/>
					</Row>
				))}
			</PopoverContent>
		</Popover>
	);
}

/** The quick filters in use, each a chip that clears with one click. */
export function FilterChips({
	fields,
	values,
	set,
	clearAll,
}: {
	fields: ResolvedField[];
	values: Record<string, string | undefined>;
	set: (field: string, value: string | undefined) => void;
	clearAll: () => void;
}) {
	const active = fields.filter((f) => values[f.name]);
	if (!active.length) return null;
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{active.map((f) => {
				const o = filterOptions(f).find((x) => x.value === values[f.name]);
				return (
					<Chip key={f.name} color={o?.color} variant="outline" className="pr-0.5">
						{f.label}: {o?.label ?? values[f.name]}
						<button
							type="button"
							aria-label={`Clear ${f.label} filter`}
							onClick={() => set(f.name, undefined)}
							className="press rounded-sm p-0.5 text-muted hover:text-fg"
						>
							<IconX className="size-3" />
						</button>
					</Chip>
				);
			})}
			{active.length > 1 && (
				<Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={clearAll}>
					Clear all
				</Button>
			)}
		</div>
	);
}
