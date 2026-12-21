/**
 * Design mode's side panel (§7.8): theme and look & feel (opened via Theme in the chat editor or preview bar), plus
 * lists, menu, record pages and forms selected with their Edit handle in Edit mode. A page's blocks are set up on the
 * page itself, in a popover beside each one. Every change saves to the app's unpublished version and shows in the
 * preview at once; publishing makes it live.
 */
import { CloseButton, Group, ScrollArea, Stack, Text } from '@mantine/core';
import { IconAdjustments, IconPalette } from '@tabler/icons-react';
import type { DesignTarget } from '../fields/RuntimeContext.tsx';
import { AppLookPanel, LookPanel, MenuPanel } from './AppPanels.tsx';
import { FieldPanel } from './FieldPanel.tsx';
import { LayoutPanel } from './LayoutPanel.tsx';
import { ListPanel } from './ListPanel.tsx';
import { BlockPanel, PagePanel } from './PagePanels.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { RulesPanel } from './RulesPanel.tsx';

export function DesignPanel({
	ws,
	app,
	target,
	onClose,
	onPreviewAs,
}: {
	ws: string;
	app: string;
	target?: DesignTarget;
	onClose: () => void;
	onPreviewAs: (as: string) => void;
}) {
	const isLook = !target || target.kind === 'look';
	return (
		<Stack h="100%" gap={0}>
			<Group
				justify="space-between"
				align="center"
				h={56}
				px="sm"
				style={{ flex: 'none', borderBottom: '1px solid var(--mantine-color-default-border)' }}
			>
				<Group gap={6}>
					{isLook ? <IconPalette size={16} /> : <IconAdjustments size={16} />}
					<Text fw={600}>{isLook ? 'Theme' : 'Edit'}</Text>
				</Group>
				<CloseButton onClick={onClose} aria-label="Close the panel" />
			</Group>
			<ScrollArea style={{ flex: 1 }} p="sm">
				{isLook && <LookPanel ws={ws} app={app} />}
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
