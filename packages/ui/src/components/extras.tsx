/**
 * Additional `@sharablework/ui` display & navigation primitives: AvatarGroup, Badge, Stat, Breadcrumbs, Pagination,
 * and CopyButton (with animated check feedback).
 */
import { IconCheck, IconChevronLeft, IconChevronRight, IconCopy } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { cn } from '../cn.ts';
import { Button } from './button.tsx';
import { Avatar } from './display.tsx';
import { Tooltip } from './overlay.tsx';

/** Stacked person avatars with an optional `+N` overflow counter. */
export function AvatarGroup({
	people,
	max = 4,
	size = 26,
	className,
}: {
	people: { name: string; src?: string }[];
	max?: number;
	size?: number;
	className?: string;
}) {
	const visible = people.slice(0, max);
	const extra = Math.max(0, people.length - visible.length);
	return (
		<div className={cn('inline-flex items-center -space-x-1.5', className)}>
			{visible.map((p, i) => (
				<Tooltip key={`${p.name}-${i}`} label={p.name}>
					<span className="inline-flex rounded-full ring-2 ring-surface">
						<Avatar name={p.name} src={p.src} size={size} />
					</span>
				</Tooltip>
			))}
			{extra > 0 && (
				<span
					className="inline-flex select-none items-center justify-center rounded-full border border-line bg-subtle font-medium tabular text-muted ring-2 ring-surface"
					style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) }}
					title={`${extra} more`}
				>
					+{extra}
				</span>
			)}
		</div>
	);
}

export type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

const BADGE_CHIP: Record<Exclude<BadgeTone, 'primary'>, string> = {
	neutral: 'slate',
	success: 'green',
	warning: 'amber',
	danger: 'red',
	info: 'sky',
};

/** Compact counter or short status pill (distinct from `Chip` used for table/choice tags). */
export function Badge({
	tone = 'neutral',
	children,
	className,
}: {
	tone?: BadgeTone;
	children: ReactNode;
	className?: string;
}) {
	if (tone === 'primary') {
		return (
			<span
				className={cn(
					'inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold tabular text-on-primary',
					className,
				)}
			>
				{children}
			</span>
		);
	}
	const chip = BADGE_CHIP[tone];
	return (
		<span
			className={cn(
				'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular',
				className,
			)}
			style={{ background: `var(--chip-${chip}-bg)`, color: `var(--chip-${chip}-fg)` }}
		>
			{children}
		</span>
	);
}

/** Reusable KPI stat card for custom dashboards and MCP widgets. */
export function Stat({
	label,
	value,
	delta,
	deltaTone = 'neutral',
	caption,
	className,
}: {
	label: ReactNode;
	value: ReactNode;
	delta?: ReactNode;
	deltaTone?: 'neutral' | 'positive' | 'negative';
	caption?: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn('flex flex-col gap-1 rounded-ui border border-line bg-surface p-4 shadow-ui', className)}>
			<span className="text-xs font-medium text-muted">{label}</span>
			<span className="text-2xl leading-tight font-semibold tracking-tight tabular text-fg">{value}</span>
			{(delta || caption) && (
				<div className="flex flex-wrap items-center gap-1.5 text-xs">
					{delta && (
						<span
							className={cn(
								'font-medium tabular',
								deltaTone === 'positive'
									? 'text-success'
									: deltaTone === 'negative'
										? 'text-danger-text'
										: 'text-muted',
							)}
						>
							{delta}
						</span>
					)}
					{caption && <span className="text-muted">{caption}</span>}
				</div>
			)}
		</div>
	);
}

export interface BreadcrumbItem {
	label: ReactNode;
	href?: string;
	onClick?: () => void;
}

export function Breadcrumbs({ items, className }: { items: BreadcrumbItem[]; className?: string }) {
	if (!items.length) return null;
	return (
		<nav aria-label="Breadcrumb" className={cn('flex flex-wrap items-center gap-1 text-sm text-muted', className)}>
			{items.map((item, i) => {
				const last = i === items.length - 1;
				return (
					<span key={`bc-${i}`} className="inline-flex items-center gap-1">
						{i > 0 && <IconChevronRight className="size-3.5 text-faint" aria-hidden />}
						{last ? (
							<span aria-current="page" className="font-medium text-fg">
								{item.label}
							</span>
						) : item.onClick ? (
							<button type="button" onClick={item.onClick} className="hover:text-fg hover:underline">
								{item.label}
							</button>
						) : item.href ? (
							<a href={item.href} className="hover:text-fg hover:underline">
								{item.label}
							</a>
						) : (
							<span>{item.label}</span>
						)}
					</span>
				);
			})}
		</nav>
	);
}

/** Accessible numbered pagination controls. */
export function Pagination({
	page,
	totalPages,
	onChange,
	className,
}: {
	page: number;
	totalPages: number;
	onChange: (page: number) => void;
	className?: string;
}) {
	if (totalPages <= 1) return null;
	const clamped = Math.max(1, Math.min(totalPages, page));
	const pages: (number | 'ellipsis')[] = [];
	for (let p = 1; p <= totalPages; p++) {
		if (p === 1 || p === totalPages || Math.abs(p - clamped) <= 1) pages.push(p);
		else if (pages.at(-1) !== 'ellipsis') pages.push('ellipsis');
	}
	return (
		<nav aria-label="Pagination" className={cn('flex items-center gap-1', className)}>
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				disabled={clamped <= 1}
				aria-label="Previous page"
				onClick={() => onChange(clamped - 1)}
			>
				<IconChevronLeft className="size-4" />
			</Button>
			{pages.map((p, i) =>
				p === 'ellipsis' ? (
					<span key={`e-${i}`} className="px-1.5 text-xs text-muted">
						…
					</span>
				) : (
					<Button
						key={p}
						type="button"
						size="sm"
						variant={p === clamped ? 'primary' : 'ghost'}
						aria-current={p === clamped ? 'page' : undefined}
						onClick={() => onChange(p)}
						className="h-7 min-w-7 px-2 tabular"
					>
						{p}
					</Button>
				),
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				disabled={clamped >= totalPages}
				aria-label="Next page"
				onClick={() => onChange(clamped + 1)}
			>
				<IconChevronRight className="size-4" />
			</Button>
		</nav>
	);
}

/** Button that copies text to the clipboard and morphs its icon into a check for 1.8s. */
export function CopyButton({
	value,
	label = 'Copy',
	copiedLabel = 'Copied',
	variant = 'secondary',
	size = 'sm',
	iconOnly,
	className,
}: {
	value: string;
	label?: string;
	copiedLabel?: string;
	variant?: 'primary' | 'secondary' | 'soft' | 'ghost';
	size?: 'sm' | 'md' | 'icon' | 'icon-sm';
	iconOnly?: boolean;
	className?: string;
}) {
	const [copied, setCopied] = useState(false);
	const handleCopy = () => {
		void navigator.clipboard?.writeText(value).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1800);
		});
	};
	const btn = (
		<Button
			type="button"
			variant={variant}
			size={iconOnly ? 'icon-sm' : size}
			aria-label={copied ? copiedLabel : label}
			onClick={handleCopy}
			className={className}
		>
			{copied ? <IconCheck className="size-3.5 animate-pop text-success" /> : <IconCopy className="size-3.5" />}
			{!iconOnly && <span>{copied ? copiedLabel : label}</span>}
		</Button>
	);
	return iconOnly ? <Tooltip label={copied ? copiedLabel : label}>{btn}</Tooltip> : btn;
}
