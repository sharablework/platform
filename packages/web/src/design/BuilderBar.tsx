/**
 * The builder's bar over an app's preview (§7.8): Sharable's, not the app's. It shows an inline-editable app name,
 * then the building tools in one place: App settings, Edit, Inspect, Share, Publish, App options and Workspace. It sits
 * on Sharable's canvas above the card the app is shown in, on the build page beside the chat and on the preview page
 * on its own, so what is the app (the card) and what is building it (around the card) never mix.
 *
 * On the build page the preview is in a frame: it tells the page its state, and the page sends back what the builder
 * chose (`PreviewCommand`).
 */
import { ActionIcon, Button, Group, Switch, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAdjustments, IconSettings } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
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
	| { kind: 'rename'; name: string };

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
}: {
	ws: string;
	app: string;
	state: PreviewState;
	onCommand: (c: PreviewCommand) => void;
	onAskAi?: (prompt: string) => void;
}) {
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

	return (
		<Group
			role="toolbar"
			aria-label="Preview"
			justify="space-between"
			wrap="nowrap"
			gap="sm"
			h={60}
			style={{ flex: 1, minWidth: 0 }}
		>
			<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
				{state.canDesign && editingName ? (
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
							onClick={() => {
								setDraftName(displayName);
								setEditingName(true);
							}}
							style={{
								minWidth: 0,
								borderRadius: 6,
								padding: '4px 8px',
								marginLeft: -8,
								cursor: 'text',
							}}
							className="hover:bg-black/5 dark:hover:bg-white/10"
						>
							<Text fw={600} truncate>
								{displayName}
							</Text>
						</UnstyledButton>
					</Tooltip>
				) : (
					<Text fw={600} truncate>
						{displayName}
					</Text>
				)}
			</Group>
			<Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
				{state.designing && (
					<Tooltip label="The app's look, menu, roles and checks">
						<Button
							variant={state.panelOpen ? 'light' : 'subtle'}
							color={state.panelOpen ? undefined : 'gray'}
							size="sm"
							aria-pressed={state.panelOpen}
							leftSection={<IconAdjustments size={16} />}
							onClick={() => onCommand({ kind: 'panel', open: !state.panelOpen })}
						>
							App settings
						</Button>
					</Tooltip>
				)}
				{state.canDesign && (
					<>
						<Switch
							checked={state.designing}
							onChange={(e) => onCommand({ kind: 'designing', on: e.currentTarget.checked })}
							label="Edit"
							aria-label="Edit the app"
							px={6}
						/>
						<Tooltip label="Explore the 3D machinery and data flow under the live app">
							<Switch
								checked={state.inspecting}
								color="cyan"
								onChange={(e) => onCommand({ kind: 'inspecting', on: e.currentTarget.checked })}
								label="Inspect"
								aria-label="Inspect the app"
								px={6}
							/>
						</Tooltip>
					</>
				)}
				{state.canBuild && (
					<>
						<AppManageControls ws={ws} app={app} onAskAi={onAskAi} />
						<Tooltip label="Workspace">
							<ActionIcon
								variant="subtle"
								color="gray"
								size="lg"
								component={Link}
								to={`/w/${ws}/workspace`}
								aria-label="Workspace"
							>
								<IconSettings size={17} />
							</ActionIcon>
						</Tooltip>
					</>
				)}
			</Group>
		</Group>
	);
}
