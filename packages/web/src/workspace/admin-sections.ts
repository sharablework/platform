/**
 * Single source of truth for Admin area sections shared between the left sidebar (`Workspace.tsx`) and the Admin
 * Overview directory (`AdminOverviewPage.tsx`).
 *
 * Workspace-scoped sections appear for workspace admins. Cross-domain platform operations sections
 * (`platformAdminOnly: true`) appear only for platform-level administrators (`SHARABLE_OPERATOR_EMAILS`).
 */
import {
	IconActivity,
	IconArrowsShuffle,
	IconBooks,
	IconCreditCard,
	IconKey,
	IconLock,
	IconMail,
	IconMap2,
	IconPalette,
	IconPlugConnected,
	IconShieldLock,
	IconTable,
	IconTableShare,
	IconUserShield,
	IconUsers,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';
import { WORDS } from '../words.ts';

export interface AdminSectionItem {
	slug: string;
	label: string;
	description: string;
	icon: ComponentType<{ size?: number; stroke?: number; style?: React.CSSProperties }>;
	matches?: (rel: string) => boolean;
}

export interface AdminSectionGroup {
	title: string;
	description?: string;
	platformAdminOnly?: boolean;
	items: AdminSectionItem[];
}

export const ADMIN_SECTION_GROUPS: AdminSectionGroup[] = [
	{
		title: 'Data & building blocks',
		items: [
			{
				slug: 'tables',
				label: WORDS.table.many,
				description: 'Native, live-connected, and synced tables across your apps.',
				icon: IconTable,
				matches: (rel) => rel === '/tables' || rel.startsWith('/t/') || rel.startsWith('/r/'),
			},
			{
				slug: 'data-flows',
				label: 'Data flows',
				description: 'Derived tables built from other tables, app-owned or shared in the Library.',
				icon: IconArrowsShuffle,
				matches: (rel) => rel.startsWith('/data-flows'),
			},
			{
				slug: 'communications',
				label: 'Communications',
				description: 'Email (Gmail) and meeting transcription (Google Meet) ingestion flows.',
				icon: IconMail,
				matches: (rel) => rel.startsWith('/communications'),
			},
			{
				slug: 'connections',
				label: 'Connections',
				description: 'External systems like Salesforce, Sheets, Airtable, and SQL.',
				icon: IconPlugConnected,
				matches: (rel) => rel.startsWith('/connections') || rel.startsWith('/admin-requests'),
			},
			{
				slug: 'library',
				label: 'Library',
				description: 'Reusable tables, data types, and data flows shared across multiple apps.',
				icon: IconBooks,
			},
			{
				slug: 'shared-tables',
				label: 'Shared tables',
				description: 'Tables shared between this workspace and others.',
				icon: IconTableShare,
			},
		],
	},
	{
		title: 'Workspace & team',
		items: [
			{
				slug: 'appearance',
				label: 'Appearance',
				description: 'Workspace canvas, surround, and visual defaults.',
				icon: IconPalette,
			},
			{
				slug: 'members',
				label: 'Members',
				description: 'Invite people and manage workspace roles.',
				icon: IconUsers,
			},
			{
				slug: 'sign-in',
				label: 'Sign-in',
				description: 'Single sign-on (SSO) and directory provisioning.',
				icon: IconKey,
			},
			{
				slug: 'billing',
				label: 'Billing',
				description: 'Plan tier, 14-day trial, usage limits, invoices, and add-ons.',
				icon: IconCreditCard,
			},
		],
	},
	{
		title: 'Security & governance',
		items: [
			{
				slug: 'secrets',
				label: 'Secrets',
				description: 'Encrypted credentials and API keys for functions and connectors.',
				icon: IconLock,
			},
			{
				slug: 'data-rules',
				label: 'Data rules',
				description: 'Sensitivity classification, masking, and sharing guardrails.',
				icon: IconShieldLock,
			},
			{
				slug: 'data-map',
				label: 'Data map',
				description: 'Where sensitive fields live and how they flow.',
				icon: IconMap2,
			},
			{
				slug: 'privacy',
				label: 'Privacy requests',
				description: 'Data export and erasure requests for individuals.',
				icon: IconUserShield,
			},
		],
	},
	{
		title: 'Platform operations',
		description: 'Cross-domain operational checks and instance-level telemetry controls.',
		platformAdminOnly: true,
		items: [
			{
				slug: 'health',
				label: 'Health & telemetry',
				description: 'Platform API health, limit headroom, friction signals, and outbound telemetry controls.',
				icon: IconActivity,
			},
		],
	},
];

export const WORKSPACE_ADMIN_SECTION_GROUPS: AdminSectionGroup[] = ADMIN_SECTION_GROUPS.filter(
	(group) => !group.platformAdminOnly,
);

export const PLATFORM_OPS_SECTION_GROUPS: AdminSectionGroup[] = ADMIN_SECTION_GROUPS.filter(
	(group) => group.platformAdminOnly,
);

export function visibleAdminSectionGroups(isPlatformAdmin: boolean): AdminSectionGroup[] {
	return ADMIN_SECTION_GROUPS.filter((group) => !group.platformAdminOnly || isPlatformAdmin);
}

export function currentAdminSectionLabel(rel: string): string | null {
	if (rel === '/' || rel === '') return null;
	for (const group of ADMIN_SECTION_GROUPS) {
		for (const item of group.items) {
			if (item.matches ? item.matches(rel) : rel.startsWith(`/${item.slug}`)) return item.label;
		}
	}
	return null;
}
