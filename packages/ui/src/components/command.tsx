/** The command menu (§7.9.6): ⌘K searches records, pages and actions across the app. */
import { Command } from 'cmdk';
import { Dialog as D } from 'radix-ui';
import type { ReactNode } from 'react';
import { usePortalContainer } from '../root.tsx';
import { Spinner } from './display.tsx';

export interface CommandGroup {
	heading: string;
	items: { id: string; label: string; hint?: string; icon?: ReactNode; onSelect: () => void }[];
}

export function CommandMenu({
	open,
	onOpenChange,
	search,
	onSearch,
	groups,
	loading,
	placeholder = 'Search or jump to…',
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	search: string;
	onSearch: (s: string) => void;
	groups: CommandGroup[];
	loading?: boolean;
	placeholder?: string;
}) {
	const container = usePortalContainer();
	return (
		<D.Root open={open} onOpenChange={onOpenChange}>
			<D.Portal container={container}>
				<D.Overlay className="fixed inset-0 z-50 animate-fade bg-overlay backdrop-blur-[2px]" />
				<D.Content className="fixed top-[12vh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-ui border border-line bg-surface text-fg shadow-ui-lg outline-none animate-dialog">
					<D.Title className="sr-only">Search</D.Title>
					<D.Description className="sr-only">Search records, pages and actions</D.Description>
					<Command shouldFilter={false} loop>
						<div className="flex items-center gap-2 border-b border-line px-4">
							<Command.Input
								autoFocus
								value={search}
								onValueChange={onSearch}
								placeholder={placeholder}
								className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
							/>
							{loading && <Spinner className="text-muted" />}
						</div>
						<Command.List className="max-h-[50vh] overflow-y-auto p-2">
							<Command.Empty className="px-3 py-6 text-center text-sm text-muted">Nothing matches.</Command.Empty>
							{groups
								.filter((g) => g.items.length)
								.map((g) => (
									<Command.Group
										key={g.heading}
										heading={g.heading}
										className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted"
									>
										{g.items.map((i) => (
											<Command.Item
												key={i.id}
												value={i.id}
												onSelect={() => {
													onOpenChange(false);
													i.onSelect();
												}}
												className="flex h-9 animate-enter cursor-default items-center gap-2.5 rounded-control px-2 text-sm transition-colors duration-100 data-[selected=true]:bg-hover [&_svg]:size-4 [&_svg]:text-muted"
											>
												{i.icon}
												<span className="min-w-0 flex-1 truncate">{i.label}</span>
												{i.hint && <span className="truncate text-xs text-muted">{i.hint}</span>}
											</Command.Item>
										))}
									</Command.Group>
								))}
						</Command.List>
					</Command>
				</D.Content>
			</D.Portal>
		</D.Root>
	);
}
