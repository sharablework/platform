/** Accessible numeric Slider and dual-thumb RangeSlider built on Radix Slider. */
import { Slider as RadixSlider } from 'radix-ui';
import { cn } from '../cn.ts';

export function Slider({
	value,
	onChange,
	min = 0,
	max = 100,
	step = 1,
	disabled,
	label,
	showValue,
	formatValue,
	className,
}: {
	value: number;
	onChange: (value: number) => void;
	min?: number;
	max?: number;
	step?: number;
	disabled?: boolean;
	label?: string;
	showValue?: boolean;
	formatValue?: (v: number) => string;
	className?: string;
}) {
	const fmt = formatValue ?? String;
	return (
		<div className={cn('flex items-center gap-3', className)}>
			<RadixSlider.Root
				value={[value]}
				min={min}
				max={max}
				step={step}
				disabled={disabled}
				aria-label={label}
				onValueChange={(vals) => vals[0] !== undefined && onChange(vals[0])}
				className="relative flex h-5 flex-1 touch-none select-none items-center disabled:opacity-50"
			>
				<RadixSlider.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-hover">
					<RadixSlider.Range className="absolute h-full rounded-full bg-primary" />
				</RadixSlider.Track>
				<RadixSlider.Thumb className="block size-4 rounded-full border-2 border-primary bg-surface shadow-ui transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
			</RadixSlider.Root>
			{showValue && <span className="min-w-10 text-right text-xs font-medium tabular text-muted">{fmt(value)}</span>}
		</div>
	);
}

export function RangeSlider({
	value,
	onChange,
	min = 0,
	max = 100,
	step = 1,
	disabled,
	label,
	showValue,
	formatValue,
	className,
}: {
	value: [number, number];
	onChange: (value: [number, number]) => void;
	min?: number;
	max?: number;
	step?: number;
	disabled?: boolean;
	label?: string;
	showValue?: boolean;
	formatValue?: (v: number) => string;
	className?: string;
}) {
	const fmt = formatValue ?? String;
	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			<RadixSlider.Root
				value={value}
				min={min}
				max={max}
				step={step}
				disabled={disabled}
				aria-label={label}
				onValueChange={(vals) => {
					if (vals[0] !== undefined && vals[1] !== undefined) onChange([vals[0], vals[1]]);
				}}
				className="relative flex h-5 w-full touch-none select-none items-center disabled:opacity-50"
			>
				<RadixSlider.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-hover">
					<RadixSlider.Range className="absolute h-full rounded-full bg-primary" />
				</RadixSlider.Track>
				<RadixSlider.Thumb
					aria-label={label ? `${label} minimum` : 'Minimum'}
					className="block size-4 rounded-full border-2 border-primary bg-surface shadow-ui transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
				/>
				<RadixSlider.Thumb
					aria-label={label ? `${label} maximum` : 'Maximum'}
					className="block size-4 rounded-full border-2 border-primary bg-surface shadow-ui transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
				/>
			</RadixSlider.Root>
			{showValue && (
				<div className="flex justify-between text-xs tabular text-muted">
					<span>{fmt(value[0])}</span>
					<span>{fmt(value[1])}</span>
				</div>
			)}
		</div>
	);
}
