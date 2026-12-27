/**
 * The builder's bar over an app's preview (§7.8): Sharable's, not the app's. It shows an inline-editable app name,
 * then the building tools in one place: View / Edit / Inspect, Collaborate, Publish, Advanced, and Workspace nav. It
 * sits on Sharable's canvas above the card the app is shown in, on the build page beside the chat and on the preview
 * page on its own, so what is the app (the card) and what is building it (around the card) never mix.
 *
 * On the build page the preview is in a frame: it tells the page its state, and the page sends back what the builder
 * chose (`PreviewCommand`).
 */
import {
	Button,
	Center,
	Divider,
	Group,
	SegmentedControl,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
	VisuallyHidden,
} from '@mantine/core';
import { IconEye, IconPalette, IconPencil, IconRadar } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useMe } from '../session.tsx';
import { TopBreadcrumb, WorkspaceNav } from '../WorkspaceChrome.tsx';
import { AppManageControls } from './AppManageControls.tsx';

/** What the bar shows, from the preview. */
export interface PreviewState {
	appLabel: string;
	/** Sandbox or real data. */
	environment?: string;
	canDesign: boolean;
	canBuild: boolean;
	designing: boolean;
	inspecting: boolean;
	panelOpen: boolean;
	/** True when the side panel is open to Theme / Look & feel. */
	themeOpen?: boolean;
	/** `role:<name>` or `member:<id>`, and who that is in words. */
	previewAs?: string;
	previewAsLabel?: string;
	roles: { name: string; label: string }[];
	members: { id: string; displayName: string }[];
}

/** What the builder chose in the bar, for the preview. */
export type PreviewCommand =
	| { kind: 'designing'; on: boolean }
	| { kind: 'inspecting'; on: boolean }
	| { kind: 'navigate'; ref: string }
	| { kind: 'panel'; open: boolean }
	| { kind: 'previewAs'; as?: string }
	| { kind: 'refresh' }
	| { kind: 'rename'; name: string }
	| { kind: 'scroll'; dx: number; dy: number };

/** Messages between the build page and the preview in its frame (same origin only). */
export const PREVIEW_STATE = 'sharable:preview-state';
export const PREVIEW_COMMAND = 'sharable:preview-command';
export const PREVIEW_INSPECT = 'sharable:preview-inspect';
export const PREVIEW_TRAIL = 'sharable:preview-trail';
export const PREVIEW_SCREEN = 'sharable:preview-screen';

