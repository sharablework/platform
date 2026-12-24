/**
 * A value as it shows (§7.4, §7.9.5): metadata decides through the display intermediate form, this only draws it.
 * Choices are coloured chips, people have avatars, links show titles, dates near today read relatively.
 */

import {
	type DisplaySegment,
	type DisplayValue,
	dateFormat,
	type FieldType,
	formatValue,
	type ResolvedField,
	type Tone,
} from '@sharablework/metadata';
import { recordTypeForTable } from '@sharablework/renderer';
import { Avatar, Chip, cn, Progress, relativeDay, Tooltip } from '@sharablework/ui';
import { IconCheck, IconFile, IconLock, IconMail, IconPhone } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { PeekLink, parsePeek } from '../peek.tsx';

function stripMarkdown(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^\s*(?:>|[-*+]|\d+[.)])\s+/gm, '')
		.replace(/(\*\*|__|\*|_)/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function compactJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.length} ${value.length === 1 ? 'item' : 'items'}]`;
	if (value && typeof value === 'object') {
		const n = Object.keys(value as Record<string, unknown>).length;
		return `{${n} ${n === 1 ? 'key' : 'keys'}}`;
	}
	return String(value);
}

const TONE: Record<Tone, string> = {
	neutral: 'slate',
	positive: 'green',
	warning: 'amber',
	negative: 'red',
	info: 'sky',
};

/** Choices without a colour of their own get one, so that neighbouring choices always differ. */
export const OPTION_PALETTE = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet', 'lime', 'orange', 'pink', 'cyan'];

export function optionColor(field: ResolvedField, label: string, color?: string): string {
	if (color) return color;
	const i = field.options?.findIndex((o) => o.label === label || o.value === label) ?? -1;
	return i >= 0 ? (field.options?.[i]?.color ?? OPTION_PALETTE[i % OPTION_PALETTE.length]) : 'slate';
}

/** The colour name a chip or badge is drawn in: its own, its tone's, or its choice's (the Studio uses it too). */
export function segmentColor(field: ResolvedField, seg: DisplaySegment): string {
	if (seg.color) return seg.color;
	if (seg.tone) return TONE[seg.tone];
	return optionColor(field, seg.text);
}

/** Types whose values line up on the right, with figures of equal width. */
export const NUMERIC: ReadonlySet<FieldType> = new Set(['number', 'currency', 'percent']);

export function FieldValue({
	field,
	value,
	compact,
	record,
	className,
}: {
	field: ResolvedField;
	value: unknown;
	/** One line (grid cells, cards). */
	compact?: boolean;
	/** The whole record, for a render function (§9.4). */
	record?: Record<string, unknown>;
	className?: string;
}) {
	const env = useRuntimeEnv();
	const script = field.renderer ? env.runtime.renderers?.[field.renderer] : undefined;
	const [custom, setCustom] = useState<DisplayValue | undefined>(undefined);
	const renderKey = script ? JSON.stringify([script.hash, field.name, value, record?.id, record?.version]) : undefined;
	useEffect(() => {
		let live = true;
		setCustom(undefined);
		if (script && typeof Worker !== 'undefined') {
			void import('./renderers.ts')
				.then(({ renderWith }) =>
					renderWith(script, {
						value,
						record: record ?? {},
						field: { name: field.name, label: field.label, type: field.type },
						timeZone: env.runtime.timeZone,
					}),
				)
				.then((r) => {
					if (live) setCustom(r);
				});
		}
		return () => {
			live = false;
		};
	}, [renderKey]);
	const d =
		custom && !field.mask
			? custom
			: formatValue(field, value, {
					locale: navigator.language,
					timeZone: env.runtime.timeZone,
					memberName: (id) => env.runtime.members.find((m) => m.id === id)?.displayName,
					referenceHref: (target, id) => {
						const rt = recordTypeForTable(env.runtime, target);
						if (!rt) return undefined;
						return env.peek ? `?open=${rt.name}:${id}` : env.recordPath(rt.name, id);
					},
				});
	if (d.isEmpty) return <span className={cn('text-muted/70', className)}>—</span>;
	// Compact rich field formatting (detail-view rich viewers are rendered inside lazy-loaded Detail.tsx).
	if (!custom && !field.mask) {
		if (field.type === 'file' && value && typeof value === 'object' && 'id' in (value as object)) {
			const file = value as { id: string; name?: string };
			const href = `${env.source.base}/_files/${encodeURIComponent(file.id)}?download=1`;
			return (
				<a
					href={href}
					download={file.name ?? 'file'}
					onClick={(e) => e.stopPropagation()}
					className={cn('inline-flex max-w-full items-center hover:opacity-85', className)}
				>
					<Chip color="slate">
						<IconFile className="mr-1 inline size-3" />
						{file.name ?? 'File'}
					</Chip>
				</a>
			);
		}
		if (field.type === 'richText' && compact) {
			const raw =
				typeof value === 'object' && value && 'value' in value
					? String((value as { value: unknown }).value)
					: String(value);
			return <span className={cn('min-w-0 truncate', className)}>{stripMarkdown(raw)}</span>;
		}
		if (field.type === 'json' && compact) {
			return (
				<span className={cn('min-w-0 truncate font-mono text-xs text-muted', className)}>{compactJson(value)}</span>
			);
		}
	}
	// Dates near today read relatively; the exact date is on hover.
	if (
		!custom &&
		!field.mask &&
		d.segments[0]?.presentation !== 'masked' &&
		(field.type === 'date' || field.type === 'datetime') &&
		typeof value === 'string'
	) {
		const exact = d.segments[0]?.text ?? '';
		const rel = relativeDay(field.type === 'date' ? value : localDay(value));
		const short = shortDate(value, field.type === 'datetime', env.runtime.timeZone);
		const overdue = rel && field.type === 'date' && value.slice(0, 10) < localDay(new Date().toISOString());
		const shown = (
			<span className={cn('truncate tabular', className)} title={compact ? exact : undefined}>
				{rel ? (
					<span className={cn(overdue && 'text-danger-text')}>
						{capitalize(rel)}
						{field.type === 'datetime' &&
							`, ${dateFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value))}`}
					</span>
				) : (
					short
				)}
			</span>
		);
		// In a grid a cell's native hover text is enough; a tooltip per cell costs scrolling (§7.9.8).
		return compact ? shown : <Tooltip label={exact}>{shown}</Tooltip>;
	}
	return (
		<span
			className={cn(
				'flex min-w-0 items-center gap-1',
				compact ? 'flex-nowrap overflow-hidden' : 'flex-wrap',
				compact && NUMERIC.has(field.type) && 'justify-end',
				className,
			)}
		>
			{d.segments.map((s, i) => (
				<Segment key={`${s.text}-${i}`} field={field} seg={s} compact={compact} />
			))}
		</span>
	);
}

/** A date as people write it: "Dec 21" this year, "Dec 21, 2027" otherwise; with the time for date-times. */
function shortDate(value: string, withTime: boolean, timeZone: string): string {
	const d = withTime ? new Date(value) : new Date(`${value.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return value;
	const tz = withTime ? timeZone : 'UTC';
	const years = dateFormat('en', { year: 'numeric', timeZone: tz });
	const sameYear = years.format(d) === years.format(new Date());
	return dateFormat(undefined, {
		month: 'short',
		day: 'numeric',
		...(sameYear ? {} : { year: 'numeric' }),
		...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
		timeZone: tz,
	}).format(d);
}

