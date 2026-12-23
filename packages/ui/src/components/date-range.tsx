/**
 * Date range selector: quick relative periods ("This quarter", "Last 30 days") plus custom From / To dates.
 * Encodes cleanly into URL search params as either a preset key or `YYYY-MM-DD..YYYY-MM-DD`.
 */
import { IconCalendar, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { cn } from '../cn.ts';
import { Button } from './button.tsx';
import { inputClass } from './inputs.tsx';
import { Popover, PopoverContent, PopoverTrigger } from './overlay.tsx';

export interface DateRangePreset {
	value: string;
	label: string;
}

export const DATE_RANGE_PRESETS: readonly DateRangePreset[] = [
	{ value: 'thisWeek', label: 'This week' },
	{ value: 'thisMonth', label: 'This month' },
	{ value: 'thisQuarter', label: 'This quarter' },
	{ value: 'thisYear', label: 'This year' },
	{ value: 'last30', label: 'Last 30 days' },
	{ value: 'next30', label: 'Next 30 days' },
];

export interface DateRangeValue {
	preset?: string;
	from?: string;
	to?: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse URL/filter token (`"thisMonth"` or `"2026-01-01..2026-03-31"`). */
export function parseDateRangeToken(raw: string | null | undefined): DateRangeValue | null {
	if (!raw) return null;
	if (raw.includes('..')) {
		const [fromRaw, toRaw] = raw.split('..');
		const from = ISO_DAY.test(fromRaw ?? '') ? fromRaw : undefined;
		const to = ISO_DAY.test(toRaw ?? '') ? toRaw : undefined;
		return from || to ? { from, to } : null;
	}
	return { preset: raw };
}

/** Serialize a `DateRangeValue` back to a compact URL token. */
export function formatDateRangeToken(v: DateRangeValue | null): string | null {
	if (!v) return null;
	if (v.preset) return v.preset;
	if (!v.from && !v.to) return null;
	return `${v.from ?? ''}..${v.to ?? ''}`;
}

function shortIso(day: string): string {
	const [y, m, d] = day.split('-').map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d));
	if (Number.isNaN(dt.getTime())) return day;
	const sameYear = y === new Date().getUTCFullYear();
	return dt.toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		...(sameYear ? {} : { year: 'numeric' }),
		timeZone: 'UTC',
	});
}

export function describeDateRange(v: DateRangeValue | null, presets = DATE_RANGE_PRESETS): string | undefined {
	if (!v) return undefined;
	if (v.preset) return presets.find((p) => p.value === v.preset)?.label ?? v.preset;
	if (v.from && v.to) return `${shortIso(v.from)} – ${shortIso(v.to)}`;
	if (v.from) return `From ${shortIso(v.from)}`;
	if (v.to) return `Until ${shortIso(v.to)}`;
	return undefined;
}

export function DateRangeInput({
	value,
	onChange,
	presets = DATE_RANGE_PRESETS,
	placeholder = 'All dates',
	id,
	className,
}: {
	value: DateRangeValue | null;
	onChange: (next: DateRangeValue | null) => void;
	presets?: readonly DateRangePreset[];
	placeholder?: string;
	id?: string;
	className?: string;
}) {
	const [open, setOpen] = useState(false);
	const [from, setFrom] = useState(value?.from ?? '');
	const [to, setTo] = useState(value?.to ?? '');

	const syncFromValue = (nextOpen: boolean) => {
		setOpen(nextOpen);
		if (nextOpen) {
			setFrom(value?.from ?? '');
			setTo(value?.to ?? '');
		}
	};

	const label = describeDateRange(value, presets);

	const applyCustom = () => {
		const f = ISO_DAY.test(from) ? from : undefined;
		const t = ISO_DAY.test(to) ? to : undefined;
		if (!f && !t) onChange(null);
		else onChange(f && t && f > t ? { from: t, to: f } : { from: f, to: t });
		setOpen(false);
	};

	return (
		<Popover open={open} onOpenChange={syncFromValue}>
			<PopoverTrigger asChild>
				<button
					type="button"
					id={id}
					className={cn(
						inputClass,
						'flex h-8 w-52 items-center justify-between gap-1.5 px-2.5 text-left text-[13px]',
						className,
					)}
				>
					<span className="flex min-w-0 items-center gap-1.5">
						<IconCalendar className="size-3.5 shrink-0 text-muted" aria-hidden />
						<span className={cn('truncate', !label && 'text-faint')}>{label ?? placeholder}</span>
					</span>
					{label && (
						// biome-ignore lint/a11y/useSemanticElements: clear control inside trigger button
						<span
							role="button"
							tabIndex={-1}
							aria-label="Clear date range"
							className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg"
							onPointerDown={(e) => {
								e.preventDefault();
								e.stopPropagation();
								onChange(null);
							}}
						>
							<IconX className="size-3.5" />
						</span>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent align="start" className="flex w-72 flex-col gap-3 p-3">
				<div className="flex flex-wrap gap-1.5">
					{presets.map((p) => {
						const active = value?.preset === p.value;
						return (
							<button
								key={p.value}
								type="button"
								aria-pressed={active}
								onClick={() => {
									onChange(active ? null : { preset: p.value });
									setOpen(false);
								}}
								className={cn(
									'press rounded-control border px-2 py-1 text-xs font-medium transition-colors',
									active ? 'border-primary bg-primary text-on-primary' : 'border-line bg-subtle text-fg hover:bg-hover',
								)}
							>
								{p.label}
							</button>
						);
					})}
				</div>
				<div className="border-t border-line pt-2.5">
					<div className="mb-1.5 text-xs font-medium text-muted">Custom range</div>
					<div className="grid grid-cols-2 gap-2">
						<label className="flex flex-col gap-1 text-[11px] text-muted">
							From
							<input
								type="date"
								value={from}
								onChange={(e) => setFrom(e.target.value)}
								className={cn(inputClass, 'h-8 px-2 text-xs')}
							/>
						</label>
						<label className="flex flex-col gap-1 text-[11px] text-muted">
							To
							<input
								type="date"
								value={to}
								onChange={(e) => setTo(e.target.value)}
								className={cn(inputClass, 'h-8 px-2 text-xs')}
							/>
						</label>
					</div>
					<div className="mt-2.5 flex items-center justify-end gap-1.5">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => {
								setFrom('');
								setTo('');
								onChange(null);
								setOpen(false);
							}}
						>
							Reset
						</Button>
						<Button type="button" variant="primary" size="sm" onClick={applyCustom}>
							Apply
						</Button>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
