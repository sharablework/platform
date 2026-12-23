/**
 * A chart block (§7.9.5): drawn in, in the theme's colours, with a text summary and its data as a table for screen
 * readers (§7.9.7). Its own module, so the charting library loads only when a page has a chart.
 */
import type { Block, ResolvedRecordType } from '@sharablework/metadata';
import type { QueryResult } from '@sharablework/renderer';
import { cn, seriesColors, useMotionSettings, useTheme } from '@sharablework/ui';
import { type ReactNode, useState } from 'react';
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	Tooltip as ChartTooltip,
	ComposedChart,
	Line,
	LineChart,
	Pie,
	PieChart,
	ReferenceLine,
	ResponsiveContainer,
	Scatter,
	ScatterChart,
	XAxis,
	YAxis,
} from 'recharts';
import { compact, textOf } from './query-text.ts';

export default function Chart({
	result,
	rt,
	block,
	selectedValue,
	onSelect,
}: {
	result: QueryResult;
	rt: ResolvedRecordType | undefined;
	block: Extract<Block, { kind: 'chart' }>;
	selectedValue?: string | null;
	onSelect?: (value: string) => void;
}) {
	const { theme, scheme } = useTheme();
	const motion = useMotionSettings();
	// Hovering a slice brings it forward as the others fade back (§7.9.3).
	const [hot, setHot] = useState<number | null>(null);
	if (!result.rows.length) return <p className="text-sm text-muted">Nothing to show yet.</p>;
	const labelOf = (name: string) => result.columns.find((c) => c.name === name)?.label ?? name;
	const data: Record<string, number | string>[] = result.rows.map((row) => ({
		...Object.fromEntries(block.series.map((s) => [s, Number(row[s] ?? 0)])),
		__x: textOf(result, rt, block.x, row[block.x]),
		__raw: row[block.x] === null || row[block.x] === undefined ? '' : String(row[block.x]),
	}));
	const colors = seriesColors(
		theme,
		scheme,
		Math.max(
			block.series.length,
			block.chart === 'pie' || block.chart === 'donut' || block.chart === 'funnel' ? data.length : 1,
		),
	);
	const format = (v: number) => textOf(result, rt, block.series[0], v);
	// `draw` (§7.9.3): series draw in, and move to their new values when a filter changes.
	const anim = {
		isAnimationActive: !motion.reduced,
		animationDuration: Math.round(600 * motion.time),
		animationEasing: 'ease-out' as const,
	};
	const axis = { stroke: 'var(--ui-muted-fg)', fontSize: 12, tickLine: false, axisLine: false };
	const counts = block.series.every((s) => {
		const fn = result.columns.find((c) => c.name === s)?.fn;
		return fn === 'count' || fn === 'countDistinct';
	});
	const tooltip = (
		<ChartTooltip
			cursor={{ fill: 'var(--ui-hover)', stroke: 'var(--ui-border-strong)' }}
			formatter={(v, name) => [format(Number(v)), labelOf(String(name))]}
			contentStyle={{
				background: 'var(--ui-surface)',
				border: '1px solid var(--ui-border)',
				borderRadius: 'var(--ui-radius)',
				boxShadow: 'var(--ui-shadow-lg)',
				fontSize: 13,
				color: 'var(--ui-fg)',
			}}
			labelStyle={{ color: 'var(--ui-muted-fg)', marginBottom: 4 }}
		/>
	);
	// The summary a screen reader hears first (§7.9.7).
	const summary = `${labelOf(block.series[0])} by ${labelOf(block.x)}: ${data
		.slice(0, 6)
		.map((d) => `${d.__x} ${format(Number(d[block.series[0]]))}`)
		.join(', ')}${data.length > 6 ? `, and ${data.length - 6} more` : ''}.`;
	let chart: ReactNode;
	if (block.chart === 'funnel') {
		const steps = data.map((d) => ({
			name: String(d.__x),
			raw: String(d.__raw),
			value: Number(d[block.series[0]] ?? 0),
		}));
		const maxVal = Math.max(...steps.map((s) => s.value), 1);
		chart = (
			<ol className="flex flex-col gap-2 py-1">
				{steps.map((step, i) => {
					const pct = Math.max(4, Math.round((step.value / maxVal) * 100));
					const prev = i > 0 ? steps[i - 1].value : undefined;
					const conv = prev && prev > 0 ? Math.round((step.value / prev) * 100) : undefined;
					const dim = (hot !== null && hot !== i) || (selectedValue && step.raw !== selectedValue);
					return (
						<li
							key={step.name}
							className={cn('flex flex-col gap-1 transition-opacity', dim && 'opacity-45')}
							onMouseEnter={() => setHot(i)}
							onMouseLeave={() => setHot(null)}
						>
							<div className="flex items-baseline justify-between gap-2 text-xs">
								<span className="truncate font-medium text-fg">{step.name}</span>
								<span className="flex shrink-0 items-baseline gap-2 tabular">
									<span className="font-semibold text-fg">{format(step.value)}</span>
									{conv !== undefined && <span className="text-[11px] text-muted">{conv}%</span>}
								</span>
							</div>
							<button
								type="button"
								disabled={!onSelect}
								onClick={() => onSelect && step.raw && onSelect(step.raw)}
								className={cn(
									'h-6 w-full overflow-hidden rounded-control bg-subtle text-left',
									onSelect && 'cursor-pointer',
								)}
							>
								<span
									className="block h-full rounded-control transition-[width] duration-300"
									style={{ width: `${pct}%`, background: colors[i % colors.length] }}
								/>
							</button>
						</li>
					);
				})}
			</ol>
		);
	} else if (block.chart === 'pie' || block.chart === 'donut') {
		const pie = data.map((d) => ({
			name: String(d.__x),
			raw: String(d.__raw),
			value: Number(d[block.series[0]] ?? 0),
		}));
		chart = (
			<div className="flex flex-col items-center gap-3 sm:flex-row">
				<div className="h-52 w-52 shrink-0">
					<ResponsiveContainer>
						<PieChart accessibilityLayer={false}>
							<Pie
								rootTabIndex={-1}
								data={pie}
								dataKey="value"
								nameKey="name"
								innerRadius={block.chart === 'donut' ? '62%' : 0}
								outerRadius="100%"
								paddingAngle={block.chart === 'donut' ? 2 : 0}
								stroke="var(--ui-surface)"
								strokeWidth={2}
								onMouseEnter={(_, i) => setHot(i)}
								onMouseLeave={() => setHot(null)}
								onClick={(_, i) => onSelect && pie[i]?.raw && onSelect(pie[i].raw)}
								{...anim}
							>
								{pie.map((p, i) => {
									const dim = (hot !== null && hot !== i) || (selectedValue && p.raw !== selectedValue);
									return (
										<Cell
											key={p.name}
											fill={colors[i % colors.length]}
											fillOpacity={dim ? 0.35 : 1}
											style={{ transition: 'fill-opacity 200ms ease-out', cursor: onSelect ? 'pointer' : undefined }}
										/>
									);
								})}
							</Pie>
							{tooltip}
						</PieChart>
					</ResponsiveContainer>
				</div>
				<ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[13px] sm:flex-col">
					{pie.map((p, i) => {
						const dim = (hot !== null && hot !== i) || (selectedValue && p.raw !== selectedValue);
						const content = (
							<>
								<span className="size-2.5 rounded-sm" style={{ background: colors[i % colors.length] }} />
								<span className="text-muted">{p.name}</span>
								<span className="font-medium tabular">{format(p.value)}</span>
							</>
						);
						return (
							<li
								key={p.name}
								className={cn('flex items-center gap-2 transition-opacity', dim && 'opacity-45')}
								onMouseEnter={() => setHot(i)}
								onMouseLeave={() => setHot(null)}
							>
								{onSelect ? (
									<button
										type="button"
										className="flex cursor-pointer items-center gap-2 text-left"
										onClick={() => p.raw && onSelect(p.raw)}
									>
										{content}
									</button>
								) : (
									content
								)}
							</li>
						);
					})}
				</ul>
			</div>
		);
	} else {
		const common = { data, margin: { top: 8, right: 8, bottom: 0, left: 0 } };
		const grid = <CartesianGrid vertical={false} stroke="var(--ui-border)" strokeDasharray="3 3" />;
		const x = <XAxis dataKey="__x" {...axis} tickMargin={8} minTickGap={16} />;
		const y = <YAxis {...axis} width={48} allowDecimals={!counts} tickFormatter={(v) => compact(Number(v))} />;
		const refLine = block.referenceLine ? (
			<ReferenceLine
				y={block.chart === 'horizontalBar' ? undefined : block.referenceLine.value}
				x={block.chart === 'horizontalBar' ? block.referenceLine.value : undefined}
				stroke="var(--ui-muted-fg)"
				strokeDasharray="4 4"
				label={
					block.referenceLine.label
						? { value: block.referenceLine.label, fill: 'var(--ui-muted-fg)', fontSize: 11, position: 'insideTopRight' }
						: undefined
				}
			/>
		) : null;
		chart =
			block.chart === 'line' ? (
				<LineChart accessibilityLayer={false} {...common}>
					{grid}
					{x}
					{y}
					{refLine}
					{tooltip}
					{block.series.map((s, i) => (
						<Line
							key={s}
							type="monotone"
							dataKey={s}
							name={s}
							stroke={colors[i]}
							strokeWidth={2.25}
							dot={false}
							activeDot={{ r: 4 }}
							{...anim}
						/>
					))}
				</LineChart>
			) : block.chart === 'area' ? (
				<AreaChart accessibilityLayer={false} {...common}>
					<defs>
						{block.series.map((s, i) => (
							<linearGradient key={s} id={`fill-${s}`} x1="0" y1="0" x2="0" y2="1">
								<stop offset="0%" stopColor={colors[i]} stopOpacity={0.28} />
								<stop offset="100%" stopColor={colors[i]} stopOpacity={0.02} />
							</linearGradient>
						))}
					</defs>
					{grid}
					{x}
					{y}
					{refLine}
					{tooltip}
					{block.series.map((s, i) => (
						<Area
							key={s}
							type="monotone"
							dataKey={s}
							name={s}
							stroke={colors[i]}
							strokeWidth={2}
							fill={`url(#fill-${s})`}
							{...anim}
						/>
					))}
				</AreaChart>
			) : block.chart === 'scatter' ? (
				<ScatterChart accessibilityLayer={false} {...common}>
					{grid}
					{x}
					{y}
					{tooltip}
					{block.series.map((s, i) => (
						<Scatter key={s} dataKey={s} name={s} fill={colors[i]} {...anim} />
					))}
				</ScatterChart>
			) : block.chart === 'combo' ? (
				<ComposedChart accessibilityLayer={false} {...common} barCategoryGap="22%">
					{grid}
					{x}
					{y}
					{refLine}
					{tooltip}
					{block.series.map((s, i) =>
						i === 0 ? (
							<Bar
								key={s}
								dataKey={s}
								name={s}
								fill={colors[i]}
								radius={[4, 4, 0, 0]}
								maxBarSize={44}
								onClick={onSelect ? (_d, idx) => data[idx]?.__raw && onSelect(String(data[idx].__raw)) : undefined}
								style={onSelect ? { cursor: 'pointer' } : undefined}
								{...anim}
							/>
						) : (
							<Line
								key={s}
								type="monotone"
								dataKey={s}
								name={s}
								stroke={colors[i]}
								strokeWidth={2.25}
								dot={{ r: 3 }}
								activeDot={{ r: 5 }}
								{...anim}
							/>
						),
					)}
				</ComposedChart>
			) : block.chart === 'horizontalBar' ? (
				<BarChart accessibilityLayer={false} {...common} layout="vertical" barCategoryGap="20%">
					<CartesianGrid horizontal={false} stroke="var(--ui-border)" strokeDasharray="3 3" />
					<XAxis type="number" {...axis} allowDecimals={!counts} tickFormatter={(v) => compact(Number(v))} />
					<YAxis type="category" dataKey="__x" {...axis} width={96} tickMargin={6} />
					{refLine}
					{tooltip}
					{block.series.map((s, i) => (
						<Bar
							key={s}
							dataKey={s}
							name={s}
							fill={colors[i]}
							radius={[0, 4, 4, 0]}
							maxBarSize={32}
							onClick={onSelect ? (_d, idx) => data[idx]?.__raw && onSelect(String(data[idx].__raw)) : undefined}
							style={onSelect ? { cursor: 'pointer' } : undefined}
							{...anim}
						>
							{onSelect &&
								data.map((d) => (
									<Cell
										key={String(d.__raw || d.__x)}
										fill={colors[i]}
										fillOpacity={selectedValue && String(d.__raw) !== selectedValue ? 0.35 : 1}
									/>
								))}
						</Bar>
					))}
				</BarChart>
			) : (
				<BarChart accessibilityLayer={false} {...common} barCategoryGap="22%">
					{grid}
					{x}
					{y}
					{refLine}
					{tooltip}
					{block.series.map((s, i) => (
						<Bar
							key={s}
							dataKey={s}
							name={s}
							stackId={block.chart === 'stackedBar' ? 'stack' : undefined}
							fill={colors[i]}
							radius={
								block.chart === 'stackedBar'
									? i === block.series.length - 1
										? [4, 4, 0, 0]
										: [0, 0, 0, 0]
									: [4, 4, 0, 0]
							}
							maxBarSize={48}
							onClick={onSelect ? (_d, idx) => data[idx]?.__raw && onSelect(String(data[idx].__raw)) : undefined}
							style={onSelect ? { cursor: 'pointer' } : undefined}
							{...anim}
						>
							{onSelect &&
								data.map((d) => (
									<Cell
										key={String(d.__raw || d.__x)}
										fill={colors[i]}
										fillOpacity={selectedValue && String(d.__raw) !== selectedValue ? 0.35 : 1}
									/>
								))}
						</Bar>
					))}
				</BarChart>
			);
		chart = (
			<div className="h-60 w-full">
				<ResponsiveContainer>{chart as React.ReactElement}</ResponsiveContainer>
			</div>
		);
	}
	return (
		<figure aria-label={summary}>
			<div aria-hidden>{chart}</div>
			{block.series.length > 1 && block.chart !== 'pie' && block.chart !== 'donut' && block.chart !== 'funnel' && (
				<ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
					{block.series.map((s, i) => (
						<li key={s} className="flex items-center gap-1.5">
							<span className="size-2.5 rounded-sm" style={{ background: colors[i] }} />
							{labelOf(s)}
						</li>
					))}
				</ul>
			)}
			<figcaption className="sr-only">{summary}</figcaption>
			<table className="sr-only">
				<thead>
					<tr>
						<th>{labelOf(block.x)}</th>
						{block.series.map((s) => (
							<th key={s}>{labelOf(s)}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{data.map((d, i) => (
						<tr key={`d${i}`}>
							<td>{d.__x}</td>
							{block.series.map((s) => (
								<td key={s}>{format(Number(d[s]))}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</figure>
	);
}
