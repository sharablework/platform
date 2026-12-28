/**
 * A page's blocks (§7.3, §7.8): kept in reading order with a width out of 12 and packed into rows. Moving a block is a
 * reorder and resizing changes its width; both repack, so the stored layout keeps the same shape. Design mode and the
 * Studio's panels share these, so a block dragged on the page lands where the panel would put it.
 */
import type { Block, GridLayout } from './definitions.ts';

export type LayoutCell = GridLayout['rows'][number]['cells'][number];

/**
 * The widths a builder can drag a block to: thirds for now (§7.8). The grid stays 12 columns, so a block can still be
 * set to another width elsewhere, and keeps it until someone resizes it.
 */
export const PAGE_WIDTH_STEPS = [4, 8, 12] as const;

/** The cells of a layout, in reading order. */
export function flatCells(layout: GridLayout): LayoutCell[] {
	return layout.rows.flatMap((r) => r.cells);
}

/** Pack cells into rows of 12 columns, in order. */
export function packRows(cells: LayoutCell[]): GridLayout {
	const rows: GridLayout['rows'] = [];
	let row: LayoutCell[] = [];
	let used = 0;
	for (const c of cells) {
		if (used + c.span > 12 && row.length) {
			rows.push({ cells: row });
			row = [];
			used = 0;
		}
		row.push(c);
		used += c.span;
	}
	if (row.length) rows.push({ cells: row });
	return { columns: 12, rows };
}

/** Where a cell sits in reading order, from its row and position in the row. */
export function flatIndexOf(layout: GridLayout, row: number, cell: number): number {
	let i = 0;
	for (let r = 0; r < row; r++) i += layout.rows[r]?.cells.length ?? 0;
	return i + cell;
}

/** A cell's row and position in the row, from where it sits in reading order. */
export function cellPosition(layout: GridLayout, flat: number): { row: number; cell: number } {
	let i = flat;
	for (let r = 0; r < layout.rows.length; r++) {
		const n = layout.rows[r].cells.length;
		if (i < n) return { row: r, cell: i };
		i -= n;
	}
	return { row: 0, cell: 0 };
}

/**
 * Move the cell at `from` so it ends up before the cell now at `before` (reading order); `before` equal to the number
 * of cells puts it last. Returns the layout unchanged when the cell wouldn't move.
 */
export function moveCell(layout: GridLayout, from: number, before: number): GridLayout {
	const cells = flatCells(layout);
	if (from < 0 || from >= cells.length || before < 0 || before > cells.length) return layout;
	if (before === from || before === from + 1) return layout;
	const next = [...cells];
	const [moved] = next.splice(from, 1);
	next.splice(before > from ? before - 1 : before, 0, moved);
	return packRows(next);
}

/** Give the cell at `index` (reading order) a new width, 1–12, and repack. */
export function resizeCell(layout: GridLayout, index: number, span: number): GridLayout {
	const cells = flatCells(layout);
	const s = Math.min(12, Math.max(1, Math.round(span)));
	if (!cells[index] || cells[index].span === s) return layout;
	return packRows(cells.map((c, i) => (i === index ? { ...c, span: s } : c)));
}

/** The allowed width nearest to a width measured in columns (fractions allowed), e.g. while dragging. */
export function snapSpan(columns: number, steps: readonly number[] = PAGE_WIDTH_STEPS): number {
	let best = steps[0];
	for (const s of steps) if (Math.abs(s - columns) < Math.abs(best - columns)) best = s;
	return best;
}

/** One step wider or narrower than `span`, among the allowed widths (keyboard resizing). */
export function stepSpan(span: number, direction: 1 | -1, steps: readonly number[] = PAGE_WIDTH_STEPS): number {
	if (direction > 0) return steps.find((s) => s > span) ?? steps[steps.length - 1];
	return [...steps].reverse().find((s) => s < span) ?? steps[0];
}

/** A width in plain words. */
export function spanWords(span: number): string {
	return (
		(
			{ 3: 'a quarter', 4: 'a third', 6: 'half', 8: 'two thirds', 9: 'three quarters', 12: 'full width' } as Record<
				number,
				string
			>
		)[span] ?? `${span} of 12 columns`
	);
}

/** What a block is, in plain words: its title, or what kind of block it is. */
export function blockLabel(b: Block | undefined): string {
	if (!b) return 'Empty space';
	if ('title' in b && b.title) return b.title;
	switch (b.kind) {
		case 'metric':
			return 'A number';
		case 'chart':
			return 'A chart';
		case 'table':
			return 'A table of totals';
		case 'pivot':
			return 'A pivot table';
		case 'embed':
			return 'An embed';
		case 'view':
			return 'A list';
		case 'markdown':
			return b.content.split('\n')[0].slice(0, 60) || 'Text';
		case 'form':
			return 'A form';
		case 'image':
			return b.alt ? `Image: ${b.alt}` : 'An image';
		case 'callout':
			return b.content.slice(0, 60) || 'A callout';
		case 'actions':
			return 'Quick actions';
		case 'detail':
			return 'Record details';
		case 'tabs':
			return 'Tabbed section';
		case 'accordion':
			return 'Collapsible sections';
		case 'connections':
			return 'Connections';
		default:
			return b.kind;
	}
}
