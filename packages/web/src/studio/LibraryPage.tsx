/**
 * The Library and a shared building block's page (§7, §8.7, §8.11). Owners see who uses it, publish its changes
 * after an impact preview, answer suggested changes and retire it. Everyone else makes their own copy or suggests a
 * change. Product words only: "Fix", "Update", "Breaking update", never version numbers.
 */
import {
	Alert,
	Anchor,
	Badge,
	Button,
	Group,
	List,
	Loader,
	Modal,
	MultiSelect,
	Paper,
	Select,
	Stack,
	Switch,
	Table,
	Text,
	Textarea,
	Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconArchive,
	IconCheck,
	IconCloudUpload,
	IconCopy,
	IconShareOff,
	IconSparkles,
	IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { UnshareAssetModal } from './AssetScopeControls.tsx';
import { OrgLibraryPanel } from './OrgLibraryPanel.tsx';
import { problemLines, useAssetLabel } from './problem.ts';

const KIND_WORDS: Record<string, string> = {
	recordType: 'Data type',
	table: 'Table',
	pipeline: 'Data flow',
	view: 'View',
	query: 'Summary',
	page: 'Page',
	function: 'Automation',
	component: 'Custom block',
};

interface Deprecation {
	at: string;
	by: string;
	replacement?: string;
	note?: string;
}

interface LibraryItem {
	asset: string;
	kind: string;
	label: string;
	description?: string;
	usedBy: { app: string; appName: string }[];
	openChangeRequests: number;
	forkedFrom?: { asset: string };
	deprecated?: Deprecation;
}

interface AssetDetail {
	asset: string;
	kind: string;
	name: string;
	owner: string | null;
	editors: { member: string }[];
	canEdit: boolean;
	originChanged?: boolean;
	draftChanged: boolean;
	definition: { label?: string; pluralLabel?: string; description?: string };
	versions: { publishedAt: string; words: string; items: { reason: string }[] }[];
	usedBy: { app: string; appName: string }[];
	forks: string[];
	forkedFrom?: { asset: string };
	deprecated?: Deprecation;
	changeRequests: { id: string; author: string; message: string; createdAt: string }[];
}

interface Member {
	id: string;
	displayName: string;
	role: string;
}

const assetPath = (ws: string, asset: string) => `/w/${ws}/workspace/library/${encodeURIComponent(asset)}`;

/** "member:mem_123" → the member's name. */
function useMemberName(ws: string) {
	const members = useQuery({
		queryKey: [`draft:${ws}`, 'members'],
		queryFn: () => api.get<{ items: Member[] }>(`/api/admin/v1/w/${ws}/members`),
	});
	return (ref?: string | null) => {
		const id = ref?.startsWith('member:') ? ref.slice(7) : ref;
		return members.data?.items.find((m) => m.id === id)?.displayName ?? 'Someone';
	};
}

/** The signed-in person in this workspace: their member id and role. */
function useMe(ws: string) {
	const me = useQuery({
		queryKey: ['me'],
		queryFn: () => api.get<{ workspaces: { slug: string; memberId: string; role: string }[] }>('/api/me'),
	});
	const w = me.data?.workspaces.find((x) => x.slug === ws);
	return { id: w?.memberId, admin: w?.role === 'owner' || w?.role === 'admin' };
}

/** The Library: shared building blocks any app in the workspace can use. */
export function LibraryPage({ ws }: { ws: string }) {
	const label = useAssetLabel();
	const [retired, setRetired] = useState(false);
	const assets = useQuery({
		queryKey: [`draft:${ws}`, 'assets', retired],
		queryFn: () =>
			api.get<{ items: LibraryItem[] }>(`/api/admin/v1/w/${ws}/assets${retired ? '?includeDeprecated=true' : ''}`),
	});
	if (assets.isPending) return <Loader />;
	const items = assets.data?.items ?? [];
	const name = (a: { asset: string; kind: string; label: string }) =>
		a.kind === 'recordType' ? label(a.asset) : a.label;
	return (
		<Stack>
			<Group justify="space-between" align="flex-end">
				<div>
					<Title order={3}>Library</Title>
					<Text size="sm" c="dimmed">
						Building blocks shared with everyone in the workspace. Apps that use one keep working when it changes, and
						get an update when they're ready.
					</Text>
				</div>
				<Switch label="Show retired" checked={retired} onChange={(e) => setRetired(e.currentTarget.checked)} />
			</Group>
			{items.length === 0 ? (
				<Paper withBorder p="lg">
					<Text c="dimmed">Nothing shared yet. Share a data type from its table's page to reuse it in other apps.</Text>
				</Paper>
			) : (
				<Paper withBorder>
					<Table verticalSpacing="sm" highlightOnHover>
						<Table.Tbody>
							{items.map((a) => (
								<Table.Tr key={a.asset}>
									<Table.Td>
										<Anchor component={Link} to={assetPath(ws, a.asset)} fw={600}>
											{name(a)}
										</Anchor>
										<Group gap={6}>
											<Text size="xs" c="dimmed">
												{KIND_WORDS[a.kind] ?? a.kind}
											</Text>
											{a.forkedFrom && (
												<Text size="xs" c="dimmed">
													· copy of {label(a.forkedFrom.asset)}
												</Text>
											)}
										</Group>
									</Table.Td>
									<Table.Td>
										<Group gap={4}>
											{a.deprecated && (
												<Badge color="gray" variant="light">
													Retired
												</Badge>
											)}
											{a.openChangeRequests > 0 && (
												<Badge color="violet" variant="light">
													{a.openChangeRequests} suggested change{a.openChangeRequests > 1 ? 's' : ''}
												</Badge>
											)}
											{a.usedBy.length ? (
												a.usedBy.map((u) => (
													<Badge
														key={u.app}
														variant="light"
														component={Link}
														to={`/w/${ws}/build?app=${u.app}`}
														style={{ cursor: 'pointer' }}
													>
														{u.appName}
													</Badge>
												))
											) : (
												<Text size="sm" c="dimmed">
													Not used by a published app yet
												</Text>
											)}
										</Group>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</Paper>
			)}
			<OrgLibraryPanel
				ws={ws}
				shared={items.filter((a) => !a.deprecated).map((a) => ({ asset: a.asset, label: name(a) }))}
			/>
		</Stack>
	);
}

/** One shared building block. */
export function AssetPage({ ws }: { ws: string }) {
	const { asset: param = '' } = useParams();
	const asset = decodeURIComponent(param);
	const qc = useQueryClient();
	const navigate = useNavigate();
	const label = useAssetLabel();
	const memberName = useMemberName(ws);
	const { id: me, admin } = useMe(ws);
	const base = `/api/admin/v1/w/${ws}/assets/${encodeURIComponent(asset)}`;
	const [unshareOpened, unshareModal] = useDisclosure(false);
	const detail = useQuery({ queryKey: [`draft:${ws}`, 'asset', asset], queryFn: () => api.get<AssetDetail>(base) });
	const refresh = () => qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
	const fail = (title: string) => (e: unknown) =>
		notifications.show({ color: 'red', title, message: problemLines(e).join(' ') });

	const fork = useMutation({
		mutationFn: () => api.post<{ asset: string }>(`${base}/fork`, {}),
		onSuccess: (r) => {
			notifications.show({ color: 'teal', message: 'Your copy is in the Library. Change it as you like.' });
			refresh();
			navigate(assetPath(ws, r.asset));
		},
		onError: fail("Couldn't make a copy"),
	});
	const rebase = useMutation({
		mutationFn: () => api.post<{ upToDate: boolean }>(`${base}/rebase`, {}),
		onSuccess: (r) => {
			notifications.show({
				color: 'teal',
				message: r.upToDate
					? 'Your copy already has everything.'
					: 'Brought in. Check the changes, then publish your copy when you are ready.',
			});
			refresh();
		},
		onError: fail("Couldn't bring the changes in"),
	});
	const decide = useMutation({
		mutationFn: (d: { id: string; accept: boolean }) =>
			api.post(`/api/admin/v1/w/${ws}/change-requests/${d.id}/${d.accept ? 'accept' : 'decline'}`, {}),
		onSuccess: (_r, d) => {
			notifications.show({
				color: 'teal',
				message: d.accept ? 'Added to the unpublished changes. Publish when you are ready.' : 'Declined.',
			});
			refresh();
		},
		onError: fail("Couldn't do that"),
	});

	if (detail.isPending) return <Loader />;
	if (!detail.data) return <Alert color="red">{detail.error?.message}</Alert>;
	const a = detail.data;
	const title = a.kind === 'recordType' ? label(a.asset) : (a.definition.pluralLabel ?? a.definition.label ?? a.name);
	const ownerLine = a.owner && a.owner === me ? 'You own this' : `Owned by ${memberName(a.owner)}`;
	const suggestPrompt = `Suggest a change to the owner of the shared ${KIND_WORDS[a.kind]?.toLowerCase() ?? 'building block'} "${title}" (${a.asset}): `;

	return (
		<Stack>
			<Group justify="space-between" align="flex-start">
				<div>
					<Group gap="xs">
						<Title order={3}>{title}</Title>
						{a.deprecated && (
							<Badge color="gray" variant="light">
								Retired
							</Badge>
						)}
					</Group>
					<Text size="sm" c="dimmed">
						{KIND_WORDS[a.kind] ?? a.kind} · {ownerLine}
						{a.forkedFrom && (
							<>
								{' · copy of '}
								<Anchor component={Link} to={assetPath(ws, a.forkedFrom.asset)} size="sm">
									{label(a.forkedFrom.asset)}
								</Anchor>
							</>
						)}
					</Text>
				</div>
				<Group gap="xs">
					{a.canEdit ? (
						<>
							{a.draftChanged && <PublishAsset ws={ws} asset={a.asset} title={title} onDone={refresh} />}
							<Button variant="default" leftSection={<IconShareOff size={14} />} onClick={unshareModal.open}>
								Unshare
							</Button>
							{!a.deprecated && <RetireAsset ws={ws} detail={a} title={title} onDone={refresh} />}
						</>
					) : (
						<>
							<Button
								variant="default"
								leftSection={<IconCopy size={14} />}
								loading={fork.isPending}
								onClick={() => fork.mutate()}
							>
								Make my own copy
							</Button>
							<Button
								variant="light"
								leftSection={<IconSparkles size={14} />}
								component={Link}
								to={`/w/${ws}/build?prompt=${encodeURIComponent(suggestPrompt)}`}
							>
								Suggest a change
							</Button>
						</>
					)}
				</Group>
			</Group>

			{a.deprecated && (
				<Alert color="gray" title="Retired">
					New apps can't add it. Apps that use it keep working.
					{a.deprecated.replacement && <> Use {label(a.deprecated.replacement)} instead.</>}
				</Alert>
			)}
			{a.canEdit && a.originChanged && a.forkedFrom && (
				<Alert color="violet" title={`${label(a.forkedFrom.asset)} has changed since you copied it`}>
					<Stack gap="xs" align="flex-start">
						<Text size="sm">
							Bring its changes into your copy. Anything you changed yourself stays as it is; if you both changed the
							same thing, nothing is brought in and you'll see where.
						</Text>
						<Button size="xs" loading={rebase.isPending} onClick={() => rebase.mutate()}>
							Bring in its changes
						</Button>
					</Stack>
				</Alert>
			)}
			{a.canEdit && a.draftChanged && (
				<Alert color="blue">This has unpublished changes. Apps using it get them when you publish.</Alert>
			)}

			{a.changeRequests.length > 0 && (
				<Paper withBorder p="md">
					<Stack gap="sm">
						<Text fw={600}>Suggested changes</Text>
						{a.changeRequests.map((c) => (
							<Group key={c.id} justify="space-between" align="flex-start" wrap="nowrap">
								<div>
									<Text size="sm">{c.message}</Text>
									<Text size="xs" c="dimmed">
										{memberName(c.author)} · {relativeTime(c.createdAt)}
									</Text>
								</div>
								<Group gap="xs" wrap="nowrap">
									{a.canEdit && (
										<Button
											size="xs"
											leftSection={<IconCheck size={14} />}
											loading={decide.isPending}
											onClick={() => decide.mutate({ id: c.id, accept: true })}
										>
											Accept
										</Button>
									)}
									{(a.canEdit || (me !== undefined && c.author === `member:${me}`)) && (
										<Button
											size="xs"
											variant="default"
											leftSection={<IconX size={14} />}
											loading={decide.isPending}
											onClick={() => decide.mutate({ id: c.id, accept: false })}
										>
											{a.canEdit ? 'Decline' : 'Withdraw'}
										</Button>
									)}
								</Group>
							</Group>
						))}
					</Stack>
				</Paper>
			)}

			<Paper withBorder p="md">
				<Group justify="space-between" align="flex-start">
					<Stack gap={4}>
						<Text fw={600}>Looked after by</Text>
						<Text size="sm">
							{memberName(a.owner)} (owner)
							{a.editors.length > 0 && `, ${a.editors.map((e) => memberName(e.member)).join(', ')}`}
						</Text>
						<Text size="xs" c="dimmed">
							They change and publish it. Everyone else can make their own copy or suggest a change.
						</Text>
					</Stack>
					{(admin || (a.owner !== null && a.owner === me)) && <ChooseEditors ws={ws} detail={a} onDone={refresh} />}
				</Group>
			</Paper>

			<Paper withBorder p="md">
				<Stack gap="xs">
					<Text fw={600}>Used by</Text>
					<Group gap={4}>
						{a.usedBy.length ? (
							a.usedBy.map((u) => (
								<Badge
									key={u.app}
									variant="light"
									component={Link}
									to={`/w/${ws}/build?app=${u.app}`}
									style={{ cursor: 'pointer' }}
								>
									{u.appName}
								</Badge>
							))
						) : (
							<Text size="sm" c="dimmed">
								No published app uses it yet.
							</Text>
						)}
					</Group>
					{a.forks.length > 0 && (
						<>
							<Text fw={600} mt="sm">
								Copies
							</Text>
							<Group gap={4}>
								{a.forks.map((f) => (
									<Badge
										key={f}
										variant="outline"
										tt="none"
										component={Link}
										to={assetPath(ws, f)}
										style={{ cursor: 'pointer' }}
									>
										{label(f)}
									</Badge>
								))}
							</Group>
						</>
					)}
				</Stack>
			</Paper>

			<Paper withBorder>
				<Table verticalSpacing="sm">
					<Table.Thead>
						<Table.Tr>
							<Table.Th colSpan={2}>Changes</Table.Th>
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{a.versions.map((v, i) => {
							// The oldest version is the one sharing created: not an update of anything.
							const first = i === a.versions.length - 1;
							return (
								<Table.Tr key={v.publishedAt}>
									<Table.Td w={170}>
										<Badge
											variant="light"
											tt="none"
											color={first ? 'gray' : v.words === 'Breaking update' ? 'orange' : 'blue'}
										>
											{first ? 'First version' : v.words}
										</Badge>
									</Table.Td>
									<Table.Td>
										<Text size="sm">{v.items.map((i) => i.reason).join('; ') || '—'}</Text>
										<Text size="xs" c="dimmed">
											{relativeTime(v.publishedAt)}
										</Text>
									</Table.Td>
								</Table.Tr>
							);
						})}
					</Table.Tbody>
				</Table>
			</Paper>

			<UnshareAssetModal
				ws={ws}
				asset={a.asset}
				title={title}
				opened={unshareOpened}
				onClose={unshareModal.close}
				onDone={() => {
					refresh();
					navigate(`/w/${ws}/workspace/library`);
				}}
			/>
		</Stack>
	);
}

/** Choose the editors of a building block, or hand it to someone else. */
function ChooseEditors({ ws, detail, onDone }: { ws: string; detail: AssetDetail; onDone: () => void }) {
	const [opened, modal] = useDisclosure();
	const [editors, setEditors] = useState<string[]>([]);
	const [owner, setOwner] = useState<string | null>(null);
	const members = useQuery({
		queryKey: [`draft:${ws}`, 'members'],
		queryFn: () => api.get<{ items: Member[] }>(`/api/admin/v1/w/${ws}/members`),
		enabled: opened,
	});
	const builders = (members.data?.items ?? [])
		.filter((m) => ['owner', 'admin', 'builder'].includes(m.role))
		.map((m) => ({ value: m.id, label: m.displayName }));
	const open = () => {
		setEditors(detail.editors.map((e) => e.member));
		setOwner(detail.owner);
		modal.open();
	};
	const save = useMutation({
		mutationFn: () =>
			api.put(`/api/admin/v1/w/${ws}/assets/${encodeURIComponent(detail.asset)}/people`, {
				editors,
				...(owner && owner !== detail.owner ? { owner } : {}),
			}),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: 'Saved.' });
			modal.close();
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't save", message: problemLines(e).join(' ') }),
	});
	return (
		<>
			<Button size="xs" variant="default" onClick={open}>
				Choose editors
			</Button>
			<Modal opened={opened} onClose={modal.close} title="Who looks after it?">
				<Stack>
					<Select label="Owner" data={builders} value={owner} onChange={setOwner} allowDeselect={false} />
					<MultiSelect
						label="Editors"
						description="Only people who can build apps are listed."
						data={builders.filter((b) => b.value !== owner)}
						value={editors.filter((e) => e !== owner)}
						onChange={setEditors}
						searchable
					/>
					<Group justify="flex-end">
						<Button variant="default" onClick={modal.close}>
							Cancel
						</Button>
						<Button loading={save.isPending} onClick={() => save.mutate()}>
							Save
						</Button>
					</Group>
				</Stack>
			</Modal>
		</>
	);
}

/** Publish the building block's changes, after showing what happens to each app that uses it (§8.11). */
function PublishAsset({ ws, asset, title, onDone }: { ws: string; asset: string; title: string; onDone: () => void }) {
	const [opened, modal] = useDisclosure();
	const base = `/api/admin/v1/w/${ws}/assets/${encodeURIComponent(asset)}`;
	const preview = useQuery({
		queryKey: [`draft:${ws}`, 'asset-preview', asset],
		queryFn: () =>
			api.get<{ words?: string; items?: { reason: string }[]; dependents: { appName: string; summary: string }[] }>(
				`${base}/preview`,
			),
		enabled: opened,
	});
	const publish = useMutation({
		mutationFn: () => api.post(`${base}/publish`, {}),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: `${title} is published. Apps using it update or get a notice.` });
			modal.close();
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't publish", message: problemLines(e).join(' ') }),
	});
	return (
		<>
			<Button leftSection={<IconCloudUpload size={14} />} onClick={modal.open}>
				Publish changes
			</Button>
			<Modal opened={opened} onClose={modal.close} title={`Publish ${title}`}>
				{preview.isPending ? (
					<Loader />
				) : (
					<Stack>
						{preview.data?.words && (
							<Text size="sm">
								This is {/^[AEIOU]/i.test(preview.data.words) ? 'an' : 'a'} <b>{preview.data.words.toLowerCase()}</b>
								{preview.data.items?.length ? `: ${preview.data.items.map((i) => i.reason).join('; ')}.` : '.'}
							</Text>
						)}
						{preview.data?.dependents.length ? (
							<List size="sm">
								{preview.data.dependents.map((i) => (
									<List.Item key={i.appName}>{i.summary}</List.Item>
								))}
							</List>
						) : (
							<Text size="sm" c="dimmed">
								No published app uses it yet.
							</Text>
						)}
						<Text size="xs" c="dimmed">
							Publishing never waits for other apps: each keeps working, and updates or gets a notice.
						</Text>
						<Group justify="flex-end">
							<Button variant="default" onClick={modal.close}>
								Cancel
							</Button>
							<Button loading={publish.isPending} onClick={() => publish.mutate()}>
								Publish
							</Button>
						</Group>
					</Stack>
				)}
			</Modal>
		</>
	);
}

