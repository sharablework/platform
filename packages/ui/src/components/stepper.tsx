/**
 * Horizontal stage progression bar (lifecycles, pipelines, approval gates): shows each stage, highlights the current
 * state, and lets people click any permitted next transition directly.
 */
import { IconCheck, IconLock, IconShieldCheck } from '@tabler/icons-react';
import { cn } from '../cn.ts';
import { Tooltip } from './overlay.tsx';

export type StageStatus = 'completed' | 'current' | 'available' | 'pending' | 'locked';

export interface StageStep {
	id: string;
	label: string;
	color?: string;
	status: StageStatus;
	/** When set, clicking this stage triggers the transition (or approval request). */
	onSelect?: () => void;
	/** Marks a transition that routes through an approval gate. */
	requiresApproval?: boolean;
	/** Hover explanation (why it's locked, missing required fields, or transition label). */
	hint?: string;
	disabled?: boolean;
}

export function StagePath({
	steps,
	label = 'Stages',
	className,
}: {
	steps: StageStep[];
	label?: string;
	className?: string;
}) {
	if (!steps.length) return null;
	return (
		<nav aria-label={label} className={cn('overflow-x-auto pb-0.5', className)}>
			<ol className="flex min-w-max items-center gap-1.5">
				{steps.map((step, i) => {
					const chip = step.color && /^[a-z]+$/.test(step.color) ? step.color : 'slate';
					const clickable = Boolean(step.onSelect && !step.disabled);
					const isCurrent = step.status === 'current';
					const isCompleted = step.status === 'completed';
					const isPending = step.status === 'pending';
					const isAvailable = step.status === 'available';

					const pill = (
						<button
							type="button"
							disabled={!clickable}
							aria-current={isCurrent ? 'step' : undefined}
							onClick={clickable ? step.onSelect : undefined}
							className={cn(
								'inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-xs font-medium whitespace-nowrap transition-[background-color,border-color,box-shadow,transform] duration-150',
								clickable && 'press cursor-pointer hover:brightness-95 dark:hover:brightness-110',
								!clickable && 'cursor-default',
								isCurrent && 'font-semibold shadow-ui ring-2 ring-ring/25',
								isAvailable && 'border-dashed hover:border-solid',
								step.status === 'locked' && 'border-line bg-subtle/60 text-muted opacity-70',
							)}
							style={
								isCurrent
									? {
											background: `var(--chip-${chip}-bg)`,
											borderColor: `var(--chip-${chip}-dot)`,
											color: `var(--chip-${chip}-fg)`,
										}
									: isCompleted || isPending || isAvailable
										? {
												background: `var(--chip-${chip}-bg)`,
												borderColor: `var(--chip-${chip}-border)`,
												color: `var(--chip-${chip}-fg)`,
											}
										: undefined
							}
						>
							{isCurrent && (
								<span
									className="size-2 shrink-0 rounded-full"
									style={{ background: `var(--chip-${chip}-dot)` }}
									aria-hidden
								/>
							)}
							{isCompleted && <IconCheck className="size-3.5 shrink-0" aria-hidden />}
							{step.requiresApproval && !isCurrent && !isCompleted && (
								<IconShieldCheck className="size-3.5 shrink-0" aria-hidden />
							)}
							{step.status === 'locked' && <IconLock className="size-3 shrink-0 opacity-70" aria-hidden />}
							<span>{step.label}</span>
							{isPending && (
								<span className="ml-0.5 rounded bg-surface/80 px-1 py-px text-[10px] font-semibold text-fg">
									Pending
								</span>
							)}
						</button>
					);

					return (
						<li key={step.id} className="flex items-center gap-1.5">
							{i > 0 && <span aria-hidden className="h-px w-3 shrink-0 bg-line" />}
							{step.hint ? <Tooltip label={step.hint}>{pill}</Tooltip> : pill}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}
