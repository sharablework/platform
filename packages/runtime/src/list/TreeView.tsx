/**
 * Hierarchical Tree list mode (`ListMode: 'tree'`): renders self-referencing parent→child records (WBS subtasks,
 * org charts, categories, BOMs) with cycle protection, expand/collapse controls, and click-to-peek.
 */
import type { ResolvedField } from '@sharablework/metadata';
import { type RecordRow, useRecords } from '@sharablework/renderer';
import { Button, cn, EmptyState, Skeleton } from '@sharablework/ui';
import { IconChevronRight, IconSitemap } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import type { ModeProps } from './cards.tsx';

export interface TreeNode {
	row: RecordRow;
	depth: number;
	childCount: number;
}

function parentIdOf(value: unknown): string | undefined {
	if (!value) return undefined;
	if (typeof value === 'string') return value;
	if (typeof value === 'object' && 'id' in (value as object)) {
		const id = (value as { id: unknown }).id;
		return typeof id === 'string' && id ? id : undefined;
	}
	return undefined;
}

/** Flatten self-referencing rows into a cycle-safe depth-first tree list respecting collapsed node ids. */
export function buildTreeNodes(
	rows: RecordRow[],
	parentField: string,
	collapsed: ReadonlySet<string>,
): { nodes: TreeNode[]; parentIds: string[] } {
	const byId = new Map(rows.map((r) => [r.id, r]));
	const children = new Map<string, RecordRow[]>();
	const roots: RecordRow[] = [];

	for (const r of rows) {
		const pid = parentIdOf(r[parentField]);
		if (pid && pid !== r.id && byId.has(pid)) {
			const list = children.get(pid);
			if (list) list.push(r);
			else children.set(pid, [r]);
		} else {
			roots.push(r);
		}
	}

	const visited = new Set<string>();
	const nodes: TreeNode[] = [];
	const parentIds: string[] = [];

	const markHidden = (row: RecordRow) => {
		if (visited.has(row.id)) return;
		visited.add(row.id);
		const kids = children.get(row.id) ?? [];
		if (kids.length > 0) parentIds.push(row.id);
		for (const kid of kids) markHidden(kid);
	};

	const walk = (row: RecordRow, depth: number) => {
		if (visited.has(row.id)) return;
		visited.add(row.id);
		const kids = children.get(row.id) ?? [];
		if (kids.length > 0) parentIds.push(row.id);
		nodes.push({ row, depth, childCount: kids.length });
		if (collapsed.has(row.id)) {
			for (const kid of kids) markHidden(kid);
		} else {
			for (const kid of kids) walk(kid, depth + 1);
		}
	};

	for (const root of roots) walk(root, 0);
	// Any rows caught in an unreachable cycle (A → B → A) are surfaced at root depth so nothing disappears.
	for (const r of rows) if (!visited.has(r.id)) walk(r, 0);

	return { nodes, parentIds };
}

export function TreeMode({
	rt,
	parentField,
	columns,
	filter,
	search,
	sort,
	highlight,
}: Omit<ModeProps, 'empty'> & {
	parentField: string;
	columns: ResolvedField[];
}) {
	const env = useRuntimeEnv();
	const peek = usePeek();
	const sequence = usePeekSequence();
	const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(() => new Set());

	const q = useRecords(env.source, rt.name, { filter, search: search || undefined, sort, limit: 500 });
	const rows = q.data?.items ?? [];

	const { nodes, parentIds } = useMemo(
		() => buildTreeNodes(rows, parentField, collapsedNodes),
		[rows, parentField, collapsedNodes],
	);

	useEffect(
		() =>
			sequence.set(
				rt.name,
				nodes.map((n) => n.row.id),
			),
		[sequence, rt.name, nodes],
	);

	const extraCols = useMemo(
		() =>
			columns
				.slice(1)
				.filter((c) => c.name !== parentField)
				.slice(0, 3),
		[columns, parentField],
	);

	const toggleNode = (id: string) =>
		setCollapsedNodes((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});

	if (q.isPending) return <Skeleton className="h-64 w-full" />;
	if (!rows.length) {
		return (
			<EmptyState
				icon={<IconSitemap />}
				title={`No ${rt.pluralLabel.toLowerCase()} yet`}
				className="rounded-ui border border-dashed border-line"
			/>
		);
	}

	return (
		<div className="flex flex-col gap-2">
			{parentIds.length > 0 && (
				<div className="flex items-center justify-end gap-1">
					<Button type="button" variant="ghost" size="sm" onClick={() => setCollapsedNodes(new Set())}>
						Expand all
					</Button>
					<Button type="button" variant="ghost" size="sm" onClick={() => setCollapsedNodes(new Set(parentIds))}>
						Collapse all
					</Button>
				</div>
			)}
			<div className="overflow-x-auto rounded-ui border border-line bg-surface shadow-ui">
				<ul className="divide-y divide-line/60">
					{nodes.map(({ row, depth, childCount }) => {
						const expanded = !collapsedNodes.has(row.id);
						const color = highlight(row);
						return (
							<li
								key={row.id}
								className="flex items-center gap-3 px-3 py-2 text-sm transition-colors hover:bg-subtle/60"
								style={color ? { boxShadow: `inset 3px 0 0 var(--chip-${color}-dot)` } : undefined}
							>
								<div
									className="flex min-w-0 flex-1 items-center gap-1.5"
									style={{ paddingLeft: `${Math.min(depth, 8) * 20}px` }}
								>
									{childCount > 0 ? (
										<button
											type="button"
											aria-expanded={expanded}
											aria-label={expanded ? 'Collapse' : 'Expand'}
											onClick={() => toggleNode(row.id)}
											className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
										>
											<IconChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
										</button>
									) : (
										<span className="size-5 shrink-0" aria-hidden />
									)}
									<button
										type="button"
										onClick={() => peek.open(rt.name, row.id)}
										className="min-w-0 truncate text-left font-medium text-fg hover:text-accent hover:underline"
									>
										{recordTitle(rt, row)}
									</button>
									{childCount > 0 && (
										<span className="shrink-0 rounded bg-subtle px-1.5 py-px text-[11px] tabular text-muted">
											{childCount}
										</span>
									)}
								</div>
								{extraCols.length > 0 && (
									<div className="hidden shrink-0 items-center gap-4 sm:flex">
										{extraCols.map((c) => (
											<div key={c.name} className="w-28 truncate text-right text-xs">
												<FieldValue field={c} value={row[c.name]} record={row} compact />
											</div>
										))}
									</div>
								)}
							</li>
						);
					})}
				</ul>
			</div>
		</div>
	);
}