/** Retire a building block: new apps can't add it; apps that use it keep working and are told. */
function RetireAsset({
	ws,
	detail,
	title,
	onDone,
}: {
	ws: string;
	detail: AssetDetail;
	title: string;
	onDone: () => void;
}) {
	const [opened, modal] = useDisclosure();
	const label = useAssetLabel();
	const [replacement, setReplacement] = useState<string | null>(null);
	const [note, setNote] = useState('');
	const others = useQuery({
		queryKey: [`draft:${ws}`, 'assets', false],
		queryFn: () => api.get<{ items: LibraryItem[] }>(`/api/admin/v1/w/${ws}/assets`),
		enabled: opened,
	});
	const retire = useMutation({
		mutationFn: () =>
			api.post<{ notified: string[] }>(`/api/admin/v1/w/${ws}/assets/${encodeURIComponent(detail.asset)}/deprecate`, {
				replacement: replacement ?? undefined,
				note: note.trim() || undefined,
			}),
		onSuccess: (r) => {
			notifications.show({
				color: 'teal',
				message: r.notified.length
					? `${title} is retired. ${r.notified.length} app${r.notified.length > 1 ? 's' : ''} using it ${r.notified.length > 1 ? 'were' : 'was'} told.`
					: `${title} is retired.`,
			});
			modal.close();
			onDone();
		},
		onError: (e) =>
			notifications.show({ color: 'red', title: "Couldn't retire it", message: problemLines(e).join(' ') }),
	});
	const choices = (others.data?.items ?? [])
		.filter((o) => o.kind === detail.kind && o.asset !== detail.asset)
		.map((o) => ({ value: o.asset, label: o.kind === 'recordType' ? label(o.asset) : o.label }));
	return (
		<>
			<Button variant="default" color="gray" leftSection={<IconArchive size={14} />} onClick={modal.open}>
				Retire
			</Button>
			<Modal opened={opened} onClose={modal.close} title={`Retire ${title}?`}>
				<Stack>
					<Text size="sm">
						It leaves the Library, so new apps can't add it.{' '}
						{detail.usedBy.length
							? `${detail.usedBy.map((u) => u.appName).join(', ')} keep${detail.usedBy.length > 1 ? '' : 's'} working as ${detail.usedBy.length > 1 ? 'they are' : 'it is'} and get${detail.usedBy.length > 1 ? '' : 's'} a notice.`
							: 'No published app uses it.'}
					</Text>
					<Select
						label="What should apps use instead?"
						placeholder="Nothing yet"
						clearable
						data={choices}
						value={replacement}
						onChange={setReplacement}
					/>
					<Textarea label="Note (optional)" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
					<Group justify="flex-end">
						<Button variant="default" onClick={modal.close}>
							Cancel
						</Button>
						<Button color="red" loading={retire.isPending} onClick={() => retire.mutate()}>
							Retire
						</Button>
					</Group>
				</Stack>
			</Modal>
		</>
	);
}
