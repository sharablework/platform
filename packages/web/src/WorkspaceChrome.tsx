/**
 * Shared top-bar chrome used by WorkspaceHome and Workspace so moving between them keeps the exact same
 * inline-editable workspace name and account menu.
 */
import { Avatar, Menu, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { api } from '@sharablework/renderer';
import { IconLogout } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useMe, useSignOut } from './session.tsx';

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

/** Account avatar menu, shared across WorkspaceHome and Workspace. */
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
