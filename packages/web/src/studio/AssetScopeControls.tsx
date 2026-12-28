/**
 * Shared ownership badges, creation scope controls, and dependency-validated Unshare modal
 * used consistently across Tables, Data flows, Communications (Emails & Transcriptions), and Library.
 */
import {
	Alert,
	Anchor,
	Badge,
	Button,
	Checkbox,
	Group,
	List,
	Loader,
	Modal,
	Radio,
	Select,
	Stack,
	Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconAlertTriangle, IconAppWindow, IconBooks, IconShareOff } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { problemLines } from './problem.ts';

export type FlowShareMode = 'output' | 'flow' | 'full';
export type FlowUnshareMode = 'private' | 'output' | 'flow';

export interface UnshareBlocker {
	kind: 'app' | 'asset' | 'org';
	ref: string;
	label: string;
	reason: string;
	where?: 'draft' | 'live' | 'both';
}

export interface UnsharePlan {
	asset: string;
	canUnshare: boolean;
	mode?: FlowUnshareMode;
	bundle: string[];
	targetApp: { slug: string; name: string } | null;
	blockers: UnshareBlocker[];
	dependentApps: { slug: string; name: string; where: 'draft' | 'live' | 'both' }[];
}

export interface AppOption {
	id: string;
	slug: string;
	name: string;
}

/** Query all apps in the workspace for ownership selection in Admin creation modals. */
export function useWorkspaceApps(ws: string, enabled = true) {
	return useQuery({
		queryKey: ['apps', ws],
		queryFn: () => api.get<{ items: AppOption[] }>(`/api/w/${ws}/apps`),
		enabled,
	});
}

/** Consistent scope/ownership badge across Tables, Data flows, and Communications. */
export function ScopeBadge({
	ws,
	shared,
	sharedLabel = 'Shared in Library',
	ownerApp,
}: {
	ws: string;
	shared?: boolean;
	sharedLabel?: string;
	ownerApp?: { slug: string; name: string };
}) {
	if (shared) {
		return (
			<Badge size="sm" variant="light" color="teal" leftSection={<IconBooks size={12} />}>
				{sharedLabel}
			</Badge>
		);
	}
	if (ownerApp) {
		return (
			<Badge
				size="sm"
				variant="light"
				color="indigo"
				leftSection={<IconAppWindow size={12} />}
				component={Link}
				to={`/w/${ws}/build?app=${ownerApp.slug}`}
				style={{ cursor: 'pointer' }}
			>
				{ownerApp.name}
			</Badge>
		);
	}
	return (
		<Badge size="sm" variant="light" color="yellow">
			Standalone — not yet shared
		</Badge>
	);
}

/** Reusable ownership & immediate-sharing selector for Admin creation modals. */
export function OwnershipSelector({
	ws,
	ownership,
	onOwnershipChange,
	appSlug,
	onAppSlugChange,
	share,
	onShareChange,
	flowShareMode,
	onFlowShareModeChange,
	showFlowMode = false,
	noun = 'asset',
}: {
	ws: string;
	ownership: 'independent' | 'app';
	onOwnershipChange: (v: 'independent' | 'app') => void;
	appSlug: string | null;
	onAppSlugChange: (v: string | null) => void;
	share: boolean;
	onShareChange: (v: boolean) => void;
	flowShareMode?: FlowShareMode;
	onFlowShareModeChange?: (v: FlowShareMode) => void;
	showFlowMode?: boolean;
	noun?: string;
}) {
	const appsQ = useWorkspaceApps(ws, true);
	const apps = appsQ.data?.items ?? [];

	return (
		<Stack gap="xs">
			<Radio.Group
				label="Where should this live?"
				value={ownership}
				onChange={(v) => onOwnershipChange(v as 'independent' | 'app')}
			>
				<Stack gap={6} mt={6}>
					<Radio
						value="independent"
						label="Independent (workspace-wide)"
						description={`Create this ${noun} on its own so it isn't tied to a single app.`}
					/>
					<Radio
						value="app"
						label="Associate with an app"
						description={`Belongs to one app first; you can share it to the Library later.`}
						disabled={apps.length === 0}
					/>
				</Stack>
			</Radio.Group>

			{ownership === 'app' && (
				<Select
					label="App"
					placeholder="Choose an app"
					value={appSlug}
					onChange={onAppSlugChange}
					data={apps.map((a) => ({ value: a.slug, label: a.name }))}
					searchable
					required
				/>
			)}

			<Checkbox
				label="Share in Library for all future apps"
				description={
					share
						? 'Available in the Library immediately so any app can adopt it.'
						: ownership === 'independent'
							? 'Starts as Standalone — not yet shared. You can share it to the Library any time.'
							: 'Stays private to the chosen app until you share it.'
				}
				checked={share}
				onChange={(e) => onShareChange(e.currentTarget.checked)}
			/>

			{share && showFlowMode && onFlowShareModeChange && (
				<Select
					label="Library sharing scope"
					value={flowShareMode ?? 'flow'}
					onChange={(v) => onFlowShareModeChange((v as FlowShareMode) ?? 'flow')}
					data={[
						{ value: 'flow', label: 'Data flow & output (keeps raw sources private)' },
						{ value: 'full', label: 'Sources, data flow & output (full reusable bundle)' },
						{ value: 'output', label: 'Output table only (keeps flow & sources private)' },
					]}
					allowDeselect={false}
				/>
			)}
		</Stack>
	);
}

