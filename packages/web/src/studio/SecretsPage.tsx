/**
 * Secrets for code (§9.3): API keys and passwords that automations and actions need, by name. Values are typed here
 * and never shown again; code gets only the ones it declares.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Card,
	Group,
	Loader,
	PasswordInput,
	Stack,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconKey, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface Secret {
	name: string;
	updatedAt: string;
	usedBy: string[];
}

function SetSecret({ ws, name, onDone }: { ws: string; name?: string; onDone: () => void }) {
	const [n, setN] = useState(name ?? '');
	const [value, setValue] = useState('');
	const save = useMutation({
		mutationFn: () => api.put(`/api/admin/v1/w/${ws}/secrets/${encodeURIComponent(n.trim())}`, { value }),
		onSuccess: () => {
			setValue('');
			if (!name) setN('');
			notifications.show({ color: 'teal', message: `${n.trim()} is set.` });
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				save.mutate();
			}}
		>
			<Group align="flex-end" wrap="nowrap">
				{!name && (
					<TextInput
						label="Name"
						placeholder="PAGERDUTY_ROUTING_KEY"
						value={n}
						onChange={(e) => setN(e.currentTarget.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
					/>
				)}
				<PasswordInput
					label={name ? `New value for ${name}` : 'Value'}
					value={value}
					onChange={(e) => setValue(e.currentTarget.value)}
					style={{ flex: 1 }}
					autoComplete="off"
				/>
				<Button type="submit" loading={save.isPending} disabled={!n.trim() || !value}>
					{name ? 'Replace' : 'Add'}
				</Button>
			</Group>
		</form>
	);
}

export function SecretsPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const [editing, setEditing] = useState<string | null>(null);
	const q = useQuery({
		queryKey: ['secrets', ws],
		queryFn: () => api.get<{ items: Secret[] }>(`/api/admin/v1/w/${ws}/secrets`),
	});
	const done = () => {
		setEditing(null);
		void qc.invalidateQueries({ queryKey: ['secrets', ws] });
	};
	const remove = useMutation({
		mutationFn: (name: string) => api.delete(`/api/admin/v1/w/${ws}/secrets/${encodeURIComponent(name)}`),
		onSuccess: done,
	});
	const items = q.data?.items ?? [];
	return (
		<Stack gap="lg" maw={800}>
			<div>
				<Title order={2}>Secrets</Title>
				<Text c="dimmed" size="sm">
					Keys and passwords your automations and actions use to reach other services. Nobody can read a value back, and
					each piece of code gets only the secrets it asks for.
				</Text>
			</div>
			{q.isPending ? (
				<Loader />
			) : (
				<>
					{items.length === 0 && (
						<Alert color="gray" icon={<IconKey size={16} />}>
							No secrets yet. When code needs one, the AI says which name to add here.
						</Alert>
					)}
					{items.map((s) => (
						<Card key={s.name} withBorder padding="md">
							<Stack gap="xs">
								<Group justify="space-between" wrap="nowrap">
									<Group gap="sm">
										<IconKey size={18} />
										<Text fw={600} ff="monospace">
											{s.name}
										</Text>
										{s.updatedAt ? (
											<Badge color="teal" variant="light">
												Set
											</Badge>
										) : (
											<Badge color="orange" variant="light">
												Needs a value
											</Badge>
										)}
									</Group>
									<Group gap="xs">
										<Button size="xs" variant="light" onClick={() => setEditing(editing === s.name ? null : s.name)}>
											{s.updatedAt ? 'Replace' : 'Set'}
										</Button>
										{s.updatedAt && (
											<Tooltip label="Remove">
												<ActionIcon
													variant="subtle"
													color="red"
													onClick={() => remove.mutate(s.name)}
													aria-label={`Remove ${s.name}`}
												>
													<IconTrash size={16} />
												</ActionIcon>
											</Tooltip>
										)}
									</Group>
								</Group>
								{s.usedBy.length > 0 && (
									<Text size="xs" c="dimmed">
										Used by {s.usedBy.join(', ')}
									</Text>
								)}
								{editing === s.name && <SetSecret ws={ws} name={s.name} onDone={done} />}
							</Stack>
						</Card>
					))}
					<Card withBorder padding="md">
						<Text fw={600} size="sm" mb="xs">
							Add a secret
						</Text>
						<SetSecret ws={ws} onDone={done} />
					</Card>
				</>
			)}
		</Stack>
	);
}
