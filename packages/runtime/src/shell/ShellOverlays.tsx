/**
 * On-demand shell overlays (§7.9.6): ⌘K command search and `?` keyboard shortcuts dialog.
 * Lazy-loaded from `AppRuntimeView` (and prefetched on idle) so the first-view bundle stays under 250 KB.
 */
import type { NavItem } from '@sharablework/metadata';
import { api, type ListPage } from '@sharablework/renderer';
import { type CommandGroup, CommandMenu, Dialog, DialogContent, Kbd } from '@sharablework/ui';
import { IconPlus } from '@tabler/icons-react';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { usePeek } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import { NavIcon } from './icons.tsx';

/** ⌘K: pages and lists, "new" actions, and records across the app's data types (§7.9.6). */
export function Search({
	open,
	onOpenChange,
	root,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	root: string;
}) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const peek = usePeek();
	const [text, setText] = useState('');
	const [debounced, setDebounced] = useState('');
	useEffect(() => {
		const t = setTimeout(() => setDebounced(text.trim()), 200);
		return () => clearTimeout(t);
	}, [text]);
	useEffect(() => {
		if (!open) setText('');
	}, [open]);
	const types = Object.values(env.runtime.recordTypes)
		.filter((rt) => rt.fields.some((f) => f.capabilities.search))
		.slice(0, 6);
	const results = useQueries({
		queries: types.map((rt) => ({
			queryKey: [env.source.key, rt.name, 'search', debounced, env.source.as ?? null],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				api.get<ListPage>(`${env.source.base}/${rt.name}?q=${encodeURIComponent(debounced)}&limit=5`, {
					signal,
					headers: env.source.as ? { 'sharable-preview-as': env.source.as } : {},
				}),
			enabled: open && debounced.length > 1,
		})),
	});
	const lower = text.toLowerCase();
	const places: CommandGroup['items'] = [];
	const walk = (items: NavItem[]) => {
		for (const i of items) {
			if (i.kind === 'group') walk(i.items);
			else if (i.kind === 'view') {
				const label = i.label ?? env.runtime.views[i.view]?.view.label ?? i.view;
				places.push({
					id: `v:${i.view}`,
					label,
					icon: <NavIcon name={i.icon} kind="view" />,
					onSelect: () => navigate(`${root}/v/${i.view}`),
				});
			} else if (i.kind === 'page') {
				const label = i.label ?? env.runtime.pages[i.page]?.label ?? i.page;
				places.push({
					id: `p:${i.page}`,
					label,
					icon: <NavIcon name={i.icon} kind={env.runtime.pages[i.page]?.kind === 'dashboard' ? 'dashboard' : 'page'} />,
					onSelect: () => navigate(`${root}/pg/${i.page}`),
				});
			}
		}
	};
	walk(env.runtime.app.navigation);
	const actions: CommandGroup['items'] = Object.values(env.runtime.recordTypes)
		.filter((rt) => rt.operations.create)
		.map((rt) => ({
			id: `new:${rt.name}`,
			label: `New ${rt.label.toLowerCase()}`,
			icon: <IconPlus />,
			onSelect: () => navigate(env.newPath(rt.name)),
		}));
	const records: CommandGroup['items'] = results.flatMap((r, i) =>
		(r.data?.items ?? []).map((row) => ({
			id: `r:${types[i].name}:${row.id}`,
			label: recordTitle(types[i], row),
			hint: types[i].label,
			icon: <NavIcon kind="view" />,
			onSelect: () => peek.open(types[i].name, row.id),
		})),
	);
	const match = (items: CommandGroup['items']) => items.filter((x) => !lower || x.label.toLowerCase().includes(lower));
	return (
		<CommandMenu
			open={open}
			onOpenChange={onOpenChange}
			search={text}
			onSearch={setText}
			loading={results.some((r) => r.isFetching)}
			groups={[
				{ heading: 'Records', items: records },
				{ heading: 'Go to', items: match(places) },
				{ heading: 'Create', items: match(actions) },
			]}
		/>
	);
}

const SHORTCUTS: [string, string[]][] = [
	['Search records, pages and actions', ['⌘', 'K']],
	['Undo the last change', ['⌘', 'Z']],
	['Move between cells', ['←', '↑', '→', '↓']],
	['Change the selected cell', ['Enter']],
	['Open the selected record', ['Space']],
	['Next or previous record', ['J', 'K']],
	['Close the record', ['Esc']],
	['Show these shortcuts', ['?']],
];

export function Shortcuts({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent title="Keyboard shortcuts" size="sm">
				<ul className="flex flex-col divide-y divide-line">
					{SHORTCUTS.map(([what, keys]) => (
						<li key={what} className="flex items-center justify-between gap-4 py-2 text-sm">
							<span>{what}</span>
							<span className="flex gap-1">
								{keys.map((k) => (
									<Kbd key={k}>{k}</Kbd>
								))}
							</span>
						</li>
					))}
				</ul>
			</DialogContent>
		</Dialog>
	);
}
