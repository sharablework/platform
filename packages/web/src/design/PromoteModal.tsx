/**
 * Guided sandbox → production promotion modal (Phase 12c, E8): lets builders pick a source sandbox, inspect the
 * definition diff and missing production connections, and promote an immutable release to production.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Code,
	Group,
	List,
	Loader,
	Modal,
	Paper,
	ScrollArea,
	Select,
	Stack,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconAlertTriangle, IconExternalLink, IconInfoCircle, IconRefresh, IconRocket } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { trackAppPublished } from '../analytics.ts';
import { problemLines } from '../studio/problem.ts';

interface EnvironmentSummary {
	name: string;
	kind: 'production' | 'sandbox';
	createdAt: string;
	previews: boolean;
	connections: string[];
}

interface PromotionChange {
	kind: string;
	name: string;
	status: 'added' | 'changed' | 'removed';
}

interface PromotionDiff {
	app: string;
	fromEnvironment: string;
	targetEnvironment: string;
	liveVersion: number | null;
	changes: PromotionChange[];
	missingConnections: string[];
	ready: boolean;
}

interface PromoteResponse {
	diff: PromotionDiff;
	published: {
		version: { number: number };
	};
}

const KIND_LABELS: Record<string, string> = {
	table: 'Table',
	recordType: 'Data type',
	app: 'App',
	view: 'View',
	page: 'Page',
	query: 'Query',
	function: 'Automation',
};

const STATUS_GROUPS: { status: PromotionChange['status']; label: string; color: string }[] = [
	{ status: 'added', label: 'Added', color: 'green' },
	{ status: 'changed', label: 'Changed', color: 'yellow' },
	{ status: 'removed', label: 'Removed', color: 'red' },
];

function kindLabel(kind: string): string {
	return KIND_LABELS[kind] ?? kind;
}

export function PromoteModal({
	ws,
	app,
	opened,
	onClose,
	onPromoted,
}: {
	ws: string;
	app: string;
	opened: boolean;
	onClose: () => void;
	onPromoted?: () => void;
}) {
	const qc = useQueryClient();
	const [selectedEnv, setSelectedEnv] = useState<string | null>(null);
	const [customNote, setCustomNote] = useState<string | null>(null);
	const [submitErrors, setSubmitErrors] = useState<string[]>([]);

	const envs = useQuery({
		queryKey: ['environments', ws],
		queryFn: () => api.get<{ items: EnvironmentSummary[] }>(`/api/admin/v1/w/${ws}/environments`),
		enabled: opened,
	});

	const sandboxes = useMemo(() => (envs.data?.items ?? []).filter((e) => e.kind === 'sandbox'), [envs.data]);

	const defaultSandbox = useMemo(
		() => sandboxes.find((e) => e.previews)?.name ?? sandboxes[0]?.name ?? null,
		[sandboxes],
	);

	const activeEnv = selectedEnv && sandboxes.some((s) => s.name === selectedEnv) ? selectedEnv : defaultSandbox;

	const defaultNote = activeEnv ? `Promoted from ${activeEnv}` : '';
	const noteValue = customNote ?? defaultNote;

	const diff = useQuery({
		queryKey: [`draft:${ws}`, 'promote-diff', app, activeEnv],
		queryFn: () =>
			api.get<PromotionDiff>(
				`/api/admin/v1/w/${ws}/apps/${app}/promote/diff?from=${encodeURIComponent(activeEnv ?? '')}`,
			),
		enabled: opened && Boolean(activeEnv),
		staleTime: 0,
	});

	const close = () => {
		setSelectedEnv(null);
		setCustomNote(null);
		setSubmitErrors([]);
		onClose();
	};

	const promote = useMutation({
		mutationFn: () =>
			api.post<PromoteResponse>(`/api/admin/v1/w/${ws}/apps/${app}/promote`, {
				from: activeEnv ?? undefined,
				note: noteValue.trim() || undefined,
			}),
		onSuccess: (res) => {
			setSubmitErrors([]);
			const versionNumber = res.published.version.number;
			trackAppPublished({
				workspace: ws,
				appSlug: app,
				versionNumber,
				isFirstPublish: diff.data?.liveVersion === null,
				source: 'promote',
				fromEnvironment: activeEnv ?? undefined,
			});
			notifications.show({
				color: 'teal',
				title: 'Promoted to production',
				message: `Version ${versionNumber} is now live in production.`,
			});
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'versions', app] });
			void qc.invalidateQueries({ queryKey: [`app:${ws}:${app}`] });
			void qc.invalidateQueries({ queryKey: ['apps', ws] });
			onPromoted?.();
			close();
		},
		onError: (e) => setSubmitErrors(problemLines(e)),
	});

	const groupedChanges = useMemo(() => {
		const changes = diff.data?.changes ?? [];
		return STATUS_GROUPS.map((group) => ({
			...group,
			items: changes.filter((c) => c.status === group.status),
		})).filter((g) => g.items.length > 0);
	}, [diff.data]);

	const missingConnections = diff.data?.missingConnections ?? [];
	const canPromote =
		Boolean(activeEnv) &&
		!diff.isPending &&
		!diff.isError &&
		diff.data?.ready === true &&
		missingConnections.length === 0;

	return (
		<Modal opened={opened} onClose={close} title="Promote from sandbox" size="md">
			{envs.isPending ? (
				<Group gap="xs" py="sm">
					<Loader size="sm" />
					<Text size="sm" c="dimmed">
						Loading sandboxes…
					</Text>
				</Group>
			) : envs.isError ? (
				<Stack>
					<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Couldn't load sandboxes">
						{problemLines(envs.error).join(' ')}
					</Alert>
					<Group justify="flex-end">
						<Button variant="default" onClick={close}>
							Close
						</Button>
					</Group>
				</Stack>
			) : sandboxes.length === 0 ? (
				<Stack>
					<Alert color="blue" icon={<IconInfoCircle size={16} />} title="No sandbox environments yet">
						<Stack gap="xs">
							<Text size="sm">
								Create a sandbox environment first to preview changes before promoting to production.
							</Text>
							<Group>
								<Button
									size="xs"
									variant="light"
									component={Link}
									to={`/w/${ws}/workspace/connections`}
									onClick={close}
									rightSection={<IconExternalLink size={13} />}
								>
									Open connections &amp; sandboxes
								</Button>
							</Group>
						</Stack>
					</Alert>
					<Group justify="flex-end">
						<Button variant="default" onClick={close}>
							Close
						</Button>
					</Group>
				</Stack>
			) : (
				<Stack gap="md">
					<Select
						label="Source sandbox"
						description="Compare your sandbox draft against the live production release."
						allowDeselect={false}
						value={activeEnv}
						onChange={(v) => {
							if (v) {
								setSelectedEnv(v);
								setSubmitErrors([]);
							}
						}}
						data={sandboxes.map((s) => ({
							value: s.name,
							label: s.previews ? `${s.name} (preview sandbox)` : s.name,
						}))}
					/>

					{diff.isPending ? (
						<Group gap="xs" py="xs">
							<Loader size="sm" />
							<Text size="sm" c="dimmed">
								Checking changes and production connections…
							</Text>
						</Group>
					) : diff.isError ? (
						<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Couldn't check promotion diff">
							{problemLines(diff.error).join(' ')}
						</Alert>
					) : diff.data ? (
						<Stack gap="sm">
							<Group justify="space-between" align="center">
								<Group gap="xs">
									<Text size="xs" c="dimmed">
										Target: <strong>production</strong>
									</Text>
									<Badge size="xs" variant="light" color={diff.data.liveVersion !== null ? 'teal' : 'gray'}>
										{diff.data.liveVersion !== null ? `Live v${diff.data.liveVersion}` : 'Not yet live'}
									</Badge>
								</Group>
								<Tooltip label="Refresh diff" openDelay={200}>
									<ActionIcon
										size="sm"
										variant="subtle"
										color="gray"
										aria-label="Refresh diff"
										loading={diff.isFetching}
										onClick={() => void diff.refetch()}
									>
										<IconRefresh size={14} />
									</ActionIcon>
								</Tooltip>
							</Group>

							{missingConnections.length > 0 && (
								<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Missing production connections">
									<Stack gap="xs">
										<Text size="sm">
											Connect {missingConnections.length === 1 ? 'this system' : 'these systems'} in production before
											promoting:
										</Text>
										<List size="sm">
											{missingConnections.map((conn) => (
												<List.Item key={conn}>
													<Code>{conn}</Code>
												</List.Item>
											))}
										</List>
										<Group>
											<Button
												size="xs"
												variant="light"
												color="red"
												component={Link}
												to={`/w/${ws}/workspace/connections`}
												onClick={close}
												rightSection={<IconExternalLink size={13} />}
											>
												Set up production connections
											</Button>
										</Group>
									</Stack>
								</Alert>
							)}

							{diff.data.ready && diff.data.changes.length === 0 && (
								<Alert color="blue" icon={<IconInfoCircle size={16} />} title="Already up to date">
									<Text size="sm">
										{diff.data.liveVersion !== null
											? `Production v${diff.data.liveVersion} already matches your sandbox draft.`
											: 'Production already matches your sandbox draft.'}
									</Text>
								</Alert>
							)}

							{groupedChanges.length > 0 && (
								<Paper withBorder p="sm" radius="md">
									<ScrollArea.Autosize mah={240}>
										<Stack gap="sm">
											{groupedChanges.map((group) => (
												<Stack key={group.status} gap={6}>
													<Group gap="xs">
														<Badge size="sm" color={group.color} variant="light">
															{group.label}
														</Badge>
														<Text size="xs" c="dimmed">
															{group.items.length} {group.items.length === 1 ? 'item' : 'items'}
														</Text>
													</Group>
													<Stack gap={4} pl={4}>
														{group.items.map((change) => (
															<Group
																key={`${change.kind}:${change.name}:${change.status}`}
																justify="space-between"
																gap="xs"
															>
																<Text size="sm" fw={500}>
																	{change.name}
																</Text>
																<Badge size="xs" variant="default">
																	{kindLabel(change.kind)}
																</Badge>
															</Group>
														))}
													</Stack>
												</Stack>
											))}
										</Stack>
									</ScrollArea.Autosize>
								</Paper>
							)}
						</Stack>
					) : null}

					<TextInput
						label="Release note"
						placeholder={defaultNote || 'Describe this release'}
						value={noteValue}
						onChange={(e) => setCustomNote(e.currentTarget.value)}
					/>

					{submitErrors.length > 0 && (
						<Alert color="red" icon={<IconAlertTriangle size={16} />} title="Couldn't promote to production">
							<List size="sm">
								{submitErrors.map((err) => (
									<List.Item key={err}>{err}</List.Item>
								))}
							</List>
						</Alert>
					)}

					<Group justify="flex-end">
						<Button variant="default" onClick={close}>
							Cancel
						</Button>
						<Button
							leftSection={<IconRocket size={15} />}
							loading={promote.isPending}
							disabled={!canPromote}
							onClick={() => promote.mutate()}
						>
							Promote to production
						</Button>
					</Group>
				</Stack>
			)}
		</Modal>
	);
}
