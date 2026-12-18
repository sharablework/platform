/**
 * GitHub sync in the Studio (§8.6): admins connect the Sharable GitHub App (Connections page); an app's builders
 * link it to a repository folder (the app's Files tab). Each publish then writes the app's files there, as a commit
 * or a pull request. Developers' words are fine here: this is under Advanced.
 */
import {
	Alert,
	Anchor,
	Badge,
	Button,
	Code,
	Group,
	Paper,
	Radio,
	SegmentedControl,
	Select,
	SimpleGrid,
	Stack,
	Text,
	TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconBrandGithub } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { problemLines } from './problem.ts';

interface Status {
	available: boolean;
	accounts: { installation: string; account: string }[];
}
interface Link {
	repo: string;
	branch: string;
	folder: string;
	mode: 'push' | 'pr';
	last: { status: string | null; at: string | null; version: number | null; url: string | null; error: string | null };
	import: {
		status: 'imported' | 'unchanged' | 'conflict' | 'failed' | null;
		at: string | null;
		commit: string | null;
		error: string | null;
		pending?: { commit: string; message: string; conflicts: Conflict[] };
	};
}
interface Conflict {
	path: string;
	sharable: string | null;
	github: string | null;
}

/** Files changed on both sides since they last agreed: the person picks one side per file. */
function Conflicts({
	base,
	pending,
	onDone,
}: {
	base: string;
	pending: NonNullable<Link['import']['pending']>;
	onDone: () => void;
}) {
	const [choices, setChoices] = useState<Record<string, 'github' | 'sharable'>>({});
	const resolve = useMutation({
		mutationFn: () => api.post(`${base}/resolve`, { choices }),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: 'The changes from GitHub are in the draft.' });
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});
	return (
		<Alert color="orange" variant="light" p="sm" title="Changed in GitHub and here">
			<Stack gap="sm">
				<Text size="xs">
					“{pending.message.split('\n')[0]}” changed{' '}
					{pending.conflicts.length === 1 ? 'a file' : `${pending.conflicts.length} files`} that were also changed here
					since the last sync. Choose which to keep for each; everything else from GitHub comes in with them.
				</Text>
				{pending.conflicts.map((c) => (
					<Stack key={c.path} gap={4}>
						<Group justify="space-between">
							<Text size="xs" ff="monospace" fw={600}>
								{c.path}
							</Text>
							<SegmentedControl
								size="xs"
								value={choices[c.path] ?? ''}
								onChange={(v) => setChoices((x) => ({ ...x, [c.path]: v as 'github' | 'sharable' }))}
								data={[
									{ value: 'sharable', label: 'Keep this draft’s' },
									{ value: 'github', label: 'Take GitHub’s' },
								]}
							/>
						</Group>
						<SimpleGrid cols={2} spacing="xs">
							<Code block style={{ maxHeight: 220, overflow: 'auto', fontSize: 11 }}>
								{c.sharable ?? '(not here)'}
							</Code>
							<Code block style={{ maxHeight: 220, overflow: 'auto', fontSize: 11 }}>
								{c.github ?? '(deleted in GitHub)'}
							</Code>
						</SimpleGrid>
					</Stack>
				))}
				<Group justify="flex-end">
					<Button
						size="xs"
						disabled={pending.conflicts.some((c) => !choices[c.path])}
						loading={resolve.isPending}
						onClick={() => resolve.mutate()}
					>
						Bring the changes in
					</Button>
				</Group>
			</Stack>
		</Alert>
	);
}

/** Connections page: connect the App (admins). */
export function GitHubConnect({ ws, admin }: { ws: string; admin: boolean }) {
	const q = useQuery({ queryKey: ['github', ws], queryFn: () => api.get<Status>(`/api/admin/v1/w/${ws}/github`) });
	const install = useMutation({
		mutationFn: () =>
			api.post<{ url: string }>(`/api/admin/v1/w/${ws}/github/install`, { returnTo: `/w/${ws}/workspace/connections` }),
		onSuccess: (r) => {
			window.location.href = r.url;
		},
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});
	if (!q.data) return null;
	return (
		<Stack gap="xs">
			<Text fw={600} size="sm">
				Code in GitHub
			</Text>
			{!q.data.available ? (
				<Text size="sm" c="dimmed">
					This Sharable server isn't set up for GitHub yet.
				</Text>
			) : (
				<>
					<Text size="sm" c="dimmed">
						Keep each app's files in your own repository: every publish commits them, or opens a pull request.
					</Text>
					<Group>
						{q.data.accounts.map((a) => (
							<Badge key={a.installation} variant="light" leftSection={<IconBrandGithub size={12} />}>
								{a.account}
							</Badge>
						))}
						{admin && (
							<Button
								size="xs"
								variant="default"
								leftSection={<IconBrandGithub size={14} />}
								loading={install.isPending}
								onClick={() => install.mutate()}
							>
								{q.data.accounts.length ? 'Add repositories' : 'Connect GitHub'}
							</Button>
						)}
					</Group>
				</>
			)}
		</Stack>
	);
}

