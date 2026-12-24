/**
 * Dates and times (§7.6): type the way you'd say it ("fri 3pm") or pick from a calendar. Shows the date the
 * person's way; stores `YYYY-MM-DD`, or an ISO date-time.
 */
import { IconCalendar } from '@tabler/icons-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { cn } from '../cn.ts';
import { ymd } from '../relative-day.ts';
import { inputClass } from './inputs.tsx';
import { Popover, PopoverAnchor, PopoverContent } from './overlay.tsx';

/** The calendar and natural-language parser load on demand: showing a list needs neither. */
const MonthPicker = lazy(() => import('./month-picker.tsx'));
const loadDates = () => import('../dates.ts');

function toLocalParts(value: string | null, kind: 'date' | 'datetime'): { date?: string; time?: string } {
	if (!value) return {};
	if (kind === 'date') return { date: value.slice(0, 10) };
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) return {};
	return { date: ymd(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
}

export function formatDateValue(value: string | null, kind: 'date' | 'datetime'): string {
	if (!value) return '';
	const { date, time } = toLocalParts(value, kind);
	if (!date) return value;
	const [y, m, d] = date.split('-').map(Number);
	const dt = new Date(y, m - 1, d, ...(time ? (time.split(':').map(Number) as [number, number]) : [0, 0]));
	const thisYear = y === new Date().getFullYear();
	return dt.toLocaleString(undefined, {
		month: 'short',
		day: 'numeric',
		...(thisYear ? {} : { year: 'numeric' }),
		...(kind === 'datetime' ? { hour: 'numeric', minute: '2-digit' } : {}),
	});
}

export function DateInput({
	value,
	onChange,
	kind = 'date',
	id,
	invalid,
	describedBy,
	disabled,
	placeholder,
	autoFocus,
	bare,
	onDone,
	className,
}: {
	value: string | null;
	onChange: (v: string | null) => void;
	kind?: 'date' | 'datetime';
	id?: string;
	invalid?: boolean;
	describedBy?: string;
	disabled?: boolean;
	placeholder?: string;
	autoFocus?: boolean;
	/** A grid cell: no border. */
	bare?: boolean;
	/** Editing finished (Enter, Escape, or picking a day). */
	onDone?: () => void;
	className?: string;
}) {
	const [open, setOpen] = useState(Boolean(autoFocus));
	const [text, setText] = useState(formatDateValue(value, kind));
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		if (!focused) setText(formatDateValue(value, kind));
	}, [value, kind, focused]);
	const parts = toLocalParts(value, kind);
	const emit = (date: string | undefined, time?: string) => {
		if (!date) return onChange(null);
		if (kind === 'date') return onChange(date);
		const [y, m, d] = date.split('-').map(Number);
		const [h, mi] = (time ?? parts.time ?? '09:00').split(':').map(Number);
		onChange(new Date(y, m - 1, d, h, mi).toISOString());
	};
	const commit = (after?: () => void) => {
		const t = text.trim();
		if (!t) {
			emit(undefined);
			after?.();
			return;
		}
		void loadDates().then(({ parseDate }) => {
			const parsed = parseDate(t);
			if (parsed) emit(parsed.date, parsed.time);
			else setText(formatDateValue(value, kind));
			after?.();
		});
	};
	const selected = parts.date ? new Date(`${parts.date}T00:00:00`) : undefined;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverAnchor asChild>
				<div className={cn('relative', className)}>
					<input
						id={id}
						// biome-ignore lint/a11y/noAutofocus: only when the person just asked to change this date
						autoFocus={autoFocus}
						disabled={disabled}
						aria-invalid={invalid || undefined}
						aria-describedby={describedBy}
						placeholder={placeholder ?? (kind === 'date' ? 'e.g. tomorrow, fri, dec 5' : 'e.g. fri 3pm')}
						className={cn(
							bare ? 'size-full min-h-8 bg-transparent px-2 text-sm outline-none' : cn(inputClass, 'h-control pr-9'),
						)}
						value={text}
						onFocus={() => {
							void loadDates();
							setFocused(true);
							setOpen(true);
						}}
						onBlur={() => {
							setFocused(false);
							commit();
						}}
						onChange={(e) => setText(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								setOpen(false);
								commit(() => onDone?.());
							}
							if (e.key === 'Escape') {
								setOpen(false);
								onDone?.();
							}
						}}
					/>
					{!bare && (
						<IconCalendar className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted" />
					)}
				</div>
			</PopoverAnchor>
			<PopoverContent
				className="p-2"
				onOpenAutoFocus={(e) => e.preventDefault()}
				onInteractOutside={(e) => {
					if ((e.target as HTMLElement).id === id) e.preventDefault();
				}}
			>
				<Suspense fallback={<div className="h-72 w-64" />}>
					<MonthPicker
						selected={selected}
						onSelect={(d) => {
							emit(d ? ymd(d) : undefined);
							if (kind === 'date') {
								setOpen(false);
								onDone?.();
							}
						}}
					/>
				</Suspense>
				{kind === 'datetime' && (
					<div className="mt-2 flex items-center gap-2 border-t border-line pt-2">
						<span className="text-xs text-muted">Time</span>
						<input
							type="time"
							className={cn(inputClass, 'h-8 w-32')}
							value={parts.time ?? ''}
							onChange={(e) => emit(parts.date ?? ymd(new Date()), e.target.value || undefined)}
						/>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
