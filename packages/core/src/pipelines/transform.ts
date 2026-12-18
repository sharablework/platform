/**
 * The declarative steps of a pipeline (§13.3), over rows in memory. Pure: no database, no clock beyond what the
 * filter context gives. Each row carries a key that says which output record it becomes, so a run changes only the
 * output records whose values changed.
 */
import { createHash } from 'node:crypto';
import { isEmptyValue } from '@sharablework/expressions';
import { type FilterContext, matchesFilter, type PipelineDef, type PipelineStep } from '@sharablework/metadata';

export interface PipelineRow {
	/** Which output record this row becomes. */
	key: string;
	/** The source table it came from (`combined` after a combine). */
	source: string;
	values: Record<string, unknown>;
}

const json = (v: unknown) => JSON.stringify(v ?? null);
const keyOf = (r: PipelineRow, cols: string[]) => json(cols.map((c) => r.values[c] ?? null));

function groupBy(rows: PipelineRow[], cols: string[]): Map<string, PipelineRow[]> {
	const out = new Map<string, PipelineRow[]>();
	for (const r of rows) {
		const k = keyOf(r, cols);
		const list = out.get(k);
		if (list) list.push(r);
		else out.set(k, [r]);
	}
	return out;
}

function normalise(v: unknown, o: Extract<PipelineStep, { step: 'normalise' }>['options']): unknown {
	if (typeof v !== 'string') return v;
	let s = v;
	if (o.trim) s = s.trim().replace(/\s+/g, ' ');
	if (o.case === 'lower') s = s.toLowerCase();
	if (o.case === 'upper') s = s.toUpperCase();
	if (o.emailDomain && s.includes('@')) {
		const at = s.lastIndexOf('@');
		s = `${s.slice(0, at)}@${s.slice(at + 1).toLowerCase()}`;
	}
	if (o.phoneE164) {
		const plus = s.trim().startsWith('+');
		const digits = s.replace(/\D/g, '');
		// Without a country code, ten digits are read as North American numbers.
		if (digits) s = plus ? `+${digits}` : digits.length === 10 ? `+1${digits}` : `+${digits}`;
	}
	return s === '' ? null : s;
}

/** How a mask step hides a value. `full` leaves nothing; `partial` the last four characters; `hash` a stand-in. */
export function maskWith(v: unknown, strategy: 'full' | 'partial' | 'hash'): unknown {
	if (v === null || v === undefined) return v;
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	if (strategy === 'full') return typeof v === 'string' ? '••••••' : null;
	if (strategy === 'partial') return s.length <= 4 ? '••••' : `${'•'.repeat(Math.max(s.length - 4, 4))}${s.slice(-4)}`;
	return `#${createHash('sha256').update(s).digest('hex').slice(0, 12)}`;
}

function filled(r: PipelineRow): number {
	return Object.values(r.values).filter((v) => !isEmptyValue(v)).length;
}

function measure(rows: PipelineRow[], fn: string, column?: string): unknown {
	if (fn === 'count') return column ? rows.filter((r) => !isEmptyValue(r.values[column])).length : rows.length;
	const nums = rows.map((r) => r.values[column ?? '']).filter((v) => v !== null && v !== undefined && v !== '');
	if (fn === 'sum') return nums.reduce((a: number, v) => a + Number(v), 0);
	if (fn === 'avg') return nums.length ? nums.reduce((a: number, v) => a + Number(v), 0) / nums.length : null;
	if (!nums.length) return null;
	const sorted = [...nums].sort((a, b) => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1));
	return fn === 'min' ? sorted[0] : sorted[sorted.length - 1];
}

/** Run the steps over the source rows, in order. */
export function runSteps(
	def: Pick<PipelineDef, 'sources' | 'steps'>,
	start: PipelineRow[],
	ctx: FilterContext,
): PipelineRow[] {
	let rows = start;
	for (const step of def.steps ?? []) {
		switch (step.step) {
			case 'normalise':
				rows = rows.map((r) => {
					const values = { ...r.values };
					for (const c of step.columns) values[c] = normalise(values[c], step.options);
					return { ...r, values };
				});
				break;
			case 'filter':
				rows = rows.filter((r) => matchesFilter(r.values, step.filter, ctx));
				break;
			case 'dedupe':
				rows = [...groupBy(rows, step.keys).entries()].map(([k, group]) => {
					const pick =
						step.keep === 'first'
							? group[0]
							: step.keep === 'last'
								? group[group.length - 1]
								: group.reduce((best, r) => (filled(r) > filled(best) ? r : best), group[0]);
					return { ...pick, key: `d:${k}` };
				});
				break;
			case 'combine': {
				const order = def.sources.map((s) => s.table);
				const owners = new Map(step.columnOwners.map((o) => [o.column, o.sources]));
				rows = [...groupBy(rows, step.matchKey).entries()].map(([k, group]) => {
					const columns = new Set(group.flatMap((r) => Object.keys(r.values)));
					const values: Record<string, unknown> = {};
					for (const c of columns) {
						const prefer = owners.get(c) ?? order;
						const ranked = [...group].sort((a, b) => {
							const ia = prefer.indexOf(a.source);
							const ib = prefer.indexOf(b.source);
							return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
						});
						const hit = ranked.find((r) => !isEmptyValue(r.values[c]) && (!owners.has(c) || prefer.includes(r.source)));
						values[c] = hit ? hit.values[c] : null;
					}
					return { key: `c:${k}`, source: 'combined', values };
				});
				break;
			}
			case 'aggregate':
				rows = [...groupBy(rows, step.groupBy).entries()].map(([k, group]) => {
					const values: Record<string, unknown> = {};
					for (const g of step.groupBy) values[g] = group[0].values[g] ?? null;
					for (const m of step.measures) values[m.to] = measure(group, m.fn, m.column);
					return { key: `a:${k}`, source: 'aggregate', values };
				});
				break;
			case 'mask':
				rows = rows.map((r) => {
					const values = { ...r.values };
					for (const m of step.columns) values[m.column] = maskWith(values[m.column], m.strategy);
					return { ...r, values };
				});
				break;
		}
	}
	return rows;
}

/** The output record id for a row key: stable across runs, distinct per pipeline. */
export function outputId(pipelineId: string, key: string): string {
	return `po_${createHash('sha256').update(`${pipelineId}\u0000${key}`).digest('hex').slice(0, 24)}`;
}
