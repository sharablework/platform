/**
 * Wave 3 Page Blocks: Pivot / Cross-Tab Matrix (`kind: 'pivot'`) and Allowlisted HTTPS Embed (`kind: 'embed'`).
 */
import { type Block, isAllowedEmbedUrl, type ResolvedRecordType } from '@sharablework/metadata';
import type { QueryResult } from '@sharablework/renderer';
import { IconExternalLink } from '@tabler/icons-react';
import { textOf } from './query-text.ts';

export interface PivotMatrix {
	rowKeys: string[];
	colKeys: string[];
	cells: Map<string, number>;
	rowTotals: Map<string, number>;
	colTotals: Map<string, number>;
	grandTotal: number;
}

/** Build a row × column cross-tab matrix with row, column, and grand totals from a 2-dimension QueryResult. */
export function buildPivotMatrix(
	result: QueryResult,
	rt: ResolvedRecordType | undefined,
	rowsField: string,
	colsField: string,
	measure: string,
): PivotMatrix {
	const rowKeys: string[] = [];
	const colKeys: string[] = [];
	const rowSet = new Set<string>();
	const colSet = new Set<string>();
	const cells = new Map<string, number>();
	const rowTotals = new Map<string, number>();
	const colTotals = new Map<string, number>();
	let grandTotal = 0;

	for (const r of result.rows) {
		const rk = textOf(result, rt, rowsField, r[rowsField]) || '—';
		const ck = textOf(result, rt, colsField, r[colsField]) || '—';
		const val = Number(r[measure] ?? 0);
		if (!Number.isFinite(val)) continue;
		if (!rowSet.has(rk)) {
			rowSet.add(rk);
			rowKeys.push(rk);
		}
		if (!colSet.has(ck)) {
			colSet.add(ck);
			colKeys.push(ck);
		}
		const cellKey = `${rk}\0${ck}`;
		cells.set(cellKey, (cells.get(cellKey) ?? 0) + val);
		rowTotals.set(rk, (rowTotals.get(rk) ?? 0) + val);
		colTotals.set(ck, (colTotals.get(ck) ?? 0) + val);
		grandTotal += val;
	}
	return { rowKeys, colKeys, cells, rowTotals, colTotals, grandTotal };
}

export function PivotTable({
	result,
	rt,
	block,
}: {
	result: QueryResult;
	rt: ResolvedRecordType | undefined;
	block: Extract<Block, { kind: 'pivot' }>;
}) {
	if (!result.rows.length) return <p className="text-sm text-muted">Nothing to show yet.</p>;
	const matrix = buildPivotMatrix(result, rt, block.rows, block.columns, block.measure);
	const rowHeader = result.columns.find((c) => c.name === block.rows)?.label ?? block.rows;
	const fmt = (n: number | undefined) => (n === undefined ? '—' : textOf(result, rt, block.measure, n));

	return (
		<div className="-mx-4 overflow-x-auto">
			<table className="w-full text-sm">
				<thead>
					<tr className="border-b border-line text-left text-xs text-muted">
						<th className="sticky left-0 bg-surface px-4 py-2 font-medium">{rowHeader}</th>
						{matrix.colKeys.map((ck) => (
							<th key={ck} className="px-4 py-2 text-right font-medium whitespace-nowrap">
								{ck}
							</th>
						))}
						<th className="border-l border-line bg-subtle/60 px-4 py-2 text-right font-semibold whitespace-nowrap">
							Total
						</th>
					</tr>
				</thead>
				<tbody>
					{matrix.rowKeys.map((rk) => (
						<tr key={rk} className="border-b border-line/60 hover:bg-subtle/40">
							<td className="sticky left-0 bg-surface px-4 py-2 font-medium whitespace-nowrap">{rk}</td>
							{matrix.colKeys.map((ck) => (
								<td key={ck} className="px-4 py-2 text-right tabular">
									{fmt(matrix.cells.get(`${rk}\0${ck}`))}
								</td>
							))}
							<td className="border-l border-line bg-subtle/40 px-4 py-2 text-right font-semibold tabular">
								{fmt(matrix.rowTotals.get(rk))}
							</td>
						</tr>
					))}
				</tbody>
				<tfoot>
					<tr className="border-t border-line bg-subtle/60 font-semibold">
						<td className="sticky left-0 bg-subtle px-4 py-2 text-xs uppercase tracking-wide text-muted">Total</td>
						{matrix.colKeys.map((ck) => (
							<td key={ck} className="px-4 py-2 text-right tabular">
								{fmt(matrix.colTotals.get(ck))}
							</td>
						))}
						<td className="border-l border-line px-4 py-2 text-right tabular">{fmt(matrix.grandTotal)}</td>
					</tr>
				</tfoot>
			</table>
		</div>
	);
}

export function EmbedBlock({ block }: { block: Extract<Block, { kind: 'embed' }> }) {
	if (!isAllowedEmbedUrl(block.url)) {
		return <p className="text-sm text-muted">This embed URL is not on the allowed providers list.</p>;
	}
	const height = block.height ?? 420;
	return (
		<div className="flex flex-col gap-2">
			<div className="overflow-hidden rounded-control border border-line bg-subtle/40">
				<iframe
					src={block.url}
					title={block.title ?? 'Embedded content'}
					height={height}
					loading="lazy"
					referrerPolicy="no-referrer"
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
					className="block w-full border-0"
					style={{ height }}
				/>
			</div>
			<div className="flex justify-end">
				<a
					href={block.url}
					target="_blank"
					rel="noreferrer"
					className="inline-flex items-center gap-1 text-xs text-muted hover:text-accent hover:underline"
				>
					Open in new tab
					<IconExternalLink className="size-3" />
				</a>
			</div>
		</div>
	);
}
