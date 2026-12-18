/**
 * Data API keys (§14.2): keys for programs that use one app's data. A key acts as the person who makes it, in this
 * app only; it is shown once.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Checkbox,
	Code,
	CopyButton,
	Group,
	Paper,
	Stack,
	Table,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconCheck, IconCopy, IconKey, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface Key {
	id: string;
	label: string;
	readOnly: boolean;
	owner: string;
	mine: boolean;
	createdAt: string;
	lastUsedAt: string | null;
	hint: string;
}

export function ApiKeysView({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}/api-keys`;
	const [label, setLabel] = useState('');
	const [readOnly, setReadOnly] = useState(true);
	const [shown, setShown] = useState<{ label: string; key: string } | null>(null);
	const q = useQuery({ queryKey: ['api-keys', ws, app], queryFn: () => api.get<{ items: Key[] }>(base) });
	const refresh = () => void qc.invalidateQueries({ queryKey: ['api-keys', ws, app] });
	const make = useMutation({
		mutationFn: () => api.post<Key & { key: string }>(base, { label, readOnly }),
		onSuccess: (k) => {
			setShown({ label: k.label, key: k.key });
			setLabel('');
			refresh();
		},
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});
	const revoke = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/${id}`),
		onSuccess: refresh,
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});
	const items = q.data?.items ?? [];
	const endpoint = `${window.location.origin}/api/w/${ws}/apps/${app}/v1`;
	return (
		<Stack maw={800}>
			<Text size="sm" c="dimmed">
				Keys let other programs read or change this app's data without signing in. A key does what you can do in this
				app, and nothing outside it. Send it as <Code>Authorization: Bearer …</Code> to <Code>{endpoint}</Code>.
			</Text>
			{shown && (
				<Alert
					color="teal"
					icon={<IconKey size={16} />}
					title={`Your key "${shown.label}"`}
					withCloseButton
					onClose={() => setShown(null)}
				>
					<Stack gap="xs">
						<Text size="sm">Copy it now. It won't be shown again.</Text>
						<Group gap="xs" wrap="nowrap">
							<Code style={{ wordBreak: 'break-all' }}>{shown.key}</Code>
							<CopyButton value={shown.key}>
								{({ copied, copy }) => (
									<ActionIcon variant="light" onClick={copy} aria-label="Copy the key">
										{copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
									</ActionIcon>
								)}
							</CopyButton>
						</Group>
					</Stack>
				</Alert>
			)}
			{items.length > 0 && (
				<Paper withBorder>
					<Table verticalSpacing="sm">
						<Table.Tbody>
							{items.map((k) => (
								<Table.Tr key={k.id}>
									<Table.Td>
										<Group gap="xs">
											<Text fw={600}>{k.label}</Text>
											<Badge variant="light" color={k.readOnly ? 'gray' : 'orange'}>
												{k.readOnly ? 'Reads' : 'Reads and changes'}
											</Badge>
										</Group>
										<Text size="xs" c="dimmed">
											{k.hint} · {k.mine ? 'Yours' : k.owner} · made {relativeTime(k.createdAt)}
											{k.lastUsedAt ? ` · used ${relativeTime(k.lastUsedAt)}` : ' · not used yet'}
										</Text>
									</Table.Td>
									<Table.Td w={60} ta="right">
										<Tooltip label="Revoke">
											<ActionIcon
												variant="subtle"
												color="red"
												onClick={() => revoke.mutate(k.id)}
												aria-label={`Revoke ${k.label}`}
											>
												<IconTrash size={16} />
											</ActionIcon>
										</Tooltip>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</Paper>
			)}
			<form
				onSubmit={(e) => {
					e.preventDefault();
					make.mutate();
				}}
			>
				<Group align="flex-end">
					<TextInput
						label="New key"
						placeholder="What will use it, e.g. Nightly report"
						value={label}
						onChange={(e) => setLabel(e.currentTarget.value)}
						style={{ flex: 1 }}
					/>
					<Checkbox
						label="Only reads"
						checked={readOnly}
						onChange={(e) => setReadOnly(e.currentTarget.checked)}
						mb={8}
					/>
					<Button type="submit" loading={make.isPending} disabled={!label.trim()}>
						Make a key
					</Button>
				</Group>
			</form>
		</Stack>
	);
}
