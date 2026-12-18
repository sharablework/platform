/**
 * Shared top-bar chrome used across WorkspaceHome, BuildPage, Admin (Workspace), MigratePage, and standalone preview
 * so moving between screens keeps the exact same clickable Sharable logo, top-level navigation (Workspace, Admin,
 * Notifications, Account), and inline-editable workspace name.
 */
import {
	ActionIcon,
	Avatar,
	Button,
	Divider,
	Group,
	Menu,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import { IconLayoutGrid, IconLogout, IconSettings } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { SchemeLogo } from './brand/Logo.tsx';
import { NotificationsBell } from './NotificationsBell.tsx';
import { useMe, useSignOut } from './session.tsx';

/** Sharable logo in workspace top bars: clicking it always returns to the workspace home. */
export function WorkspaceLogoLink({ ws }: { ws: string }) {
	return (
		<Tooltip label="Workspace" openDelay={400}>
			<Link to={`/w/${ws}`} aria-label="Sharable" className="sharable-logo-link">
				<SchemeLogo layout="inline" height={24} />
			</Link>
		</Tooltip>
	);
}

/**
 * Consistent top-right navigation across all screens: Workspace, Admin (for builders), notifications,
 * and account menu. `compact` renders icon buttons with a subtle leading divider for toolbars like BuilderBar.
 */
export function WorkspaceNav({
	ws,
	active,
	builder = true,
	compact = false,
}: {
	ws: string;
	active?: 'workspace' | 'admin';
	builder?: boolean;
	compact?: boolean;
}) {
	if (compact) {
		return (
			<Group gap={6} wrap="nowrap" style={{ flex: 'none' }}>
				<Divider orientation="vertical" my="sm" />
				<Tooltip label="Workspace">
					<ActionIcon
						variant={active === 'workspace' ? 'light' : 'subtle'}
						color={active === 'workspace' ? undefined : 'gray'}
						size="lg"
						component={Link}
						to={`/w/${ws}`}
						aria-label="Workspace"
						aria-current={active === 'workspace' ? 'page' : undefined}
					>
						<IconLayoutGrid size={17} />
					</ActionIcon>
				</Tooltip>
				{builder && (
					<Tooltip label="Admin">
						<ActionIcon
							variant={active === 'admin' ? 'light' : 'subtle'}
							color={active === 'admin' ? undefined : 'gray'}
							size="lg"
							component={Link}
							to={`/w/${ws}/workspace`}
							aria-label="Admin"
							aria-current={active === 'admin' ? 'page' : undefined}
						>
							<IconSettings size={17} />
						</ActionIcon>
					</Tooltip>
				)}
				<NotificationsBell ws={ws} />
				<AccountMenu />
			</Group>
		);
	}

	return (
		<Group gap="xs" wrap="nowrap" style={{ flex: 'none' }}>
			{builder && (
				<>
					<Button
						component={Link}
						to={`/w/${ws}`}
						leftSection={<IconLayoutGrid size={16} />}
						variant={active === 'workspace' ? 'light' : 'subtle'}
						color={active === 'workspace' ? undefined : 'gray'}
						size="sm"
						aria-current={active === 'workspace' ? 'page' : undefined}
					>
						Workspace
					</Button>
					<Button
						component={Link}
						to={`/w/${ws}/workspace`}
						leftSection={<IconSettings size={16} />}
						variant={active === 'admin' ? 'light' : 'subtle'}
						color={active === 'admin' ? undefined : 'gray'}
						size="sm"
						aria-current={active === 'admin' ? 'page' : undefined}
					>
						Admin
					</Button>
				</>
			)}
			<NotificationsBell ws={ws} />
			<AccountMenu />
		</Group>
	);
}

/** Inline-editable workspace name, matching BuilderBar's inline project name. */
export function EditableWorkspaceName({ ws, name, canEdit }: { ws: string; name: string; canEdit: boolean }) {
	const qc = useQueryClient();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(name);
	const [optimistic, setOptimistic] = useState<string | undefined>();
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		setOptimistic(undefined);
		if (!editing) setDraft(name);
	}, [name, editing]);

	useEffect(() => {
		if (!editing) return;
		inputRef.current?.focus();
		inputRef.current?.select();
	}, [editing]);

	const displayName = optimistic ?? name;

	const commit = () => {
		const trimmed = draft.trim();
		setEditing(false);
		if (!trimmed || trimmed === name) {
			setDraft(name);
			return;
		}
		setOptimistic(trimmed);
		void api
			.patch<{ name: string }>(`/api/admin/v1/w/${ws}/settings`, { name: trimmed })
			.then(() => qc.invalidateQueries({ queryKey: ['me'] }))
			.catch(() => {
				setOptimistic(undefined);
				setDraft(name);
			});
	};

	const cancel = () => {
		setEditing(false);
		setDraft(name);
	};

	if (canEdit && editing) {
		return (
			<TextInput
				ref={inputRef}
				size="sm"
				aria-label="Workspace name"
				value={draft}
				onChange={(e) => setDraft(e.currentTarget.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						commit();
					} else if (e.key === 'Escape') {
						e.preventDefault();
						cancel();
					}
				}}
				styles={{
					input: {
						fontWeight: 600,
						minWidth: 160,
						maxWidth: 320,
						height: 32,
						minHeight: 32,
					},
				}}
			/>
		);
	}

	if (canEdit) {
		return (
			<Tooltip label="Click to rename workspace" openDelay={350}>
				<UnstyledButton
					type="button"
					aria-label={`Rename workspace ${displayName}`}
					className="sharable-inline-name"
					onClick={() => {
						setDraft(displayName);
						setEditing(true);
					}}
				>
					<Text fw={600} truncate>
						{displayName}
					</Text>
				</UnstyledButton>
			</Tooltip>
		);
	}

	return (
		<Text fw={600} truncate>
			{displayName}
		</Text>
	);
}

/** Account avatar menu, shared across all workspace screens. */
export function AccountMenu() {
	const me = useMe();
	const signOut = useSignOut();
	return (
		<Menu position="bottom-end">
			<Menu.Target>
				<UnstyledButton aria-label="Account" style={{ display: 'flex', borderRadius: 999 }}>
					<Avatar name={me.data?.user.name} color="initials" size={32} />
				</UnstyledButton>
			</Menu.Target>
			<Menu.Dropdown>
				<Menu.Label>{me.data?.user.email}</Menu.Label>
				<Menu.Item leftSection={<IconLogout size={14} />} onClick={signOut}>
					Sign out
				</Menu.Item>
			</Menu.Dropdown>
		</Menu>
	);
}
