/** Radio group: single-choice list or rich visual card-radio selector (forms, Screen Flows, custom blocks). */
import { RadioGroup as RadixRadio } from 'radix-ui';
import { type ReactNode, useId } from 'react';
import { cn } from '../cn.ts';

export interface RadioOption<V extends string = string> {
	value: V;
	label: ReactNode;
	description?: ReactNode;
	icon?: ReactNode;
	disabled?: boolean;
}

export function RadioGroup<V extends string = string>({
	value,
	onChange,
	options,
	variant = 'list',
	orientation = 'vertical',
	disabled,
	label,
	className,
}: {
	value: V | null;
	onChange: (value: V) => void;
	options: RadioOption<V>[];
	/** `list` for classic radios; `cards` for visual selectable cards with descriptions/icons. */
	variant?: 'list' | 'cards';
	orientation?: 'vertical' | 'horizontal';
	disabled?: boolean;
	label?: string;
	className?: string;
}) {
	const groupId = useId();
	return (
		<RadixRadio.Root
			value={value ?? ''}
			onValueChange={(v) => onChange(v as V)}
			disabled={disabled}
			aria-label={label}
			orientation={orientation}
			className={cn(
				variant === 'cards'
					? 'grid grid-cols-1 gap-2 sm:grid-cols-2'
					: orientation === 'horizontal'
						? 'flex flex-wrap items-center gap-4'
						: 'flex flex-col gap-2',
				className,
			)}
		>
			{options.map((opt) => {
				const selected = opt.value === value;
				if (variant === 'cards') {
					return (
						<RadixRadio.Item
							key={opt.value}
							value={opt.value}
							disabled={disabled || opt.disabled}
							className={cn(
								'press flex cursor-pointer items-start gap-3 rounded-ui border bg-surface p-3 text-left transition-[border-color,background-color,box-shadow] focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
								selected
									? 'border-primary bg-soft/40 shadow-ui ring-2 ring-ring/20'
									: 'border-line hover:border-line-strong hover:bg-subtle/50',
							)}
						>
							<span
								className={cn(
									'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
									selected ? 'border-primary bg-primary' : 'border-input bg-surface',
								)}
							>
								<RadixRadio.Indicator className="size-1.5 rounded-full bg-on-primary" />
							</span>
							<span className="min-w-0 flex-1">
								<span className="flex items-center gap-1.5 text-sm font-medium text-fg">
									{opt.icon && <span className="shrink-0 text-muted [&_svg]:size-4">{opt.icon}</span>}
									<span className="truncate">{opt.label}</span>
								</span>
								{opt.description && <span className="mt-0.5 block text-xs text-muted">{opt.description}</span>}
							</span>
						</RadixRadio.Item>
					);
				}
				const itemId = `${groupId}-${opt.value}`;
				return (
					<div
						key={opt.value}
						className={cn(
							'inline-flex items-start gap-2.5 text-sm',
							(disabled || opt.disabled) && 'cursor-not-allowed opacity-50',
						)}
					>
						<RadixRadio.Item
							id={itemId}
							value={opt.value}
							disabled={disabled || opt.disabled}
							className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-surface transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-ring data-[state=checked]:border-primary data-[state=checked]:bg-primary"
						>
							<RadixRadio.Indicator className="size-1.5 rounded-full bg-on-primary" />
						</RadixRadio.Item>
						<label htmlFor={itemId} className="flex cursor-pointer flex-col">
							<span className="font-medium text-fg">{opt.label}</span>
							{opt.description && <span className="text-xs text-muted">{opt.description}</span>}
						</label>
					</div>
				);
			})}
		</RadixRadio.Root>
	);
}
