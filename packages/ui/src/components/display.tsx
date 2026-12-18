/** Small things that show: chips, avatars, placeholders, cards, empty states, text. */
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../cn.ts';

export function Spinner({ className }: { className?: string }) {
	return (
		<svg className={cn('size-4 animate-spin text-current', className)} viewBox="0 0 24 24" fill="none" aria-hidden>
			<circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
			<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
		</svg>
	);
}

/**
 * A coloured chip (a choice, a status, a tag). `color` is a palette name; its colours come from the theme and are
 * checked for contrast in light and dark.
 */
export function Chip({
	color = 'slate',
	children,
	className,
	dot,
	variant = 'soft',
	title,
}: {
	color?: string;
	children: ReactNode;
	className?: string;
	/** A coloured dot before the text. */
	dot?: boolean;
	variant?: 'soft' | 'outline';
	title?: string;
}) {
	const name = /^[a-z]+$/.test(color) ? color : 'slate';
	return (
		<span
			title={title}
			className={cn(
				'inline-flex max-w-full items-center gap-1.5 rounded-control border px-2 py-px text-xs font-medium leading-5 whitespace-nowrap',
				className,
			)}
			style={{
				background: variant === 'soft' ? `var(--chip-${name}-bg)` : 'transparent',
				color: `var(--chip-${name}-fg)`,
				borderColor: variant === 'soft' ? 'transparent' : `var(--chip-${name}-border)`,
			}}
		>
			{dot && <span className="size-1.5 shrink-0 rounded-full" style={{ background: `var(--chip-${name}-dot)` }} />}
			<span className="truncate">{children}</span>
		</span>
	);
}

const AVATAR_COLORS = ['indigo', 'teal', 'amber', 'rose', 'sky', 'violet', 'lime', 'orange', 'pink', 'cyan'];

function initials(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** A person: their picture, or their initials on a colour that is always the same for the same name. */
export function Avatar({
	name,
	src,
	size = 22,
	className,
}: {
	name: string;
	src?: string;
	size?: number;
	className?: string;
}) {
	let hash = 0;
	for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
	const color = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
	return (
		<span
			className={cn(
				'inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full',
				className,
			)}
			style={{ width: size, height: size, background: `var(--chip-${color}-bg)`, color: `var(--chip-${color}-fg)` }}
		>
			{src ? (
				<img src={src} alt={name} className="size-full object-cover" loading="lazy" />
			) : (
				<span className="font-semibold" style={{ fontSize: Math.max(9, size * 0.42) }} aria-hidden>
					{initials(name)}
				</span>
			)}
		</span>
	);
}

/** A placeholder shaped like what is loading (§7.9.4). */
export function Skeleton({ className }: { className?: string }) {
	return <div aria-hidden className={cn('animate-shimmer rounded-control bg-hover', className)} />;
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
	return <div className={cn('rounded-ui border border-line bg-surface shadow-ui', className)} {...props} />;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<kbd
			className={cn(
				'inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-subtle px-1 font-ui text-[11px] font-medium text-muted',
				className,
			)}
		>
			{children}
		</kbd>
	);
}

export function Progress({ value, className, label }: { value: number; className?: string; label?: string }) {
	const v = Math.max(0, Math.min(100, value));
	return (
		<div
			role="progressbar"
			aria-valuenow={v}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-label={label}
			className={cn('h-1.5 w-full overflow-hidden rounded-full bg-hover', className)}
		>
			<div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${v}%` }} />
		</div>
	);
}

/** An empty view (§7.9.4): an icon, one sentence, and the main thing to do. */
export function EmptyState({
	icon,
	title,
	description,
	action,
	className,
}: {
	icon?: ReactNode;
	title: string;
	description?: string;
	action?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn('flex animate-enter flex-col items-center justify-center gap-3 px-6 py-14 text-center', className)}
		>
			{icon && (
				<div className="flex size-12 animate-float items-center justify-center rounded-full bg-soft text-on-soft [&_svg]:size-6">
					{icon}
				</div>
			)}
			<div className="space-y-1">
				<p className="text-[15px] font-semibold">{title}</p>
				{description && <p className="mx-auto max-w-sm text-sm text-muted">{description}</p>}
			</div>
			{action}
		</div>
	);
}

export function Heading({
	level = 2,
	className,
	children,
}: {
	level?: 1 | 2 | 3 | 4;
	className?: string;
	children: ReactNode;
}) {
	const H = `h${level}` as const;
	const size = { 1: 'text-2xl', 2: 'text-xl', 3: 'text-base', 4: 'text-sm' }[level];
	return <H className={cn(size, 'font-semibold tracking-tight text-fg', className)}>{children}</H>;
}

export function Text({
	size = 'sm',
	muted,
	className,
	children,
}: {
	size?: 'xs' | 'sm' | 'md';
	muted?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const s = { xs: 'text-xs', sm: 'text-sm', md: 'text-[15px]' }[size];
	return <p className={cn(s, muted ? 'text-muted' : 'text-fg', className)}>{children}</p>;
}

export function Separator({ className }: { className?: string }) {
	return <hr className={cn('h-px w-full border-0 bg-line', className)} />;
}

/** A vertical timeline (a record's history, a custom block's events). */
export function Timeline({ children, className }: { children: ReactNode; className?: string }) {
	return <ol className={cn('relative space-y-4 border-l border-line pl-5', className)}>{children}</ol>;
}

Timeline.Item = function TimelineItem({
	title,
	children,
	icon,
	index = 0,
}: {
	title: ReactNode;
	children?: ReactNode;
	icon?: ReactNode;
	/** Its place in the timeline, to stagger the entries in. */
	index?: number;
}) {
	return (
		<li className="relative animate-enter" style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}>
			<span className="absolute -left-[27px] top-1 flex size-3.5 items-center justify-center rounded-full border-2 border-bg bg-primary text-on-primary [&_svg]:size-2.5">
				{icon}
			</span>
			<div className="text-sm font-medium">{title}</div>
			{children && <div className="mt-0.5 text-sm text-muted">{children}</div>}
		</li>
	);
};