function localDay(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Segment({ field, seg, compact }: { field: ResolvedField; seg: DisplaySegment; compact?: boolean }) {
	switch (seg.presentation) {
		case 'badge':
			if (field.type === 'boolean')
				return seg.tone === 'positive' ? (
					<span className="inline-flex size-5 items-center justify-center rounded-full bg-soft text-on-soft">
						<IconCheck className="size-3.5" aria-label="Yes" />
					</span>
				) : (
					<span className="text-muted/70" role="img" aria-label="No">
						—
					</span>
				);
			return (
				<Chip color={segmentColor(field, seg)} dot>
					{seg.text}
				</Chip>
			);
		case 'chip':
			if (field.type === 'file')
				return (
					<Chip color="slate">
						<IconFile className="mr-1 inline size-3" />
						{seg.text}
					</Chip>
				);
			return <Chip color={segmentColor(field, seg)}>{seg.text}</Chip>;
		case 'avatar':
			return (
				<span className="inline-flex min-w-0 items-center gap-1.5">
					<Avatar name={seg.text} size={20} />
					<span className="truncate">{seg.text}</span>
				</span>
			);
		case 'link': {
			const icon =
				field.type === 'email' ? (
					<IconMail className="size-3.5 shrink-0" />
				) : field.type === 'phone' ? (
					<IconPhone className="size-3.5 shrink-0" />
				) : null;
			const cls =
				'inline-flex min-w-0 items-center gap-1 text-accent underline-offset-2 hover:underline focus-visible:underline';
			const peek = seg.href?.startsWith('?open=') ? parsePeek(seg.href.slice(6)) : undefined;
			if (peek)
				return (
					<PeekLink {...peek} className={cn(cls, 'font-medium')} onClick={(e) => e.stopPropagation()}>
						<span className="truncate">{seg.text}</span>
					</PeekLink>
				);
			if (seg.href?.startsWith('/') && !seg.href.startsWith('//'))
				return (
					<Link to={seg.href} className={cn(cls, 'font-medium')} onClick={(e) => e.stopPropagation()}>
						<span className="truncate">{seg.text}</span>
					</Link>
				);
			if (!seg.href || !/^(https?:|mailto:|tel:)/i.test(seg.href))
				return (
					<span className="truncate">
						{icon}
						{seg.text}
					</span>
				);
			return (
				<a href={seg.href} className={cls} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
					{icon}
					<span className="truncate">{seg.text}</span>
				</a>
			);
		}
		case 'masked':
			return (
				<Tooltip label="Hidden by your organisation's data rules">
					<span className="inline-flex items-center gap-1 text-muted">
						<IconLock className="size-3.5" />
						{seg.text}
					</span>
				</Tooltip>
			);
		case 'progress':
			return (
				<span className="flex min-w-0 items-center gap-2">
					<Progress value={seg.value ?? 0} className="w-16" label={seg.text || field.label} />
					{seg.text && <span className="truncate text-xs tabular text-muted">{seg.text}</span>}
				</span>
			);
		default:
			if (field.type === 'percent' && seg.value !== undefined)
				return (
					<span className="flex min-w-0 items-center gap-2">
						<Progress value={seg.value} className="w-14" label={field.label} />
						<span className="tabular">{seg.text}</span>
					</span>
				);
			return (
				<span
					className={cn(
						'min-w-0',
						compact ? 'truncate' : field.type === 'longText' ? 'whitespace-pre-wrap' : 'break-words',
						NUMERIC.has(field.type) && 'tabular',
					)}
				>
					{seg.text}
				</span>
			);
	}
}
