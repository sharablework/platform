/**
 * "Start from a template" (§10.9): the gallery of ready-made apps. Using one builds it in the workspace as a new app
 * with sample rows, starting as "Only me", and opens its preview to adapt it (by clicking, or by asking the AI).
 */
import { Badge, Button, Card, Group, Modal, SimpleGrid, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconTemplate } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { problemLines } from './problem.ts';

interface Template {
	slug: string;
	name: string;
	description: string;
	tables: string[];
	hasPublicForm: boolean;
}

export function TemplatesButton({ ws }: { ws: string }) {
	const [opened, modal] = useDisclosure();
	const navigate = useNavigate();
	const qc = useQueryClient();
	const list = useQuery({
		queryKey: ['templates', ws],
		queryFn: () => api.get<{ items: Template[] }>(`/api/admin/v1/w/${ws}/templates`),
		enabled: opened,
	});
	const use = useMutation({
		mutationFn: (slug: string) =>
			api.post<{ app: string; name: string }>(`/api/admin/v1/w/${ws}/templates/${slug}/use`, {}),
		onSuccess: (r) => {
			notifications.show({ color: 'teal', message: `${r.name} is ready, with sample rows. Only you can open it.` });
			qc.invalidateQueries();
			modal.close();
			navigate(`/w/${ws}/p/${r.app}`);
		},
		onError: (e) =>
			notifications.show({ color: 'red', title: "Couldn't start from it", message: problemLines(e).join(' ') }),
	});
	return (
		<>
			<Button variant="default" leftSection={<IconTemplate size={14} />} onClick={modal.open}>
				Start from a template
			</Button>
			<Modal opened={opened} onClose={modal.close} title="Start from a template" size="xl">
				<SimpleGrid cols={{ base: 1, sm: 2 }}>
					{(list.data?.items ?? []).map((t) => (
						<Card key={t.slug} withBorder padding="md">
							<Stack gap={6} h="100%">
								<Group justify="space-between">
									<Text fw={600}>{t.name}</Text>
									{t.hasPublicForm && (
										<Badge size="xs" variant="light">
											Public form
										</Badge>
									)}
								</Group>
								<Text size="sm" c="dimmed" style={{ flex: 1 }}>
									{t.description}
								</Text>
								<Text size="xs" c="dimmed">
									{t.tables.join(' · ')}
								</Text>
								<Button
									size="xs"
									variant="light"
									loading={use.isPending && use.variables === t.slug}
									disabled={use.isPending}
									onClick={() => use.mutate(t.slug)}
								>
									Use this
								</Button>
							</Stack>
						</Card>
					))}
				</SimpleGrid>
				<Text size="xs" c="dimmed" mt="md">
					You get your own copy to change. Ask the AI to adapt it, or click on any part of the preview.
				</Text>
			</Modal>
		</>
	);
}
