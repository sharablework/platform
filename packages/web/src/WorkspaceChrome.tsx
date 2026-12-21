/**
 * Shared top-bar chrome used across WorkspaceHome, BuildPage, Admin (Workspace), MigratePage, and standalone preview
 * so moving between screens keeps the exact same clickable Sharable logo, top-left breadcrumb (rooted at Workspace),
 * top-right navigation (Admin, Notifications, Account), and inline-editable workspace name (only on Workspace home).
 */
import {
	Avatar,
	Button,
	Group,
	Menu,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
	useComputedColorScheme,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import { IconChevronRight, IconLogout, IconSettings } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Logo, LogoMark } from './brand/Logo.tsx';
import { useSurroundChrome } from './brand/surround.ts';
import { NotificationsBell } from './NotificationsBell.tsx';
import { type AdminAppOrigin, clearAdminAppOrigin, saveAdminAppOrigin } from './nav-trail.ts';
import { useMe, useSignOut } from './session.tsx';

/** Shared left-sidebar width for Workspace home and Admin so switching between them never shifts the main card. */
export const WORKSPACE_SIDEBAR_WIDTH = 256;

/** Sharable logo in workspace top bars: clicking it always returns to the workspace home. */
export function WorkspaceLogoLink({ ws, markOnly = false }: { ws: string; markOnly?: boolean }) {
	const scheme = useComputedColorScheme('light');
	const surroundChrome = useSurroundChrome();
	const tone = scheme === 'dark' || surroundChrome === 'dark' ? 'dark' : 'light';
	return (
		<Tooltip label="Workspace" openDelay={400}>
			<Link to={`/w/${ws}`} aria-label="Sharable" className="sharable-logo-link">
				{markOnly ? <LogoMark size={24} tone={tone} /> : <Logo layout="inline" height={24} tone={tone} />}
			</Link>
		</Tooltip>
	);
}

export type BreadcrumbItem =
	| { label: string; to: string; onClick?: () => void }
	| { label: string; to?: undefined }
	| { key: string; node: ReactNode };

/**
 * Top-bar breadcrumb rooted at Workspace (`<Workspace>`, `<Workspace> › <App>`, `<Workspace> › Admin`, or
 * `<Workspace> › <App> › Admin`). Ancestors are always clickable links and never inline-editable; the current screen's
 * segment is rendered either as bold plain text or as an inline-editable control (`node`).
 */
export function TopBreadcrumb({ items }: { items: BreadcrumbItem[] }) {
	return (
		<Group component="nav" aria-label="Breadcrumb" gap={4} wrap="nowrap" style={{ minWidth: 0, overflow: 'hidden' }}>
			{items.map((item, i) => {
				const key = 'node' in item ? item.key : `${i}:${item.label}`;
				const isLast = i === items.length - 1;
				return (
					<Fragment key={key}>
						{i > 0 && (
							<IconChevronRight
								size={14}
								stroke={1.75}
								aria-hidden="true"
								style={{ flex: 'none', color: 'var(--mantine-color-dimmed)', opacity: 0.7 }}
							/>
						)}
						{'node' in item ? (
							item.node
						) : item.to ? (
							<Link to={item.to} onClick={item.onClick} className="sharable-breadcrumb-link">
								<Text size="sm" fw={500} truncate>
									{item.label}
								</Text>
							</Link>
						) : (
							<Text
								size="sm"
								fw={600}
								truncate
								aria-current={isLast ? 'page' : undefined}
								style={{ minWidth: 0, padding: '4px 4px' }}
							>
								{item.label}
							</Text>
						)}
					</Fragment>
				);
			})}
		</Group>
	);
}

/**
 * Consistent top-right navigation across all screens: Admin (for builders), notifications, and account menu.
 * Workspace is the root of the top-left breadcrumb (and the clickable Sharable logo).
 */
export function WorkspaceNav({
	ws,
	active,
	builder = true,
	appOrigin,
}: {
	ws: string;
	active?: 'admin';
	builder?: boolean;
	appOrigin?: AdminAppOrigin;
}) {
	const handleAdminClick = () => {
		if (active === 'admin') return;
		if (appOrigin) saveAdminAppOrigin(ws, appOrigin);
		else clearAdminAppOrigin(ws);
	};

	return (
		<Group gap="xs" wrap="nowrap" style={{ flex: 'none' }}>
			{builder && (
				<Button
					component={Link}
					to={`/w/${ws}/workspace`}
					onClick={handleAdminClick}
					leftSection={<IconSettings size={16} />}
					variant={active === 'admin' ? 'light' : 'subtle'}
					color={active === 'admin' ? undefined : 'gray'}
					size="sm"
					aria-current={active === 'admin' ? 'page' : undefined}
					style={{ border: '1px solid var(--mantine-color-default-border)' }}
				>
					Admin
				</Button>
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
					<Text size="sm" fw={600} truncate>
						{displayName}
					</Text>
				</UnstyledButton>
			</Tooltip>
		);
	}

	return (
		<Text size="sm" fw={600} truncate aria-current="page">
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
