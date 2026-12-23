/** Contextual callout banner for pages, dashboards, portals and custom blocks. */
import { IconAlertTriangle, IconCircleCheck, IconExclamationCircle, IconInfoCircle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { cn } from '../cn.ts';

export type CalloutVariant = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const VARIANT_CHIP: Record<CalloutVariant, string> = {
	neutral: 'slate',
	info: 'sky',
	success: 'green',
	warning: 'amber',
	danger: 'red',
};

const VARIANT_ICON: Record<CalloutVariant, ReactNode> = {
	neutral: <IconInfoCircle className="size-4 shrink-0" />,
	info: <IconInfoCircle className="size-4 shrink-0" />,
	success: <IconCircleCheck className="size-4 shrink-0" />,
	warning: <IconAlertTriangle className="size-4 shrink-0" />,
	danger: <IconExclamationCircle className="size-4 shrink-0" />,
};

export interface CalloutProps {
	tone?: CalloutVariant;
	title?: ReactNode;
	icon?: ReactNode;
	action?: ReactNode;
	children?: ReactNode;
	className?: string;
}

export function Callout({ tone = 'info', title, icon, action, children, className }: CalloutProps) {
	const chip = VARIANT_CHIP[tone];
	return (
		<div
			role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
			className={cn(
				'flex flex-col gap-2.5 rounded-ui border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between',
				className,
			)}
			style={{
				background: `var(--chip-${chip}-bg)`,
				borderColor: `var(--chip-${chip}-border)`,
				color: `var(--chip-${chip}-fg)`,
			}}
		>
			<div className="flex min-w-0 items-start gap-2.5">
				<span className="mt-0.5 shrink-0" aria-hidden>
					{icon ?? VARIANT_ICON[tone]}
				</span>
				<div className="min-w-0 space-y-0.5">
					{title && <div className="font-semibold leading-snug">{title}</div>}
					{children && <div className="text-[13px] leading-relaxed opacity-95">{children}</div>}
				</div>
			</div>
			{action && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pl-3">{action}</div>}
		</div>
	);
}
