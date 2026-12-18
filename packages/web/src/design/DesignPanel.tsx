/**
 * Design mode's side panel (§7.8): the whole app's settings (look, menu, roles, checks), and lists, record pages and
 * forms selected with their Edit handle. A page's blocks are set up on the page itself, in a popover beside each one.
 * Every change saves to the app's unpublished version and shows in the preview at once; publishing makes it live.
 */
import { Anchor, Button, CloseButton, Group, ScrollArea, Stack, Text } from '@mantine/core';
import {
	IconAdjustments,
	IconChecklist,
	IconLayoutDashboard,
	IconListDetails,
	IconMenu2,
	IconPalette,
	IconPencil,
	IconUsers,
} from '@tabler/icons-react';
import { type DesignTarget, useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { AppLookPanel, LookPanel, MenuPanel } from './AppPanels.tsx';
import { FieldPanel } from './FieldPanel.tsx';
import { LayoutPanel } from './LayoutPanel.tsx';
import { ListPanel } from './ListPanel.tsx';
import { BlockPanel, NewPageButton, PagePanel } from './PagePanels.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { RulesPanel } from './RulesPanel.tsx';

export function DesignPanel({
	ws,
	app,
	target,
	onSelect,
	onClose,
	onPreviewAs,
	workspaceUrl,
}: {
	ws: string;
	app: string;
	target?: DesignTarget;
	onSelect: (t: DesignTarget | undefined) => void;
	onClose: () => void;
	onPreviewAs: (as: string) => void;
	workspaceUrl: string;
}) {
	const env = useRuntimeEnv();
	const lists = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'list');
	const recordTypes = Object.values(env.runtime.recordTypes);
	const pages = Object.values(env.runtime.pages);
	return (
		<Stack h="100%" gap={0}>
			<Group justify="space-between" p="sm" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
				<Group gap={6}>
					<IconAdjustments size={16} />
					<Text fw={600}>App settings</Text>
				</Group>
				<Group gap={4}>
					{target && (
						<Button size="compact-xs" variant="subtle" onClick={() => onSelect(undefined)}>
							All settings
						</Button>
					)}
					<CloseButton onClick={onClose} aria-label="Close the panel" />
				</Group>
			</Group>
			<ScrollArea style={{ flex: 1 }} p="sm">
				{!target && (
					<Stack gap="md">
						<Text size="sm" c="dimmed">
							On a page, hover a block to drag it by its grip, widen it from its corner, or open its settings with the
							gear. Click <b>Edit</b> on a list, record page or form to change it here. Changes show straight away in
							this preview; people using the app see them when you publish.
						</Text>
						<Stack gap={4}>
							<Button
								variant="light"
								justify="start"
								leftSection={<IconPalette size={16} />}
								onClick={() => onSelect({ kind: 'look' })}
							>
								Look and feel
							</Button>
							<Button
								variant="light"
								justify="start"
								leftSection={<IconPencil size={16} />}
								onClick={() => onSelect({ kind: 'app' })}
							>
								Name and description
							</Button>
							<Button
								variant="light"
								justify="start"
								leftSection={<IconMenu2 size={16} />}
								onClick={() => onSelect({ kind: 'menu' })}
							>
								Menu
							</Button>
							<Button
								variant="light"
								justify="start"
								leftSection={<IconUsers size={16} />}
								onClick={() => onSelect({ kind: 'roles' })}
							>
								Who can do what
							</Button>
							<NewPageButton ws={ws} app={app} onCreated={(page) => onSelect({ kind: 'page', page })} />
						</Stack>
						{pages.length > 0 && (
							<Stack gap={4}>
								<Text size="sm" fw={500}>
									Pages
								</Text>
								{pages.map((p) => (
									<Button
										key={p.name}
										variant="subtle"
										justify="start"
										size="xs"
										leftSection={<IconLayoutDashboard size={14} />}
										onClick={() => onSelect({ kind: 'page', page: p.name })}
									>
										{p.label}
									</Button>
								))}
							</Stack>
						)}
						{lists.length > 0 && (
							<Stack gap={4}>
								<Text size="sm" fw={500}>
									Lists
								</Text>
								{lists.map(([name, v]) => (
									<Button
										key={name}
										variant="subtle"
										justify="start"
										size="xs"
										leftSection={<IconListDetails size={14} />}
										onClick={() => onSelect({ kind: 'list', view: name })}
									>
										{v.view.label}
									</Button>
								))}
							</Stack>
						)}
						{recordTypes.length > 0 && (
							<Stack gap={4}>
								<Text size="sm" fw={500}>
									Checks before saving
								</Text>
								{recordTypes.map((rt) => (
									<Button
										key={rt.name}
										variant="subtle"
										justify="start"
										size="xs"
										leftSection={<IconChecklist size={14} />}
										onClick={() => onSelect({ kind: 'rules', recordType: rt.name })}
									>
										{rt.pluralLabel}
									</Button>
								))}
							</Stack>
						)}
						<Text size="xs" c="dimmed">
							Tables, their fields and choices are in{' '}
							<Anchor href={workspaceUrl} size="xs">
								Workspace
							</Anchor>
							.
						</Text>
					</Stack>
				)}
				{target?.kind === 'list' && <ListPanel key={target.view} ws={ws} app={app} view={target.view} />}
				{(target?.kind === 'detail' || target?.kind === 'form') && (
					<LayoutPanel
						key={`${target.kind}-${target.recordType}`}
						ws={ws}
						app={app}
						kind={target.kind}
						view={target.view}
						recordType={target.recordType}
					/>
				)}
				{target?.kind === 'field' && (
					<Stack gap="sm">
						<FieldPanel
							key={`${target.recordType}-${target.field}`}
							ws={ws}
							app={app}
							recordType={target.recordType}
							field={target.field}
						/>
					</Stack>
				)}
				{target?.kind === 'menu' && <MenuPanel ws={ws} app={app} />}
				{target?.kind === 'app' && <AppLookPanel ws={ws} app={app} />}
				{target?.kind === 'look' && <LookPanel ws={ws} app={app} />}
				{target?.kind === 'page' && <PagePanel key={target.page} ws={ws} app={app} page={target.page} />}
				{target?.kind === 'block' && (
					<BlockPanel
						key={`${target.page}-${target.row}-${target.cell}`}
						ws={ws}
						app={app}
						page={target.page}
						row={target.row}
						cell={target.cell}
					/>
				)}
				{target?.kind === 'roles' && <RolesPanel ws={ws} app={app} onPreviewAs={onPreviewAs} />}
				{target?.kind === 'rules' && (
					<RulesPanel key={target.recordType} ws={ws} app={app} recordType={target.recordType} />
				)}
			</ScrollArea>
		</Stack>
	);
}