/** An app's Files tab: link it to a repository folder, and see the last sync. */
export function GitHubLinkPanel({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}/github`;
	const status = useQuery({ queryKey: ['github', ws], queryFn: () => api.get<Status>(`/api/admin/v1/w/${ws}/github`) });
	const link = useQuery({ queryKey: ['github-link', ws, app], queryFn: () => api.get<{ link: Link | null }>(base) });
	const repos = useQuery({
		queryKey: ['github-repos', ws],
		queryFn: () => api.get<{ items: { repo: string; defaultBranch: string }[] }>(`/api/admin/v1/w/${ws}/github/repos`),
		enabled: Boolean(status.data?.accounts.length),
	});
	const [editing, setEditing] = useState(false);
	const [repo, setRepo] = useState<string | null>(null);
	const [branch, setBranch] = useState('');
	const [folder, setFolder] = useState(`apps/${app}`);
	const [mode, setMode] = useState<'push' | 'pr'>('push');
	const current = link.data?.link;
	useEffect(() => {
		if (current) {
			setRepo(current.repo);
			setBranch(current.branch);
			setFolder(current.folder);
			setMode(current.mode);
		}
	}, [current]);
	const refresh = () => qc.invalidateQueries({ queryKey: ['github-link', ws, app] });
	const onError = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const save = useMutation({
		mutationFn: () => api.put(base, { repo, branch, folder, mode }),
		onSuccess: () => {
			setEditing(false);
			refresh();
			notifications.show({ color: 'teal', message: 'Linked. The next publish writes the app’s files there.' });
		},
		onError,
	});
	const sync = useMutation({ mutationFn: () => api.post(`${base}/sync`, {}), onSuccess: refresh, onError });
	const check = useMutation({ mutationFn: () => api.post(`${base}/import`, {}), onSuccess: refresh, onError });
	const unlink = useMutation({ mutationFn: () => api.delete(base), onSuccess: refresh, onError });
	if (!status.data?.available || !status.data.accounts.length)
		return (
			<Text size="xs" c="dimmed">
				{status.data?.available
					? 'To keep these files in GitHub, an admin connects GitHub on the Connections page.'
					: ''}
			</Text>
		);
	if (current && !editing)
		return (
			<Paper withBorder p="sm">
				<Group justify="space-between" align="flex-start">
					<Stack gap={2}>
						<Group gap={6}>
							<IconBrandGithub size={16} />
							<Text size="sm" fw={500}>
								{current.repo} · {current.branch} · {current.folder}/
							</Text>
							<Badge size="xs" variant="light">
								{current.mode === 'pr' ? 'Pull request per publish' : 'Commit per publish'}
							</Badge>
						</Group>
						{current.last.status === 'failed' ? (
							<Alert color="red" variant="light" p="xs">
								{current.last.error}
							</Alert>
						) : current.last.at ? (
							<Text size="xs" c="dimmed">
								{current.last.status === 'unchanged' ? 'Already up to date' : 'Written'}{' '}
								{current.last.version ? `(version ${current.last.version}) ` : ''}
								{relativeTime(current.last.at)}
								{current.last.url && (
									<>
										{' · '}
										<Anchor href={current.last.url} target="_blank" size="xs">
											{current.mode === 'pr' ? 'the pull request' : 'the commit'}
										</Anchor>
									</>
								)}
							</Text>
						) : (
							<Text size="xs" c="dimmed">
								Nothing written yet: the next publish writes the files.
							</Text>
						)}
						{current.mode === 'push' && current.import.status === 'failed' && (
							<Alert color="red" variant="light" p="xs">
								{current.import.error}
							</Alert>
						)}
						{current.mode === 'push' && current.import.status !== 'failed' && (
							<Text size="xs" c="dimmed">
								{current.import.status === 'imported' && current.import.at
									? `Changes from GitHub brought into the draft ${relativeTime(current.import.at)}. `
									: ''}
								Edits made in GitHub come into the draft within a few minutes.
							</Text>
						)}
					</Stack>
					<Group gap="xs">
						<Button size="xs" variant="light" loading={sync.isPending} onClick={() => sync.mutate()}>
							Write now
						</Button>
						{current.mode === 'push' && (
							<Button size="xs" variant="light" loading={check.isPending} onClick={() => check.mutate()}>
								Check GitHub now
							</Button>
						)}
						<Button size="xs" variant="default" onClick={() => setEditing(true)}>
							Change
						</Button>
						<Button size="xs" variant="subtle" color="red" loading={unlink.isPending} onClick={() => unlink.mutate()}>
							Unlink
						</Button>
					</Group>
				</Group>
				{current.import.pending && (
					<Stack mt="sm">
						<Conflicts base={base} pending={current.import.pending} onDone={refresh} />
					</Stack>
				)}
			</Paper>
		);
	return (
		<Paper withBorder p="sm">
			<Stack gap="xs">
				<Text size="sm" fw={500}>
					Keep these files in GitHub
				</Text>
				<Group grow align="flex-end">
					<Select
						size="xs"
						label="Repository"
						searchable
						data={(repos.data?.items ?? []).map((r) => r.repo)}
						value={repo}
						onChange={(v) => {
							setRepo(v);
							const r = repos.data?.items.find((x) => x.repo === v);
							if (r && !branch) setBranch(r.defaultBranch);
						}}
					/>
					<TextInput size="xs" label="Branch" value={branch} onChange={(e) => setBranch(e.currentTarget.value)} />
					<TextInput size="xs" label="Folder" value={folder} onChange={(e) => setFolder(e.currentTarget.value)} />
				</Group>
				<Radio.Group size="xs" value={mode} onChange={(v) => setMode(v as 'push' | 'pr')}>
					<Group>
						<Radio value="push" label="Commit to the branch on each publish" />
						<Radio value="pr" label="Open a pull request on each publish" />
					</Group>
				</Radio.Group>
				<Group justify="flex-end">
					{current && (
						<Button size="xs" variant="default" onClick={() => setEditing(false)}>
							Cancel
						</Button>
					)}
					<Button size="xs" disabled={!repo} loading={save.isPending} onClick={() => save.mutate()}>
						Link
					</Button>
				</Group>
			</Stack>
		</Paper>
	);
}
