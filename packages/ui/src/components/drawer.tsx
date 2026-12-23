/** General-purpose slide-over Drawer / Sheet (right, left, or bottom) backed by Radix Dialog. */
import { IconX } from '@tabler/icons-react';
import { Dialog as D } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../cn.ts';
import { usePortalContainer } from '../root.tsx';

export const Drawer = D.Root;
export const DrawerTrigger = D.Trigger;
export const DrawerClose = D.Close;

const WIDTH = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl' } as const;

export function DrawerContent({
	title,
	description,
	side = 'right',
	size = 'md',
	children,
	className,
}: {
	title: ReactNode;
	description?: ReactNode;
	side?: 'right' | 'left' | 'bottom';
	size?: 'sm' | 'md' | 'lg';
	children: ReactNode;
	className?: string;
}) {
	const container = usePortalContainer();
	return (
		<D.Portal container={container}>
			<D.Overlay className="fixed inset-0 z-50 animate-fade bg-overlay backdrop-blur-[2px]" />
			<D.Content
				className={cn(
					'fixed z-50 flex flex-col border-line bg-surface text-fg shadow-ui-lg outline-none',
					side === 'right' && cn('inset-y-0 right-0 w-full border-l animate-panel', WIDTH[size]),
					side === 'left' && cn('inset-y-0 left-0 w-full border-r animate-from-left', WIDTH[size]),
					side === 'bottom' && 'inset-x-0 bottom-0 max-h-[85vh] rounded-t-ui border-t animate-from-below',
					className,
				)}
			>
				<div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-5 py-4">
					<div className="space-y-0.5">
						<D.Title className="text-base font-semibold">{title}</D.Title>
						{description ? (
							<D.Description className="text-sm text-muted">{description}</D.Description>
						) : (
							<D.Description className="sr-only">{typeof title === 'string' ? title : 'Drawer'}</D.Description>
						)}
					</div>
					<D.Close className="-m-1 rounded-control p-1 text-muted hover:bg-hover hover:text-fg" aria-label="Close">
						<IconX className="size-4" />
					</D.Close>
				</div>
				<div className="flex-1 overflow-y-auto p-5">{children}</div>
			</D.Content>
		</D.Portal>
	);
}

export function DrawerFooter({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<div className={cn('mt-4 flex flex-wrap justify-end gap-2 border-t border-line pt-4', className)}>{children}</div>
	);
}