/** Dependency-validated modal for unsharing a table, data type, or data flow from the Library. */
export function UnshareAssetModal({
	ws,
	app,
	asset,
	title,
	mode,
	opened,
	onClose,
	onDone,
}: {
	ws: string;
	app?: string;
	asset: string;
	title: string;
	mode?: FlowUnshareMode;
	opened: boolean;
	onClose: () => void;
	onDone?: () => void;
}) {
	const qc = useQueryClient();
	const querySuffix = mode ? `?mode=${encodeURIComponent(mode)}` : '';
	const planQ = useQuery({
		queryKey: [`draft:${ws}`, 'unshare-plan', asset, mode ?? 'private'],
		queryFn: () =>
			api.get<UnsharePlan>(`/api/admin/v1/w/${ws}/assets/${encodeURIComponent(asset)}/unshare-plan${querySuffix}`),
		enabled: opened,
	});

	const unshare = useMutation({
		mutationFn: () =>
			api.post<{ unshared: string[]; targetApp: { slug: string; name: string } | null }>(
				`/api/admin/v1/w/${ws}/assets/${encodeURIComponent(asset)}/unshare`,
				mode ? { mode } : {},
			),
		onSuccess: (res) => {
			const dest = res.targetApp ? `returned privately to ${res.targetApp.name}` : 'moved to standalone';
			notifications.show({
				color: 'teal',
				message:
					mode && mode !== 'private'
						? `Updated sharing scope for "${title}".`
						: `Removed "${title}" from the Library (${dest}).`,
			});
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			if (app) qc.invalidateQueries({ queryKey: ['machine', ws, app] });
			onClose();
			onDone?.();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't unshare", message: problemLines(e).join(' ') }),
	});

	const plan = planQ.data;
	const actionLabel =
		mode === 'flow'
			? 'Keep flow & output shared (unshare sources)'
			: mode === 'output'
				? 'Keep output table only (unshare flow)'
				: 'Unshare from Library';

	return (
		<Modal opened={opened} onClose={onClose} title={`Unshare "${title}"`} centered>
			<Stack gap="md">
				{planQ.isPending ? (
					<Group gap="xs">
						<Loader size="sm" />
						<Text size="sm" c="dimmed">
							Checking dependencies across apps and shared assets…
						</Text>
					</Group>
				) : planQ.error ? (
					<Alert color="red" title="Couldn't check dependencies">
						{problemLines(planQ.error).join(' ')}
					</Alert>
				) : plan && !plan.canUnshare ? (
					<>
						<Alert
							color="red"
							icon={<IconAlertTriangle size={16} />}
							title="Can't unshare while other apps or shared assets depend on it"
						>
							Unsharing would break the following dependencies:
						</Alert>
						<List size="sm" spacing="xs">
							{plan.blockers.map((b) => (
								<List.Item key={`${b.kind}:${b.ref}:${b.reason}`}>
									{b.kind === 'app' ? (
										<>
											<Anchor
												component={Link}
												to={`/w/${ws}/build?app=${b.ref.replace(/^app:/, '')}`}
												onClick={onClose}
											>
												{b.label}
											</Anchor>
											{' — '}
											{b.reason}
										</>
									) : b.kind === 'asset' ? (
										<>
											<Anchor
												component={Link}
												to={`/w/${ws}/workspace/library/${encodeURIComponent(b.ref)}`}
												onClick={onClose}
											>
												{b.label}
											</Anchor>
											{' — '}
											{b.reason}
										</>
									) : (
										b.reason
									)}
								</List.Item>
							))}
						</List>
						<Text size="xs" c="dimmed">
							Remove this asset from those apps first, or{' '}
							<Anchor
								component={Link}
								size="xs"
								to={`/w/${ws}/workspace/library/${encodeURIComponent(asset)}`}
								onClick={onClose}
							>
								retire it in the Library
							</Anchor>{' '}
							so existing apps keep working while new apps can&apos;t add it.
						</Text>
					</>
				) : plan ? (
					<>
						<Text size="sm">
							{mode && mode !== 'private' ? (
								<>
									This narrows &ldquo;{title}&rdquo; so only{' '}
									<strong>{mode === 'flow' ? 'the data flow and output table' : 'the output table'}</strong> remain in
									the Library.
								</>
							) : plan.targetApp ? (
								<>
									This removes &ldquo;{title}&rdquo; from the Library and returns it privately to{' '}
									<strong>{plan.targetApp.name}</strong>. No other app depends on it.
								</>
							) : (
								<>
									This removes &ldquo;{title}&rdquo; from the Library and marks it as{' '}
									<strong>Standalone — not yet shared</strong>. No apps currently use it.
								</>
							)}
						</Text>
						<Text size="xs" c="dimmed">
							You can share it to the Library again at any time.
						</Text>
					</>
				) : null}

				<Group justify="flex-end" gap="xs">
					<Button variant="default" size="xs" onClick={onClose}>
						Cancel
					</Button>
					<Button
						size="xs"
						color="red"
						variant="light"
						leftSection={<IconShareOff size={14} />}
						disabled={!plan?.canUnshare}
						loading={unshare.isPending}
						onClick={() => unshare.mutate()}
					>
						{actionLabel}
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}
