/**
 * A dashboard's filter bar (§7.3 page parameters, §7.9.5). Each filter names a column; its value narrows every number,
 * chart, table and list on the page whose data type has that column. Values live in the address (`?f.stage=Won`),
 * so a filtered dashboard can be shared as a link. The bar sticks to the top as the page scrolls.
 */

import type { Filter, PageDef, ResolvedField } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { Combobox, Input } from '@sharablework/ui';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { optionColor } from '../fields/FieldValue.tsx';

export type Condition = { field: string; op: string; value?: unknown };

const PageFilterContext = createContext<Condition[]>([]);

export function usePageFilter(): Condition[] {
	return useContext(PageFilterContext);
}

/** The conditions that apply to a data type: only those on its own columns. */
export function filterFor(conditions: Condition[], fields: { name: string }[], base?: Filter): Filter | undefined {
	const mine = conditions.filter((c) => fields.some((f) => f.name === c.field)) as Filter[];
	const all = [...(base ? [base] : []), ...mine];
	return all.length === 0 ? undefined : all.length === 1 ? all[0] : { and: all };
}

const PERIODS = [
	{ value: 'thisWeek', label: 'This week' },
	{ value: 'thisMonth', label: 'This month' },
	{ value: 'thisQuarter', label: 'This quarter' },
	{ value: 'thisYear', label: 'This year' },
	{ value: 'last30', label: 'Last 30 days' },
	{ value: 'next30', label: 'Next 30 days' },
];

const ymd = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function periodCondition(field: string, period: string, now = new Date()): Condition | undefined {
	if (period === 'last30') return { field, op: 'lastDays', value: 30 };
	if (period === 'next30') return { field, op: 'nextDays', value: 30 };
	let from: Date;
	let to: Date;
	if (period === 'thisWeek') {
		from = new Date(now);
		from.setDate(now.getDate() - ((now.getDay() + 6) % 7));
		to = new Date(from);
		to.setDate(from.getDate() + 6);
	} else if (period === 'thisMonth') {
		from = new Date(now.getFullYear(), now.getMonth(), 1);
		to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
	} else if (period === 'thisQuarter') {
		const q = Math.floor(now.getMonth() / 3) * 3;
		from = new Date(now.getFullYear(), q, 1);
		to = new Date(now.getFullYear(), q + 3, 0);
	} else if (period === 'thisYear') {
		from = new Date(now.getFullYear(), 0, 1);
		to = new Date(now.getFullYear(), 11, 31);
	} else return undefined;
	return { field, op: 'between', value: [ymd(from), ymd(to)] };
}

function useFieldFor(name: string | undefined): ResolvedField | undefined {
	const env = useRuntimeEnv();
	if (!name) return undefined;
	for (const rt of Object.values(env.runtime.recordTypes)) {
		const f = rt.fields.find((x) => x.name === name);
		if (f) return f;
	}
	return undefined;
}

export function PageFilters({ page, children }: { page: PageDef; children: ReactNode }) {
	const [search] = useSearchParams();
	const params = page.parameters ?? [];
	const conditions = useMemo(() => {
		const out: Condition[] = [];
		const seen = new Set<string>();
		for (const p of params) {
			const raw = search.get(`f.${p.name}`);
			const field = p.field ?? p.name;
			seen.add(p.name);
			if (!raw) continue;
			if (p.type === 'date' || p.type === 'datetime') {
				const c = periodCondition(field, raw);
				if (c) out.push(c);
			} else if (p.type === 'boolean') out.push({ field, op: 'eq', value: raw === 'yes' });
			else if (p.type === 'text' || p.type === 'longText' || p.type === 'email')
				out.push({ field, op: 'contains', value: raw });
			else if (p.type === 'multiSelect') out.push({ field, op: 'contains', value: raw });
			else if (p.type === 'reference' && raw === 'me') out.push({ field, op: 'eq', value: { context: 'currentUser' } });
			else out.push({ field, op: 'eq', value: raw });
		}
		// Cross-filtering (Phase 11d): read `?f.<selectParam>` from any view or chart block declaring `selectParam`.
		for (const row of page.layout.rows) {
			for (const cell of row.cells) {
				const sp = cell.block?.kind === 'view' || cell.block?.kind === 'chart' ? cell.block.selectParam : undefined;
				if (!sp || seen.has(sp)) continue;
				seen.add(sp);
				const raw = search.get(`f.${sp}`);
				if (raw) out.push({ field: sp, op: 'eq', value: raw });
			}
		}
		return out;
	}, [params, page.layout.rows, search]);
	return (
		<PageFilterContext.Provider value={conditions}>
			{params.length > 0 && (
				<div className="sticky top-0 z-20 -mx-4 mb-1 flex flex-wrap items-end gap-2 border-b border-line bg-bg/85 px-4 py-2.5 backdrop-blur sm:-mx-6 sm:px-6">
					{params.map((p) => (
						<FilterInput key={p.name} param={p} />
					))}
				</div>
			)}
			{children}
		</PageFilterContext.Provider>
	);
}

