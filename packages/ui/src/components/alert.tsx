/** Inline contextual banner: status notices, approval prompts, warnings and errors. */
import { IconAlertTriangle, IconCircleCheck, IconExclamationCircle, IconInfoCircle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { cn } from '../cn.ts';

export type AlertTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_CHIP: Record<AlertTone, string> = {
	neutral: 'slate',
	info: 'sky',
	success: 'green',
	warning: 'amber',
	danger: 'red',
};

const TONE_ICON: Record<AlertTone, ReactNode> = {
	neutral: <IconInfoCircle className="size-4 shrink-0" />,
	info: <IconInfoCircle className="size-4 shrink-0" />,
	success: <IconCircleCheck className="size-4 shrink-0" />,
	warning: <IconAlertTriangle className="size-4 shrink-0" />,
	danger: <IconExclamationCircle className="size-4 shrink-0" />,
};

export function Alert({
	tone = 'info',
	title,
	description,
	icon,
	actions,
	children,
	className,
}: {
	tone?: AlertTone;
	title?: ReactNode;
	description?: ReactNode;
	icon?: ReactNode;
	actions?: ReactNode;
	children?: ReactNode;
	className?: string;
}) {
	const chip = TONE_CHIP[tone];
	return (
		<div
			role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
			className={cn(
				'flex flex-col gap-2.5 rounded-ui border px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between',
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
					{icon ?? TONE_ICON[tone]}
				</span>
				<div className="min-w-0 space-y-0.5">
					{title && <div className="font-semibold leading-snug">{title}</div>}
					{description && <div className="text-[13px] opacity-90">{description}</div>}
					{children}
				</div>
			</div>
			{actions && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pl-2">{actions}</div>}
		</div>
	);
}
