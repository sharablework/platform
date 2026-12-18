/** Form controls: a field's label, help and error around one input, and the inputs themselves. */
import { IconSearch } from '@tabler/icons-react';
import { Checkbox as RadixCheckbox, Switch as RadixSwitch } from 'radix-ui';
import {
	type ComponentProps,
	forwardRef,
	type InputHTMLAttributes,
	type ReactNode,
	type TextareaHTMLAttributes,
	useEffect,
	useId,
	useState,
} from 'react';
import { cn } from '../cn.ts';

/** The look every text-like input shares. */
export const inputClass =
	'w-full min-w-0 rounded-control border border-input bg-surface px-3 text-sm text-fg shadow-[inset_0_1px_0_rgb(0_0_0/0.02)] transition-[border-color,box-shadow] placeholder:text-faint hover:border-line-strong focus:border-ring focus:outline-none focus:ring-3 focus:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger aria-invalid:focus:ring-danger/20';

export function Field({
	label,
	description,
	error,
	required,
	children,
	className,
	id,
}: {
	label?: ReactNode;
	description?: ReactNode;
	error?: ReactNode;
	required?: boolean;
	children: (ids: { id: string; describedBy?: string; invalid: boolean }) => ReactNode;
	className?: string;
	id?: string;
}) {
	const auto = useId();
	const inputId = id ?? auto;
	const describedBy = [description ? `${inputId}-d` : '', error ? `${inputId}-e` : ''].filter(Boolean).join(' ');
	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			{label && (
				<label htmlFor={inputId} className="text-[13px] font-medium text-fg">
					{label}
					{required && (
						<span className="ml-0.5 text-danger-text" aria-hidden>
							*
						</span>
					)}
				</label>
			)}
			{children({ id: inputId, describedBy: describedBy || undefined, invalid: Boolean(error) })}
			{description && !error && (
				<p id={`${inputId}-d`} className="text-xs text-muted">
					{description}
				</p>
			)}
			{error && (
				<p id={`${inputId}-e`} className="animate-enter text-xs font-medium text-danger-text">
					{error}
				</p>
			)}
		</div>
	);
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }>(
	function Input({ className, icon, ...props }, ref) {
		if (!icon) return <input ref={ref} className={cn(inputClass, 'h-control', className)} {...props} />;
		return (
			<div className={cn('relative', className)}>
				<span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted [&_svg]:size-4">
					{icon}
				</span>
				<input ref={ref} className={cn(inputClass, 'h-control pl-8')} {...props} />
			</div>
		);
	},
);

export const SearchInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
	function SearchInput(props, ref) {
		return <Input ref={ref} type="search" icon={<IconSearch />} {...props} />;
	},
);

/** Grows with its text. */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
	{ className, rows = 3, ...props },
	ref,
) {
	return (
		<textarea
			ref={ref}
			rows={rows}
			className={cn(inputClass, 'min-h-control py-2 leading-relaxed [field-sizing:content] max-h-80', className)}
			{...props}
		/>
	);
});

/**
 * A number, shown with separators, currency or percent while not being typed in. Typing shows the plain number.
 */
export const NumberInput = forwardRef<
	HTMLInputElement,
	Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'prefix'> & {
		value: number | null;
		onValueChange: (v: number | null) => void;
		prefix?: string;
		suffix?: string;
		scale?: number;
		/** What was typed to start editing (a grid cell): the input starts with it. */
		defaultText?: string;
	}
>(function NumberInput(
	{ value, onValueChange, prefix, suffix, scale, className, onBlur, onFocus, defaultText, ...props },
	ref,
) {
	const [focused, setFocused] = useState(defaultText !== undefined);
	const [text, setText] = useState(defaultText ?? (value === null ? '' : String(value)));
	useEffect(() => {
		if (!focused) setText(value === null ? '' : String(value));
	}, [value, focused]);
	const shown =
		focused || value === null
			? text
			: `${prefix ?? ''}${value.toLocaleString(undefined, scale !== undefined ? { minimumFractionDigits: scale, maximumFractionDigits: scale } : { maximumFractionDigits: 10 })}${suffix ?? ''}`;
	return (
		<input
			ref={ref}
			inputMode="decimal"
			className={cn(inputClass, 'h-control text-right tabular', className)}
			value={shown}
			onFocus={(e) => {
				setFocused(true);
				onFocus?.(e);
				if (defaultText === undefined) requestAnimationFrame(() => e.target.select());
			}}
			onBlur={(e) => {
				setFocused(false);
				onBlur?.(e);
			}}
			onChange={(e) => {
				const raw = e.target.value;
				setText(raw);
				const clean = raw.replace(/[^\d.-]/g, '');
				if (clean === '' || clean === '-') return onValueChange(null);
				const n = Number(clean);
				if (Number.isFinite(n)) onValueChange(n);
			}}
			{...props}
		/>
	);
});

export function Checkbox({
	className,
	checked,
	onCheckedChange,
	...props
}: Omit<ComponentProps<typeof RadixCheckbox.Root>, 'checked' | 'onCheckedChange'> & {
	checked: boolean | 'indeterminate';
	onCheckedChange: (v: boolean) => void;
}) {
	return (
		<RadixCheckbox.Root
			checked={checked}
			onCheckedChange={(v) => onCheckedChange(v === true)}
			className={cn(
				'peer flex size-4 shrink-0 items-center justify-center rounded-[5px] border border-input bg-surface transition-colors hover:border-line-strong data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary text-on-primary disabled:opacity-50',
				className,
			)}
			{...props}
		>
			<RadixCheckbox.Indicator className="animate-pop">
				{checked === 'indeterminate' ? (
					<svg viewBox="0 0 12 12" className="size-3" aria-hidden>
						<path d="M3 6h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
					</svg>
				) : (
					<svg viewBox="0 0 12 12" className="size-3" aria-hidden>
						<path
							className="animate-draw"
							d="M2.5 6.5 5 9l4.5-6"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</svg>
				)}
			</RadixCheckbox.Indicator>
		</RadixCheckbox.Root>
	);
}

export function Switch({ className, ...props }: ComponentProps<typeof RadixSwitch.Root>) {
	return (
		<RadixSwitch.Root
			className={cn(
				'press inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent bg-line-strong transition-colors duration-200 data-[state=checked]:bg-primary disabled:opacity-50',
				className,
			)}
			{...props}
		>
			<RadixSwitch.Thumb className="block size-4 rounded-full bg-white shadow-ui transition-transform duration-300 ease-(--ui-spring) data-[state=checked]:translate-x-4 motion-reduce:transition-none" />
		</RadixSwitch.Root>
	);
}