function FilterInput({ param }: { param: NonNullable<PageDef['parameters']>[number] }) {
	const [search, setSearch] = useSearchParams();
	const env = useRuntimeEnv();
	const field = useFieldFor(param.field ?? param.name);
	const key = `f.${param.name}`;
	const value = search.get(key);
	const set = (v: string | null) => {
		const next = new URLSearchParams(search);
		if (v) next.set(key, v);
		else next.delete(key);
		setSearch(next, { replace: true });
	};
	const target = field?.reference?.targets[0];
	const targetRt =
		target && target !== '@member'
			? Object.values(env.runtime.recordTypes).find((r) => r.table.name === target)
			: undefined;
	const records = useQuery({
		queryKey: [env.source.key, 'filter-options', targetRt?.name],
		queryFn: () =>
			api.get<{ items: { id: string; [k: string]: unknown }[] }>(`${env.source.base}/${targetRt?.name}?limit=200`),
		enabled: Boolean(targetRt),
	});
	let options: { value: string; label: string; color?: string }[] | undefined;
	if (param.type === 'date' || param.type === 'datetime') options = PERIODS;
	else if (param.type === 'boolean')
		options = [
			{ value: 'yes', label: 'Yes' },
			{ value: 'no', label: 'No' },
		];
	else if (param.type === 'select' || param.type === 'multiSelect') {
		if (param.options?.length) {
			options = param.options.map((v) => {
				const fo = field?.options?.find((o) => String(o.value) === v || o.label === v);
				return {
					value: v,
					label: fo?.label ?? v,
					color: field ? optionColor(field, fo?.label ?? v, fo?.color) : undefined,
				};
			});
		} else if (field) {
			options = (field.options ?? []).map((o) => ({
				value: String(o.value),
				label: o.label,
				color: optionColor(field, o.label, o.color),
			}));
		}
	} else if (param.type === 'reference')
		options =
			target === '@member'
				? [{ value: 'me', label: 'Me' }, ...env.runtime.members.map((m) => ({ value: m.id, label: m.displayName }))]
				: (records.data?.items ?? []).map((r) => ({
						value: r.id,
						label: String((targetRt?.fields[0] && r[targetRt.fields[0].name]) ?? r.id),
					}));
	return (
		<div className="flex flex-col gap-1">
			<label htmlFor={`filter-${param.name}`} className="text-xs font-medium text-muted">
				{param.label}
			</label>
			{options ? (
				<Combobox
					id={`filter-${param.name}`}
					className="h-8 w-48 text-[13px]"
					placeholder="All"
					clearable
					value={value}
					onChange={set}
					options={options}
				/>
			) : (
				<Input
					id={`filter-${param.name}`}
					className="h-8 w-48 text-[13px]"
					placeholder="Any"
					defaultValue={value ?? ''}
					onBlur={(e) => set(e.target.value.trim() || null)}
					onKeyDown={(e) => e.key === 'Enter' && set(e.currentTarget.value.trim() || null)}
				/>
			)}
		</div>
	);
}
