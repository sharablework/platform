/**
 * The bell (§11.6.7): what happened that this person should see, newest first: requests to open an app they build,
 * what was shared with them, invitations used, requests answered. Opening one marks it read and goes there.
 */

import { Button, cn, Popover, PopoverContent, PopoverTrigger, Tooltip } from '@sharablework/ui';
import { IconBell } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { relativeTime } from '../util.ts';

export interface NotificationItem {
	id: string;
	kind: 'access-request' | 'shared' | 'invite-accepted' | 'request-approved';
	title: string;
	body?: string;
	link: string;
	read: boolean;
	createdAt: string;
}

/** What the host does for the bell: the signed-in person's notifications in this workspace. */
export interface NotificationsAdapter {
	/** A stable key for caching, e.g. the workspace. */
	key: string;
	list(): Promise<{ items: NotificationItem[]; unread: number }>;
	markRead(ids: string[] | 'all'): Promise<void>;
}

/** Checked once a minute while the app is open, and when the person comes back to it. */
const EVERY = 60_000;

export function NotificationsButton({ size = 'icon' }: { size?: 'icon' | 'icon-sm' }) {
	const env = useRuntimeEnv();
	const adapter = env.notifications;
	const navigate = useNavigate();
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const q = useQuery({
		queryKey: ['notifications', adapter?.key],
		queryFn: () => (adapter as NotificationsAdapter).list(),
		enabled: Boolean(adapter),
		refetchInterval: EVERY,
		refetchOnWindowFocus: true,
	});
	if (!adapter) return null;
	const unread = q.data?.unread ?? 0;
	const items = q.data?.items ?? [];
	const mark = async (ids: string[] | 'all') => {
		await adapter.markRead(ids).catch(() => undefined);
		await qc.invalidateQueries({ queryKey: ['notifications', adapter.key] });
	};
	const go = (n: NotificationItem) => {
		setOpen(false);
		if (!n.read) void mark([n.id]);
		// Inside this app: move within it; anywhere else (a request page, the Studio): a full page.
		const root = env.root ?? '';
		if (!n.link.startsWith('/') || n.link.startsWith('//')) return;
		if (root && (n.link === root || n.link.startsWith(`${root}/`) || n.link.startsWith(`${root}?`))) navigate(n.link);
		else window.location.assign(n.link);
	};
	const label = unread ? `Notifications, ${unread} new` : 'Notifications';
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip label="Notifications">
				<PopoverTrigger asChild>
					<Button variant="ghost" size={size} aria-label={label} className="relative">
						<IconBell className="size-4" />
						{unread > 0 && (
							<span
								aria-hidden
								className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-on-primary"
							>
								{unread > 9 ? '9+' : unread}
							</span>
						)}
					</Button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent align="end" className="w-80 p-0" aria-label="Notifications">
				<div className="flex items-center justify-between border-b border-line px-3 py-2">
					<span className="text-sm font-semibold">Notifications</span>
					{unread > 0 && (
						<Button variant="ghost" size="sm" onClick={() => void mark('all')}>
							Mark all read
						</Button>
					)}
				</div>
				{items.length === 0 ? (
					<p className="px-3 py-6 text-center text-sm text-muted">Nothing new. Shares and requests show up here.</p>
				) : (
					<ul className="max-h-96 overflow-y-auto py-1">
						{items.map((n) => (
							<li key={n.id}>
								<button
									type="button"
									onClick={() => go(n)}
									className="flex w-full gap-2 px-3 py-2 text-left transition-colors hover:bg-hover"
								>
									<span
										aria-hidden
										className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.read ? 'bg-transparent' : 'bg-primary')}
									/>
									<span className="min-w-0 flex-1">
										<span className={cn('block text-sm', !n.read && 'font-medium')}>{n.title}</span>
										{n.body && <span className="block truncate text-xs text-muted">“{n.body}”</span>}
										<span className="block text-xs text-muted">{relativeTime(n.createdAt)}</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
			</PopoverContent>
		</Popover>
	);
}
