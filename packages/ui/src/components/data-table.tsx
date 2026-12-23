/** Lightweight sortable DataTable primitive for custom components, MCP widgets, and summary tables. */
import { IconArrowDown, IconArrowUp } from '@tabler/icons-react';
import { type ReactNode, useMemo, useState } from 'react';
import { cn } from '../cn.ts';

export interface DataTableColumn<T> {
	key: string;
	header: ReactNode;
	align?: 'left' | 'right';
	sortable?: boolean;
	/** Custom sort accessor when `cell` renders ReactNode. */
	sortValue?: (row: T) => string | number | boolean | null | undefined;
	cell: (row: T) => ReactNode;
}

export function DataTable<T>({
	data,
	columns,
	rowKey,
	onRowClick,
	emptyText = 'Nothing to show yet.',
	compact,
	className,
}: {
	data: T[];
	columns: DataTableColumn<T>[];
	rowKey: (row: T, index: number) => string;
	onRowClick?: (row: T) => void;
	emptyText?: string;
	compact?: boolean;
	className?: string;
}) {
	const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);

	const sorted = useMemo(() => {
		if (!sort) return data;
		const col = columns.find((c) => c.key === sort.key);
		if (!col) return data;
		const valOf = (row: T) => (col.sortValue ? col.sortValue(row) : (row as Record<string, unknown>)[col.key]);
		const mult = sort.dir === 'asc' ? 1 : -1;
		return [...data].sort((a, b) => {
			const va = valOf(a);
			const vb = valOf(b);
			if (va == null && vb == null) return 0;
			if (va == null) return 1;
			if (vb == null) return -1;
			if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mult;
			return String(va).localeCompare(String(vb), undefined, { numeric: true }) * mult;
		});
	}, [data, columns, sort]);

	const toggleSort = (key: string) =>
		setSort((prev) => (prev?.key !== key ? { key, dir: 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : null));

	if (!data.length) {
		return <p className="py-6 text-center text-sm text-muted">{emptyText}</p>;
	}

	const pad = compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5';

	return (
		<div className={cn('overflow-x-auto rounded-ui border border-line bg-surface', className)}>
			<table className="w-full text-sm">
				<thead>
					<tr className="border-b border-line bg-subtle text-left text-xs text-muted">
						{columns.map((c) => {
							const active = sort?.key === c.key ? sort.dir : undefined;
							return (
								<th
									key={c.key}
									aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : undefined}
									className={cn(pad, 'font-medium whitespace-nowrap', c.align === 'right' && 'text-right')}
								>
									{c.sortable ? (
										<button
											type="button"
											onClick={() => toggleSort(c.key)}
											className={cn(
												'inline-flex items-center gap-1 hover:text-fg',
												c.align === 'right' && 'flex-row-reverse',
												active && 'text-fg',
											)}
										>
											<span>{c.header}</span>
											{active === 'asc' && <IconArrowUp className="size-3" />}
											{active === 'desc' && <IconArrowDown className="size-3" />}
										</button>
									) : (
										c.header
									)}
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody className="divide-y divide-line/60">
					{sorted.map((row, i) => (
						<tr
							key={rowKey(row, i)}
							onClick={onRowClick ? () => onRowClick(row) : undefined}
							className={cn('transition-colors hover:bg-subtle/70', onRowClick && 'cursor-pointer')}
						>
							{columns.map((c) => (
								<td key={c.key} className={cn(pad, c.align === 'right' && 'text-right tabular')}>
									{c.cell(row)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