export function BuilderBar({
	ws,
	app,
	state,
	onCommand,
	onAskAi,
	showTheme = false,
}: {
	ws: string;
	app: string;
	state: PreviewState;
	onCommand: (c: PreviewCommand) => void;
	onAskAi?: (prompt: string) => void;
	/** Standalone preview has no chat editor, so it keeps a Theme button in the bar. */
	showTheme?: boolean;
}) {
	const me = useMe();
	const location = useLocation();
	const workspaceName = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws)?.name ?? ws;
	const [editingName, setEditingName] = useState(false);
	const [draftName, setDraftName] = useState(state.appLabel);
	const [optimisticName, setOptimisticName] = useState<string | undefined>();
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		setOptimisticName(undefined);
		if (!editingName) setDraftName(state.appLabel);
	}, [state.appLabel, editingName]);

	useEffect(() => {
		if (!editingName) return;
		inputRef.current?.focus();
		inputRef.current?.select();
	}, [editingName]);

	const displayName = optimisticName ?? state.appLabel;
	const appOrigin = {
		slug: app,
		name: displayName,
		href: `${location.pathname}${location.search}`,
	};

	const commitName = () => {
		const trimmed = draftName.trim();
		setEditingName(false);
		if (!trimmed || trimmed === state.appLabel) {
			setDraftName(state.appLabel);
			return;
		}
		setOptimisticName(trimmed);
		onCommand({ kind: 'rename', name: trimmed });
	};

	const cancelName = () => {
		setEditingName(false);
		setDraftName(state.appLabel);
	};

	const mode = state.inspecting ? 'inspect' : state.designing ? 'edit' : 'view';
	const setMode = (next: string) => {
		if (next === 'edit') onCommand({ kind: 'designing', on: true });
		else if (next === 'inspect') onCommand({ kind: 'inspecting', on: true });
		else {
			if (state.designing) onCommand({ kind: 'designing', on: false });
			if (state.inspecting) onCommand({ kind: 'inspecting', on: false });
		}
	};

	const appBreadcrumbNode =
		state.canDesign && editingName ? (
			<TextInput
				ref={inputRef}
				size="sm"
				aria-label="App name"
				value={draftName}
				onChange={(e) => setDraftName(e.currentTarget.value)}
				onBlur={commitName}
				onKeyDown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						commitName();
					} else if (e.key === 'Escape') {
						e.preventDefault();
						cancelName();
					}
				}}
				styles={{
					input: {
						fontWeight: 600,
						minWidth: 160,
						maxWidth: 280,
						height: 32,
						minHeight: 32,
					},
				}}
			/>
		) : state.canDesign ? (
			<Tooltip label="Click to rename app" openDelay={350}>
				<UnstyledButton
					type="button"
					aria-label={`Rename app ${displayName}`}
					className="sharable-inline-name"
					onClick={() => {
						setDraftName(displayName);
						setEditingName(true);
					}}
				>
					<Text size="sm" fw={600} truncate>
						{displayName}
					</Text>
				</UnstyledButton>
			</Tooltip>
		) : (
			<Text size="sm" fw={600} truncate aria-current="page" style={{ padding: '4px 4px' }}>
				{displayName}
			</Text>
		);

	return (
		<Group
			role="toolbar"
			aria-label="Preview"
			justify="space-between"
			wrap="nowrap"
			gap="sm"
			h={60}
			px={4}
			style={{ flex: 1, minWidth: 0 }}
		>
			<TopBreadcrumb
				items={[
					{ label: workspaceName, to: `/w/${ws}` },
					{ key: 'app', node: appBreadcrumbNode },
				]}
			/>
			<Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
				{showTheme && state.canDesign && (
					<Tooltip label="Customize app theme" openDelay={200}>
						<Button
							size="sm"
							variant={state.themeOpen ? 'light' : 'subtle'}
							color={state.themeOpen ? undefined : 'gray'}
							leftSection={<IconPalette size={15} />}
							aria-pressed={Boolean(state.themeOpen)}
							onClick={() => onCommand({ kind: 'panel', open: !state.themeOpen })}
							style={{ border: '1px solid var(--mantine-color-default-border)' }}
						>
							Theme
						</Button>
					</Tooltip>
				)}
				{state.canDesign && (
					<SegmentedControl
						size="sm"
						aria-label="Preview mode"
						value={mode}
						onChange={setMode}
						styles={{
							root: {
								height: 'calc(2.25rem * var(--mantine-scale))',
								alignItems: 'stretch',
								padding: 2,
								border: '1px solid var(--mantine-color-default-border)',
							},
							control: { height: '100%' },
							label: {
								height: '100%',
								display: 'flex',
								alignItems: 'center',
								justifyContent: 'center',
								paddingBlock: 0,
							},
						}}
						data={[
							{
								value: 'view',
								label: (
									<Tooltip label="View" openDelay={200}>
										<Center>
											<IconEye size={16} />
											<VisuallyHidden>View</VisuallyHidden>
										</Center>
									</Tooltip>
								),
							},
							{
								value: 'edit',
								label: (
									<Tooltip label="Edit" openDelay={200}>
										<Center>
											<IconPencil size={16} />
											<VisuallyHidden>Edit</VisuallyHidden>
										</Center>
									</Tooltip>
								),
							},
							{
								value: 'inspect',
								label: (
									<Tooltip label="Inspect" openDelay={200}>
										<Center>
											<IconRadar size={16} />
											<VisuallyHidden>Inspect</VisuallyHidden>
										</Center>
									</Tooltip>
								),
							},
						]}
					/>
				)}
				{state.canBuild && (
					<AppManageControls
						ws={ws}
						app={app}
						onAskAi={onAskAi}
						onNavigatePage={(page) => onCommand({ kind: 'navigate', ref: `page:${page}` })}
						onPreviewAs={(as) => onCommand({ kind: 'previewAs', as })}
						onRefresh={() => onCommand({ kind: 'refresh' })}
					/>
				)}
				<Divider orientation="vertical" my="sm" />
				<WorkspaceNav ws={ws} builder={state.canBuild} appOrigin={appOrigin} />
			</Group>
		</Group>
	);
}
