/** Things that open over the page: popovers, menus, dialogs, tooltips. They portal into the app root (§7.6). */
import { IconX } from '@tabler/icons-react';
import { Dialog as D, DropdownMenu as M, Popover as P, Tabs as T, Tooltip as Tip, ToggleGroup } from 'radix-ui';
import {
	type ComponentProps,
	forwardRef,
	isValidElement,
	type ReactNode,
	type RefObject,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { cn } from '../cn.ts';
import { usePortalContainer } from '../root.tsx';

const panel = 'z-50 rounded-ui border border-line bg-surface text-fg shadow-ui-lg outline-none';

/* `pop` (§7.9.3): menus and popovers grow out of the control that opened them. */
const enter = 'origin-(--radix-popper-transform-origin) data-[state=open]:animate-pop';

/**
 * The indicator under the chosen tab or behind the chosen segment glides to a new choice (§7.9.3). It follows the
 * item marked by `active`, watching for changes to which one it is and to sizes.
 */
function useIndicator(root: RefObject<HTMLElement | null>, active: string) {
	const [at, setAt] = useState<{ x: number; w: number; moved: boolean } | null>(null);
	useLayoutEffect(() => {
		const el = root.current;
		if (!el) return;
		const measure = () => {
			const item = el.querySelector<HTMLElement>(active);
			if (!item) return setAt(null);
			const x = item.offsetLeft;
			const w = item.offsetWidth;
			setAt((prev) => (prev && prev.x === x && prev.w === w ? prev : { x, w, moved: prev !== null }));
		};
		measure();
		const mo = new MutationObserver(measure);
		mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => {
			mo.disconnect();
			ro.disconnect();
		};
	}, [root, active]);
	return at;
}

function Indicator({ at, className }: { at: { x: number; w: number; moved: boolean } | null; className: string }) {
	if (!at) return null;
	return (
		<span
			aria-hidden
			className={cn(
				'pointer-events-none absolute left-0',
				at.moved && 'transition-[translate,width] duration-300 ease-(--ui-spring) motion-reduce:transition-none',
				className,
			)}
			style={{ translate: `${at.x}px 0`, width: at.w }}
		/>
	);
}

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export const PopoverClose = P.Close;

export const PopoverContent = forwardRef<HTMLDivElement, ComponentProps<typeof P.Content>>(function PopoverContent(
	{ className, align = 'start', sideOffset = 6, ...props },
	ref,
) {
	const container = usePortalContainer();
	return (
		<P.Portal container={container}>
			<P.Content
				ref={ref}
				align={align}
				sideOffset={sideOffset}
				collisionPadding={8}
				className={cn(panel, enter, 'p-3', className)}
				{...props}
			/>
		</P.Portal>
	);
});

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;
export const MenuGroup = M.Group;

export function MenuContent({ className, align = 'end', ...props }: ComponentProps<typeof M.Content>) {
	const container = usePortalContainer();
	return (
		<M.Portal container={container}>
			<M.Content
				align={align}
				sideOffset={6}
				collisionPadding={8}
				className={cn(panel, enter, 'min-w-44 p-1', className)}
				{...props}
			/>
		</M.Portal>
	);
}

export function MenuItem({
	className,
	icon,
	tone,
	children,
	shortcut,
	...props
}: ComponentProps<typeof M.Item> & { icon?: ReactNode; tone?: 'danger'; shortcut?: string }) {
	return (
		<M.Item
			className={cn(
				'flex h-8 cursor-default select-none items-center gap-2 rounded-[calc(var(--ui-radius-control)-2px)] px-2 text-sm outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover [&_svg]:size-4 [&_svg]:text-muted',
				tone === 'danger' && 'text-danger-text [&_svg]:text-danger-text data-[highlighted]:bg-danger-soft',
				className,
			)}
			{...props}
		>
			{icon}
			<span className="flex-1">{children}</span>
			{shortcut && <span className="text-xs text-muted">{shortcut}</span>}
		</M.Item>
	);
}

export function MenuLabel({ children }: { children: ReactNode }) {
	return <M.Label className="px-2 pt-2 pb-1 text-xs font-medium text-muted">{children}</M.Label>;
}

export function MenuSeparator() {
	return <M.Separator className="my-1 h-px bg-line" />;
}

export const MenuCheckboxItem = function MenuCheckboxItem({
	children,
	className,
	...props
}: ComponentProps<typeof M.CheckboxItem>) {
	return (
		<M.CheckboxItem
			className={cn(
				'flex h-8 cursor-default select-none items-center gap-2 rounded-[calc(var(--ui-radius-control)-2px)] px-2 text-sm outline-none data-[highlighted]:bg-hover',
				className,
			)}
			{...props}
		>
			<span className="flex size-4 items-center justify-center rounded border border-input data-[state=checked]:bg-primary">
				<M.ItemIndicator className="size-2 rounded-sm bg-primary" />
			</span>
			{children}
		</M.CheckboxItem>
	);
};

export function Tooltip({
	label,
	children,
	side = 'top',
}: {
	label: ReactNode;
	children: ReactNode;
	side?: 'top' | 'bottom' | 'left' | 'right';
}) {
	const container = usePortalContainer();
	if (!label) return <>{children}</>;
	// Disabled native controls swallow pointer events (`disabled:pointer-events-none`), so wrap them in a span
	// so hover tooltips still explain why an action is unavailable.
	const isDisabled = isValidElement<{ disabled?: boolean }>(children) && Boolean(children.props.disabled);
	const trigger = isDisabled ? <span className="inline-flex cursor-not-allowed">{children}</span> : children;
	return (
		<Tip.Root>
			<Tip.Trigger asChild>{trigger}</Tip.Trigger>
			<Tip.Portal container={container}>
				<Tip.Content
					side={side}
					sideOffset={6}
					collisionPadding={8}
					className="z-50 max-w-xs origin-(--radix-tooltip-content-transform-origin) animate-pop rounded-md bg-fg px-2 py-1 text-xs text-bg shadow-ui-lg"
				>
					{label}
				</Tip.Content>
			</Tip.Portal>
		</Tip.Root>
	);
}

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/** A centred dialog. Kept for what can't be undone and for asking for inputs (§7.9.2). */
export function DialogContent({
	title,
	description,
	children,
	className,
	size = 'md',
}: {
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
	className?: string;
	size?: 'sm' | 'md' | 'lg';
}) {
	const container = usePortalContainer();
	const width = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl' }[size];
	return (
		<D.Portal container={container}>
			<D.Overlay className="fixed inset-0 z-50 animate-fade bg-overlay backdrop-blur-[2px]" />
			<D.Content
				className={cn(
					'fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-ui border border-line bg-surface p-5 text-fg shadow-ui-lg outline-none animate-dialog',
					width,
					className,
				)}
			>
				<div className="mb-4 flex items-start justify-between gap-4">
					<div className="space-y-1">
						<D.Title className="text-base font-semibold">{title}</D.Title>
						{description ? (
							<D.Description className="text-sm text-muted">{description}</D.Description>
						) : (
							<D.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</D.Description>
						)}
					</div>
					<D.Close className="-m-1 rounded-control p-1 text-muted hover:bg-hover hover:text-fg" aria-label="Close">
						<IconX className="size-4" />
					</D.Close>
				</div>
				{children}
			</D.Content>
		</D.Portal>
	);
}

export function DialogFooter({ children }: { children: ReactNode }) {
	return <div className="mt-5 flex flex-wrap justify-end gap-2">{children}</div>;
}

export const Tabs = T.Root;
export const TabsContent = T.Content;

export function TabsList({ className, children, ...props }: ComponentProps<typeof T.List>) {
	const ref = useRef<HTMLDivElement>(null);
	const at = useIndicator(ref, '[data-state="active"]');
	return (
		<T.List ref={ref} className={cn('relative flex items-center gap-1 border-b border-line', className)} {...props}>
			{children}
			<Indicator at={at} className="-bottom-px h-0.5 rounded-full bg-primary" />
		</T.List>
	);
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof T.Trigger>) {
	return (
		<T.Trigger
			className={cn(
				'press relative -mb-px h-9 px-3 text-sm font-medium text-muted transition-colors hover:text-fg data-[state=active]:text-fg',
				className,
			)}
			{...props}
		/>
	);
}

/** Tabs that narrow what one view shows (a list's ready-made views): one choice picked, no separate panels. */
export function TabBar<V extends string>({
	value,
	onChange,
	options,
	label,
	className,
}: {
	value: V;
	onChange: (v: V) => void;
	options: { value: V; label: string }[];
	label: string;
	className?: string;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const at = useIndicator(ref, '[data-state="on"]');
	return (
		<ToggleGroup.Root
			ref={ref}
			type="single"
			value={value}
			aria-label={label}
			onValueChange={(v) => v && onChange(v as V)}
			className={cn('relative flex items-center gap-1 border-b border-line', className)}
		>
			<Indicator at={at} className="-bottom-px h-0.5 rounded-full bg-primary" />
			{options.map((o) => (
				<ToggleGroup.Item
					key={o.value}
					value={o.value}
					className="press relative -mb-px h-9 px-3 text-sm font-medium text-muted transition-colors hover:text-fg data-[state=on]:text-fg"
				>
					{o.label}
				</ToggleGroup.Item>
			))}
		</ToggleGroup.Root>
	);
}

/** A few choices side by side, one picked (list modes, periods). */
export function SegmentedControl<V extends string>({
	value,
	onChange,
	options,
	label,
	className,
}: {
	value: V;
	onChange: (v: V) => void;
	options: { value: V; label: ReactNode; icon?: ReactNode }[];
	label: string;
	className?: string;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const at = useIndicator(ref, '[data-state="on"]');
	return (
		<ToggleGroup.Root
			ref={ref}
			type="single"
			value={value}
			aria-label={label}
			onValueChange={(v) => v && onChange(v as V)}
			className={cn(
				'relative inline-flex h-8 items-center gap-0.5 rounded-control bg-subtle p-0.5 border border-line',
				className,
			)}
		>
			<Indicator at={at} className="inset-y-0.5 rounded-[calc(var(--ui-radius-control)-2px)] bg-surface shadow-ui" />
			{options.map((o) => (
				<ToggleGroup.Item
					key={o.value}
					value={o.value}
					aria-label={typeof o.label === 'string' ? o.label : o.value}
					className="press relative z-10 inline-flex h-full items-center gap-1.5 rounded-[calc(var(--ui-radius-control)-2px)] px-2.5 text-[13px] font-medium text-muted transition-colors hover:text-fg data-[state=on]:text-fg [&_svg]:size-3.5 [&_svg]:shrink-0"
				>
					{o.icon}
					<span className="max-sm:sr-only">{o.label}</span>
				</ToggleGroup.Item>
			))}
		</ToggleGroup.Root>
	);
}
