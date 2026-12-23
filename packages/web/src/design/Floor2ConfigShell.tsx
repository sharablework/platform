/**
 * Shared visual primitives for Floor 2 (Engine Room) configuration tools:
 * - Distinct type-identity header banners so makers immediately recognize which tool they are in
 *   (Automatic Workflow, Action Button & Screen Flow, Save Gate, Lifecycle & Approvals, Live Calculator,
 *   Access & Privacy Shield).
 * - Progressive disclosure chips (`MoreOptionsRow`) that hide rare / optional settings until clicked.
 * - Vertical flow spine connector (`FlowConnector`) so visual cause-and-effect reads top to bottom.
 */
import { Badge, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import {
	IconBolt,
	IconCalculator,
	IconChevronDown,
	IconClick,
	IconCube,
	IconGitBranch,
	IconHandStop,
	IconPlus,
	IconShieldLock,
	IconWebhook,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';

export type Floor2Archetype =
	| 'workflow'
	| 'action'
	| 'endpoint'
	| 'component'
	| 'rule'
	| 'lifecycle'
	| 'formula'
	| 'access';

export interface Floor2Meta {
	eyebrow: string;
	mantineColor: string;
	accentVar: string;
	icon: ReactNode;
}

export const FLOOR2_META: Record<Floor2Archetype, Floor2Meta> = {
	workflow: {
		eyebrow: 'Automatic Workflow',
		mantineColor: 'cyan',
		accentVar: 'var(--mantine-color-cyan-6)',
		icon: <IconBolt size={18} />,
	},
	action: {
		eyebrow: 'Action Button & Screen Flow',
		mantineColor: 'sharable',
		accentVar: 'var(--mantine-color-sharable-6)',
		icon: <IconClick size={18} />,
	},
	endpoint: {
		eyebrow: 'Web Endpoint',
		mantineColor: 'indigo',
		accentVar: 'var(--mantine-color-indigo-6)',
		icon: <IconWebhook size={18} />,
	},
	component: {
		eyebrow: 'Custom Block',
		mantineColor: 'violet',
		accentVar: 'var(--mantine-color-violet-6)',
		icon: <IconCube size={18} />,
	},
	rule: {
		eyebrow: 'Save Gate · Validation Rules',
		mantineColor: 'red',
		accentVar: 'var(--mantine-color-red-6)',
		icon: <IconHandStop size={18} />,
	},
	lifecycle: {
		eyebrow: 'Lifecycle & Approval Gates',
		mantineColor: 'teal',
		accentVar: 'var(--mantine-color-teal-6)',
		icon: <IconGitBranch size={18} />,
	},
	formula: {
		eyebrow: 'Live Calculator · Formula, Lookup & Rollup',
		mantineColor: 'yellow',
		accentVar: 'var(--mantine-color-yellow-6)',
		icon: <IconCalculator size={18} />,
	},
	access: {
		eyebrow: 'Access & Privacy Shield',
		mantineColor: 'grape',
		accentVar: 'var(--mantine-color-grape-6)',
		icon: <IconShieldLock size={18} />,
	},
};

/**
 * Type-tinted identity banner at the top of every Floor 2 editor.
 * Works cleanly in both light and dark modes via `color-mix` against Mantine's surface tokens.
 */
export function Floor2IdentityBanner({
	archetype,
	title,
	summary,
	eyebrowSuffix,
	badges,
	actions,
}: {
	archetype: Floor2Archetype;
	title: string;
	summary: ReactNode;
	eyebrowSuffix?: string;
	badges?: ReactNode;
	actions?: ReactNode;
}) {
	const meta = FLOOR2_META[archetype];
	return (
		<Paper
			radius="md"
			p="sm"
			style={{
				background: `linear-gradient(135deg, color-mix(in srgb, ${meta.accentVar} 10%, var(--mantine-color-body)) 0%, color-mix(in srgb, ${meta.accentVar} 3%, var(--mantine-color-body)) 100%)`,
				border: `1px solid color-mix(in srgb, ${meta.accentVar} 28%, var(--mantine-color-default-border))`,
			}}
		>
			<Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
				<Group align="flex-start" gap="sm" wrap="nowrap" style={{ flex: 1, minWidth: 220 }}>
					<div
						style={{
							width: 36,
							height: 36,
							borderRadius: 10,
							display: 'grid',
							placeItems: 'center',
							flexShrink: 0,
							background: `color-mix(in srgb, ${meta.accentVar} 18%, var(--mantine-color-body))`,
							color: `var(--mantine-color-${meta.mantineColor}-light-color)`,
							border: `1px solid color-mix(in srgb, ${meta.accentVar} 30%, transparent)`,
						}}
					>
						{meta.icon}
					</div>
					<Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
						<Group gap={6} wrap="wrap" align="center">
							<Text
								size="xs"
								fw={700}
								tt="uppercase"
								style={{
									letterSpacing: '0.05em',
									color: `var(--mantine-color-${meta.mantineColor}-light-color)`,
								}}
							>
								{meta.eyebrow}
								{eyebrowSuffix ? ` · ${eyebrowSuffix}` : ''}
							</Text>
							{badges}
						</Group>
						<Title order={4} lh={1.25}>
							{title}
						</Title>
						<Text size="xs" c="dimmed" lh={1.45}>
							{summary}
						</Text>
					</Stack>
				</Group>
				{actions && (
					<Group gap="xs" wrap="wrap" style={{ flexShrink: 0 }}>
						{actions}
					</Group>
				)}
			</Group>
		</Paper>
	);
}

/**
 * Lightweight `+ Option` chip strip for 80/20 progressive disclosure.
 * Optional settings stay collapsed as compact pills until clicked (or auto-active when already configured).
 */
export interface OptionalChipItem {
	key: string;
	label: string;
	active?: boolean;
	open: boolean;
	onToggle: () => void;
}

export function MoreOptionsRow({ items }: { items: OptionalChipItem[] }) {
	if (items.length === 0) return null;
	return (
		<Group gap={6} wrap="wrap" pt={8} mt={4} style={{ borderTop: '1px dashed var(--mantine-color-default-border)' }}>
			{items.map((item) => (
				<Button
					key={item.key}
					size="compact-xs"
					radius="xl"
					variant={item.active || item.open ? 'light' : 'subtle'}
					color={item.active ? 'sharable' : 'gray'}
					leftSection={item.open ? <IconChevronDown size={12} /> : <IconPlus size={12} />}
					onClick={(e) => {
						e.stopPropagation();
						item.onToggle();
					}}
					style={{
						border:
							item.active || item.open
								? '1px solid var(--mantine-color-sharable-3)'
								: '1px dashed var(--mantine-color-default-border)',
						fontWeight: 500,
					}}
				>
					{item.label}
				</Button>
			))}
		</Group>
	);
}

/**
 * Visual vertical connector between sequential steps on a Floor 2 workflow spine.
 */
export function FlowConnector({ label }: { label?: string }) {
	return (
		<div
			style={{
				display: 'flex',
				flexDirection: 'column',
				alignItems: 'center',
				justifyContent: 'center',
				position: 'relative',
				height: label ? 26 : 18,
				userSelect: 'none',
			}}
			aria-hidden
		>
			<div
				style={{
					width: 2,
					flex: 1,
					background: 'var(--mantine-color-default-border)',
				}}
			/>
			{label ? (
				<Badge size="xs" variant="light" color="gray" style={{ position: 'absolute', fontSize: 10, fontWeight: 600 }}>
					{label}
				</Badge>
			) : (
				<span
					style={{
						fontSize: 10,
						lineHeight: 1,
						color: 'var(--mantine-color-dimmed)',
						marginTop: -4,
					}}
				>
					▾
				</span>
			)}
		</div>
	);
}
