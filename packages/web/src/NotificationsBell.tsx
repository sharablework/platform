/**
 * The bell (§11.6.7) on the workspace home and in the Studio: the same notifications as the app's header, in the
 * Studio's look. Opening one marks it read and goes there.
 */
import {
	ActionIcon,
	Box,
	Button,
	Group,
	Indicator,
	Popover,
	ScrollArea,
	Stack,
	Text,
	UnstyledButton,
} from '@mantine/core';
import { relativeTime } from '@sharablework/runtime';
import { IconBell } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { notificationsAdapter } from './notifications-adapter.ts';

export function NotificationsBell({ ws }: { ws: string }) {
	const adapter = useMemo(() => notificationsAdapter(ws), [ws]);
	const navigate = useNavigate();
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const q = useQuery({
		queryKey: ['notifications', ws],
		queryFn: adapter.list,
		refetchInterval: 60_000,
		refetchOnWindowFocus: true,
	});
	const unread = q.data?.unread ?? 0;
	const items = q.data?.items ?? [];
	const mark = async (ids: string[] | 'all') => {
		await adapter.markRead(ids).catch(() => undefined);
		await qc.invalidateQueries({ queryKey: ['notifications', ws] });
	};
	return (
		<Popover opened={open} onChange={setOpen} position="bottom-end" width={340} shadow="md">
			<Popover.Target>
				<Indicator label={unread > 9 ? '9+' : unread} size={16} disabled={!unread} offset={4}>
					<ActionIcon
						variant="subtle"
						color="gray"
						size="lg"
						aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
						onClick={() => setOpen((o) => !o)}
					>
						<IconBell size={18} />
					</ActionIcon>
				</Indicator>
			</Popover.Target>
			<Popover.Dropdown p={0}>
				<Group
					justify="space-between"
					px="sm"
					py={8}
					style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
				>
					<Text size="sm" fw={600}>
						Notifications
					</Text>
					{unread > 0 && (
						<Button size="compact-xs" variant="subtle" onClick={() => void mark('all')}>
							Mark all read
						</Button>
					)}
				</Group>
				{items.length === 0 ? (
					<Text size="sm" c="dimmed" ta="center" py="lg" px="sm">
						Nothing new. Shares and requests show up here.
					</Text>
				) : (
					<ScrollArea.Autosize mah={400}>
						<Stack gap={0} py={4}>
							{items.map((n) => (
								<UnstyledButton
									key={n.id}
									px="sm"
									py={8}
									onClick={() => {
										setOpen(false);
										if (!n.read) void mark([n.id]);
										navigate(n.link);
									}}
								>
									<Group gap={8} wrap="nowrap" align="flex-start">
										<Box
											mt={6}
											w={8}
											h={8}
											style={{
												borderRadius: 4,
												flexShrink: 0,
												background: n.read ? 'transparent' : 'var(--mantine-primary-color-filled)',
											}}
										/>
										<div style={{ minWidth: 0 }}>
											<Text size="sm" fw={n.read ? 400 : 500}>
												{n.title}
											</Text>
											{n.body && (
												<Text size="xs" c="dimmed" truncate>
													“{n.body}”
												</Text>
											)}
											<Text size="xs" c="dimmed">
												{relativeTime(n.createdAt)}
											</Text>
										</div>
									</Group>
								</UnstyledButton>
							))}
						</Stack>
					</ScrollArea.Autosize>
				)}
			</Popover.Dropdown>
		</Popover>
	);
}
