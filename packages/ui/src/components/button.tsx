import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { type ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '../cn.ts';
import { Spinner } from './display.tsx';

export const buttonVariants = cva(
	'press inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium select-none transition-[background-color,color,box-shadow,scale] duration-150 disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&_svg]:shrink-0 shrink-0',
	{
		variants: {
			variant: {
				primary: 'bg-primary text-on-primary shadow-ui hover:bg-primary-hover',
				secondary: 'bg-surface text-fg border border-line shadow-ui hover:bg-hover',
				soft: 'bg-soft text-on-soft hover:brightness-95 dark:hover:brightness-110',
				ghost: 'text-fg hover:bg-hover',
				danger: 'bg-danger text-on-danger shadow-ui hover:brightness-95',
				'danger-ghost': 'text-danger-text hover:bg-danger-soft',
				link: 'text-accent underline-offset-4 hover:underline px-0 h-auto',
			},
			size: {
				sm: 'h-8 px-2.5 text-[13px]',
				md: 'h-control px-3.5 text-sm',
				lg: 'h-11 px-5 text-[15px]',
				icon: 'size-control p-0',
				'icon-sm': 'size-7 p-0',
			},
		},
		defaultVariants: { variant: 'secondary', size: 'md' },
	},
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
	/** Render the child (a link) with the button's look. */
	asChild?: boolean;
	loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
	{ className, variant, size, asChild, loading, disabled, children, type, ...props },
	ref,
) {
	const cls = cn(buttonVariants({ variant, size }), className);
	// As a link (or any child): its look only; Slot needs exactly one child.
	if (asChild)
		return (
			<Slot.Root ref={ref} className={cls} {...props}>
				{children}
			</Slot.Root>
		);
	const icon = size === 'icon' || size === 'icon-sm';
	return (
		<button
			ref={ref}
			type={type ?? 'button'}
			className={cls}
			disabled={disabled || loading}
			aria-busy={loading || undefined}
			{...props}
		>
			{loading && <Spinner className="size-4 animate-pop" />}
			{loading && icon ? <span className="sr-only">Working…</span> : children}
		</button>
	);
});
