/** Accessible collapsible sections built on Radix Accordion with Sharable theme tokens. */
import { IconChevronDown } from '@tabler/icons-react';
import { Accordion as RadixAccordion } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../cn.ts';

export const Accordion = RadixAccordion.Root;

export function AccordionItem({ className, ...props }: ComponentProps<typeof RadixAccordion.Item>) {
	return (
		<RadixAccordion.Item
			className={cn('overflow-hidden rounded-ui border border-line bg-surface shadow-ui', className)}
			{...props}
		/>
	);
}

export function AccordionTrigger({ className, children, ...props }: ComponentProps<typeof RadixAccordion.Trigger>) {
	return (
		<RadixAccordion.Header className="flex">
			<RadixAccordion.Trigger
				className={cn(
					'group flex flex-1 items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-fg transition-colors hover:bg-subtle/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
					className,
				)}
				{...props}
			>
				<span className="min-w-0 truncate">{children}</span>
				<IconChevronDown
					className="size-4 shrink-0 text-muted transition-transform duration-200 group-data-[state=open]:rotate-180"
					aria-hidden
				/>
			</RadixAccordion.Trigger>
		</RadixAccordion.Header>
	);
}

export function AccordionContent({ className, children, ...props }: ComponentProps<typeof RadixAccordion.Content>) {
	return (
		<RadixAccordion.Content
			className={cn('border-t border-line px-4 py-4 data-[state=closed]:hidden', className)}
			{...props}
		>
			{children}
		</RadixAccordion.Content>
	);
}
