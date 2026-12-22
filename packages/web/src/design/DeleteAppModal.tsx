/**
 * Confirmation modal for permanently deleting an app: fetches the read-only preflight plan (`delete-plan`) so the
 * builder sees every exclusive table (with row counts), asset, and integration that will be removed, every shared or
 * cross-referenced table/asset that is automatically protected, and any blockers (such as active legal holds).
 */
import {
	Alert,
	Badge,
	Button,
	Checkbox,
	Code,
	Divider,
	Group,
	Loader,
	Modal,
	Paper,
	ScrollArea,
	Stack,
	Text,
	TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconAlertTriangle, IconShieldCheck, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { clearAdminAppOrigin } from '../nav-trail.ts';
import { problemLines } from '../studio/problem.ts';

interface DeletePlan {
	app: { id: string; slug: string; name: string; published: boolean };
	canDelete: boolean;
	blockers: { code: string; message: string; tables?: string[] }[];
	willDelete: {
		tables: {
			id: string;
			name: string;
			label: string;
			storage: string;
			recordCount: number;
			environmentCounts: Record<string, number>;
		}[];
		assets: { id: string; kind: string; name: string; label: string }[];
		versions: number;
		peopleWithAccess: number;
		recordGrants: number;
		apiKeys: number;
		webhooks: number;
		customDomains: string[];
		githubRepo?: string;
		conversations: number;
		runningLongTasks: number;
	};
	willKeep: { kind: string; name: string; label: string; reasons: string[] }[];
}

const KIND_PLURAL: Record<string, [string, string]> = {
	table: ['table', 'tables'],
	recordType: ['data type', 'data types'],
	view: ['view', 'views'],
	query: ['summary', 'summaries'],
	page: ['page', 'pages'],
	function: ['automation', 'automations'],
	component: ['custom block', 'custom blocks'],
	pipeline: ['data flow', 'data flows'],
	connector: ['connector', 'connectors'],
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface DeleteAppModalProps {
	ws: string;
	app: { slug: string; name: string } | null;
	onClose: () => void;
	onDeleted?: () => void;
}

export function DeleteAppModal({ ws, app, onClose, onDeleted }: DeleteAppModalProps) {
	const qc = useQueryClient();
	const [keepTables, setKeepTables] = useState<string[]>([]);
	const [confirm, setConfirm] = useState('');

	useEffect(() => {
		setKeepTables([]);
		setConfirm('');
	}, [app?.slug]);

	const keepParam = keepTables.length ? `?keepTables=${encodeURIComponent(keepTables.join(','))}` : '';
	const planQuery = useQuery({
		queryKey: ['app-delete-plan', ws, app?.slug, keepTables.join(',')],
		enabled: Boolean(app),
		queryFn: () =>
			api.get<DeletePlan>(`/api/admin/v1/w/${ws}/apps/${encodeURIComponent(app?.slug ?? '')}/delete-plan${keepParam}`),
		staleTime: 0,
	});

	const remove = useMutation({
		mutationFn: async () => {
			if (!app) return;
			await api.send('DELETE', `/api/admin/v1/w/${ws}/apps/${encodeURIComponent(app.slug)}`, {
				confirm: confirm.trim(),
				...(keepTables.length ? { keepTables } : {}),
			});
		},
		onSuccess: () => {
			const name = app?.name ?? '';
			clearAdminAppOrigin(ws);
			notifications.show({ color: 'teal', message: `Deleted ${name}.` });
			void qc.invalidateQueries({ queryKey: ['apps', ws] });
			void qc.invalidateQueries({ queryKey: ['shared-with-me', ws] });
			void qc.invalidateQueries({ queryKey: ['assistant-conversations', ws] });
			void qc.invalidateQueries({ queryKey: ['billing', ws] });
			void qc.invalidateQueries({ queryKey: ['assets', ws] });
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			onClose();
			onDeleted?.();
		},
		onError: (e) => {
			notifications.show({ color: 'red', title: "Couldn't delete app", message: problemLines(e).join(' ') });
		},
	});

	const plan = planQuery.data;
	const assetCounts = Object.entries(
		(plan?.willDelete.assets ?? []).reduce<Record<string, number>>((acc, item) => {
			acc[item.kind] = (acc[item.kind] ?? 0) + 1;
			return acc;
		}, {}),
	).map(([kind, count]) => {
		const [one, many] = KIND_PLURAL[kind] ?? [kind, `${kind}s`];
		return plural(count, one, many);
	});

	const extraItems: string[] = [];
	if (plan) {
		const d = plan.willDelete;
		if (d.versions > 0) extraItems.push(plural(d.versions, 'published version'));
		if (d.peopleWithAccess > 0) extraItems.push(plural(d.peopleWithAccess, 'person with access', 'people with access'));
		if (d.recordGrants > 0) extraItems.push(plural(d.recordGrants, 'shared record link'));
		if (d.apiKeys > 0) extraItems.push(plural(d.apiKeys, 'active API key'));
		if (d.webhooks > 0) extraItems.push(plural(d.webhooks, 'webhook'));
		if (d.conversations > 0) extraItems.push(plural(d.conversations, 'build chat'));
		if (d.runningLongTasks > 0) extraItems.push(plural(d.runningLongTasks, 'running background task'));
	}

	const toggleKeepTable = (tableName: string, keep: boolean) => {
		setKeepTables((prev) => (keep ? [...new Set([...prev, tableName])] : prev.filter((t) => t !== tableName)));
	};

	const canSubmit =
		Boolean(app && plan) &&
		plan!.blockers.length === 0 &&
		!planQuery.isFetching &&
		confirm.trim() === app!.slug &&
		!remove.isPending;

	return (
		<Modal
			opened={Boolean(app)}
			onClose={() => {
				if (!remove.isPending) onClose();
			}}
			title={app ? `Delete ${app.name}?` : 'Delete app?'}
			size="lg"
			centered
		>
			{!app ? null : planQuery.isPending ? (
				<Group gap="sm" py="md">
					<Loader size="sm" />
					<Text size="sm" c="dimmed">
						Checking tables, shared assets and dependencies…
					</Text>
				</Group>
			) : planQuery.isError ? (
				<Stack gap="md">
					<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Couldn't check dependencies">
						{problemLines(planQuery.error).join(' ')}
					</Alert>
					<Group justify="flex-end">
						<Button variant="default" onClick={onClose}>
							Close
						</Button>
					</Group>
				</Stack>
			) : plan ? (
				<Stack gap="md">
					<Text size="sm" c="dimmed">
						This permanently deletes <strong>{plan.app.name}</strong> (<Code>{plan.app.slug}</Code>) and everything
						exclusive to it. This cannot be undone.
					</Text>

					{plan.blockers.length > 0 && (
						<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Deletion is blocked">
							<Stack gap={4}>
								{plan.blockers.map((b, i) => (
									<Text key={`${b.code}-${i}`} size="sm">
										{b.message}
									</Text>
								))}
							</Stack>
						</Alert>
					)}

					<ScrollArea.Autosize mah={340} offsetScrollbars>
						<Stack gap="md">
							{/* Will be permanently deleted */}
							<Paper withBorder p="sm" radius="md">
								<Stack gap="xs">
									<Group justify="space-between">
										<Text size="xs" fw={700} tt="uppercase" c="red">
											Will be permanently deleted
										</Text>
										{planQuery.isFetching && <Loader size={12} />}
									</Group>

									{plan.willDelete.tables.length > 0 ? (
										<Stack gap={6}>
											{plan.willDelete.tables.map((t) => (
												<Group key={t.id} justify="space-between" wrap="nowrap" gap="xs">
													<Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
														<Badge size="xs" variant="light" color="red">
															table
														</Badge>
														<Text size="sm" fw={500} truncate>
															{t.label}
														</Text>
														<Text size="xs" c="dimmed">
															({t.storage === 'live' ? 'live' : plural(t.recordCount, 'record')})
														</Text>
													</Group>
													<Checkbox
														size="xs"
														label="Keep table"
														checked={false}
														onChange={(e) => toggleKeepTable(t.name, e.currentTarget.checked)}
													/>
												</Group>
											))}
										</Stack>
									) : (
										<Text size="xs" c="dimmed">
											No tables will be deleted.
										</Text>
									)}

									{assetCounts.length > 0 && (
										<Text size="xs" c="dimmed">
											Definitions: {assetCounts.join(' · ')}
										</Text>
									)}

									{extraItems.length > 0 && (
										<Text size="xs" c="dimmed">
											App data &amp; access: {extraItems.join(' · ')}
										</Text>
									)}

									{plan.willDelete.customDomains.length > 0 && (
										<Alert color="orange" variant="light" p="xs">
											<Text size="xs">
												Custom {plan.willDelete.customDomains.length === 1 ? 'domain' : 'domains'}{' '}
												<strong>{plan.willDelete.customDomains.join(', ')}</strong> will be detached and stop serving
												immediately.
											</Text>
										</Alert>
									)}

									{plan.willDelete.githubRepo && (
										<Text size="xs" c="dimmed">
											Unlinks GitHub sync (<Code>{plan.willDelete.githubRepo}</Code>). Your GitHub repository itself is
											not touched.
										</Text>
									)}
								</Stack>
							</Paper>

							{/* Will be kept (protected) */}
							{plan.willKeep.length > 0 && (
								<Paper withBorder p="sm" radius="md" bg="var(--mantine-color-default-hover)">
									<Stack gap="xs">
										<Group gap={6}>
											<IconShieldCheck size={15} color="var(--mantine-color-teal-6)" />
											<Text size="xs" fw={700} tt="uppercase" c="teal">
												Will be kept (protected)
											</Text>
										</Group>
										<Stack gap={6}>
											{plan.willKeep.map((k) => {
												const userKept = k.kind === 'table' && keepTables.includes(k.name);
												return (
													<Group key={`${k.kind}:${k.name}`} justify="space-between" wrap="nowrap" gap="xs">
														<Stack gap={1} style={{ minWidth: 0 }}>
															<Group gap={6} wrap="nowrap">
																<Badge size="xs" variant="light" color="teal">
																	{KIND_PLURAL[k.kind]?.[0] ?? k.kind}
																</Badge>
																<Text size="sm" fw={500} truncate>
																	{k.label}
																</Text>
															</Group>
															<Text size="xs" c="dimmed">
																{k.reasons.join(' · ')}
															</Text>
														</Stack>
														{userKept && (
															<Button
																size="compact-xs"
																variant="subtle"
																color="gray"
																onClick={() => toggleKeepTable(k.name, false)}
															>
																Delete instead
															</Button>
														)}
													</Group>
												);
											})}
										</Stack>
									</Stack>
								</Paper>
							)}
						</Stack>
					</ScrollArea.Autosize>

					<Divider />

					<TextInput
						label={
							<>
								Type <Code>{plan.app.slug}</Code> to confirm permanent deletion
							</>
						}
						placeholder={plan.app.slug}
						value={confirm}
						onChange={(e) => setConfirm(e.currentTarget.value)}
						disabled={plan.blockers.length > 0 || remove.isPending}
						data-autofocus
					/>

					<Group justify="flex-end">
						<Button variant="default" onClick={onClose} disabled={remove.isPending}>
							Cancel
						</Button>
						<Button
							color="red"
							leftSection={<IconTrash size={14} />}
							loading={remove.isPending}
							disabled={!canSubmit}
							onClick={() => remove.mutate()}
						>
							Delete app permanently
						</Button>
					</Group>
				</Stack>
			) : null}
		</Modal>
	);
}
