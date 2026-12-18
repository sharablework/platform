/**
 * A searchable picker (§7.6): choices, multiple choices, linked records and people. Options can come from the page
 * or from a search as the person types; "create new" adds one when the picker allows it.
 */
import { IconCheck, IconChevronDown, IconPlus, IconX } from '@tabler/icons-react';
import { Command } from 'cmdk';
import { type ReactNode, useState } from 'react';
import { cn } from '../cn.ts';
import { Chip, Spinner } from './display.tsx';
import { inputClass } from './inputs.tsx';
import { Popover, PopoverContent, PopoverTrigger } from './overlay.tsx';

export interface ComboOption {
	value: string;
	label: string;
	/** A palette name: shows the option as a coloured chip. */
	color?: string;
	icon?: ReactNode;
	description?: string;
}

interface Common {
	options: ComboOption[];
	placeholder?: string;
	/** Search outside (records): called as the person types; options are then whatever comes back. */
	onSearch?: (text: string) => void;
	loading?: boolean;
	onCreate?: (text: string) => void;
	createLabel?: (text: string) => string;
	disabled?: boolean;
	className?: string;
	id?: string;
	invalid?: boolean;
	describedBy?: string;
	/** Labels for values not in `options` (the current value of a linked record). */
	labels?: Record<string, string>;
	/** Open straight away (editing a grid cell). */
	defaultOpen?: boolean;
	onClose?: () => void;
	/** A grid cell: no border, fills the cell. */
	bare?: boolean;
	clearable?: boolean;
	emptyText?: string;
}

export function Combobox(
	props: Common &
		(
			| { multiple?: false; value: string | null; onChange: (v: string | null) => void }
			| {
					multiple: true;
					value: string[];
					onChange: (v: string[]) => void;
			  }
		),
) {
	const { options, placeholder = 'Choose…', onSearch, loading, onCreate, labels = {}, bare } = props;
	const [open, setOpenState] = useState(Boolean(props.defaultOpen));
	const [search, setSearch] = useState('');
	const setOpen = (o: boolean) => {
		setOpenState(o);
		if (!o) {
			setSearch('');
			props.onClose?.();
		}
	};
	const selected = props.multiple ? props.value : props.value ? [props.value] : [];
	const byValue = new Map(options.map((o) => [o.value, o]));
	const labelOf = (v: string) => byValue.get(v)?.label ?? labels[v] ?? v;
	const pick = (v: string) => {
		if (props.multiple) {
			props.onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
			setSearch('');
		} else {
			props.onChange(v === props.value && props.clearable !== false ? null : v);
			setOpen(false);
		}
	};
	const shown = (v: string) => {
		const o = byValue.get(v);
		return o?.color ? (
			<Chip key={v} color={o.color} dot>
				{o.label}
			</Chip>
		) : props.multiple ? (
			<Chip key={v}>{labelOf(v)}</Chip>
		) : (
			<span key={v} className="truncate">
				{labelOf(v)}
			</span>
		);
	};
	const typed = search.trim();
	const canCreate = onCreate && typed && !options.some((o) => o.label.toLowerCase() === typed.toLowerCase());
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild disabled={props.disabled}>
				<button
					type="button"
					id={props.id}
					aria-invalid={props.invalid || undefined}
					aria-describedby={props.describedBy}
					aria-haspopup="listbox"
					className={cn(
						bare
							? 'flex size-full min-h-8 items-center gap-1 px-2 text-left text-sm'
							: cn(inputClass, 'flex min-h-control items-center gap-1.5 py-1 text-left'),
						props.className,
					)}
				>
					<span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
						{selected.length ? selected.map(shown) : <span className="text-faint">{placeholder}</span>}
					</span>
					{props.clearable && selected.length > 0 && !props.disabled ? (
						// A button can't hold a button: the clear control is a span the trigger's keyboard skips.
						// biome-ignore lint/a11y/useSemanticElements: inside the trigger button
						<span
							role="button"
							tabIndex={-1}
							aria-label="Clear"
							className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg"
							onPointerDown={(e) => {
								e.preventDefault();
								e.stopPropagation();
								if (props.multiple) props.onChange([]);
								else props.onChange(null);
							}}
						>
							<IconX className="size-3.5" />
						</span>
					) : (
						<IconChevronDown className="size-4 shrink-0 text-muted" />
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent className="w-(--radix-popover-trigger-width) min-w-56 p-0" align="start">
				<Command shouldFilter={!onSearch} loop className="flex flex-col">
					<Command.Input
						autoFocus
						value={search}
						onValueChange={(v) => {
							setSearch(v);
							onSearch?.(v);
						}}
						placeholder="Search…"
						className="h-10 border-b border-line bg-transparent px-3 text-sm outline-none placeholder:text-faint"
					/>
					<Command.List className="max-h-64 overflow-y-auto p-1">
						{loading && (
							<Command.Loading>
								<div className="flex items-center gap-2 px-2 py-3 text-sm text-muted">
									<Spinner /> Searching…
								</div>
							</Command.Loading>
						)}
						{!loading && (
							<Command.Empty className="px-2 py-3 text-sm text-muted">
								{props.emptyText ?? 'Nothing found'}
							</Command.Empty>
						)}
						{options.map((o) => (
							<Command.Item
								key={o.value}
								value={`${o.label} ${o.value}`}
								onSelect={() => pick(o.value)}
								className="flex h-8 cursor-default items-center gap-2 rounded-[calc(var(--ui-radius-control)-2px)] px-2 text-sm data-[selected=true]:bg-hover"
							>
								<span className="flex size-4 items-center justify-center text-accent">
									{selected.includes(o.value) && <IconCheck className="size-4" />}
								</span>
								{o.icon}
								{o.color ? (
									<Chip color={o.color} dot>
										{o.label}
									</Chip>
								) : (
									<span className="min-w-0 flex-1 truncate">{o.label}</span>
								)}
								{o.description && <span className="ml-auto truncate text-xs text-muted">{o.description}</span>}
							</Command.Item>
						))}
						{canCreate && (
							<Command.Item
								value={`__create ${typed}`}
								onSelect={() => {
									onCreate(typed);
									setOpen(false);
								}}
								className="flex h-8 cursor-default items-center gap-2 rounded-[calc(var(--ui-radius-control)-2px)] px-2 text-sm text-accent data-[selected=true]:bg-hover"
							>
								<IconPlus className="size-4" />
								{props.createLabel?.(typed) ?? `Create “${typed}”`}
							</Command.Item>
						)}
					</Command.List>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
