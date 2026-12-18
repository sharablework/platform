/**
 * Project card emblems for the workspace home: uses the project's own logo when it has one, otherwise pairs a
 * matched Tabler UI icon (from the app's icon name, title, or description) with the project's accent colour (or one
 * of Sharable's four brand swatches).
 */

import { appBadgeColors, BRAND, contrast, ensureContrast, paletteOf } from '@sharablework/ui/theme';
import {
	IconApps,
	IconBook,
	IconBox,
	IconBriefcase,
	IconBug,
	IconBuilding,
	IconCalendarEvent,
	IconCash,
	IconChartBar,
	IconChecklist,
	IconClipboardList,
	IconClock,
	IconFileText,
	IconFolder,
	IconForms,
	IconHeart,
	IconHome,
	IconInbox,
	IconLayoutDashboard,
	IconMail,
	IconMapPin,
	IconMessageCircle,
	IconPackage,
	IconPhone,
	IconPhoto,
	IconReceipt,
	IconRocket,
	IconSettings,
	IconShieldCheck,
	IconShoppingCart,
	IconSparkles,
	IconStar,
	IconTag,
	IconTicket,
	IconTool,
	IconTruck,
	IconUsers,
	IconWorld,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

type TablerIcon = ComponentType<{ size?: number; stroke?: number }>;

const ICON_RULES: { icon: TablerIcon; keywords: string[] }[] = [
	{
		icon: IconCalendarEvent,
		keywords: ['book', 'booking', 'appointment', 'schedule', 'calendar', 'event', 'reserv', 'session', 'class', 'yoga'],
	},
	{
		icon: IconBriefcase,
		keywords: ['crm', 'sales', 'deal', 'pipeline', 'lead', 'prospect', 'account', 'client', 'opportunit'],
	},
	{
		icon: IconReceipt,
		keywords: ['expense', 'invoice', 'billing', 'receipt', 'reimburse', 'purchase', 'procurement'],
	},
	{
		icon: IconCash,
		keywords: [
			'budget',
			'finance',
			'payment',
			'payroll',
			'money',
			'cash',
			'revenue',
			'accounting',
			'ledger',
			'treasury',
		],
	},
	{
		icon: IconPackage,
		keywords: ['inventory', 'stock', 'warehouse', 'supply', 'supplies', 'asset', 'equipment', 'catalog', 'product'],
	},
	{
		icon: IconChecklist,
		keywords: ['task', 'project', 'todo', 'checklist', 'kanban', 'sprint', 'board', 'milestone', 'roadmap', 'plan'],
	},
	{
		icon: IconTicket,
		keywords: ['ticket', 'support', 'helpdesk', 'service', 'incident', 'case', 'desk'],
	},
	{
		icon: IconBug,
		keywords: ['bug', 'issue', 'defect', 'qa', 'triage'],
	},
	{
		icon: IconChartBar,
		keywords: ['analytics', 'metric', 'kpi', 'report', 'chart', 'forecast', 'insight', 'stats', 'scorecard'],
	},
	{
		icon: IconLayoutDashboard,
		keywords: ['dashboard', 'overview', 'summary', 'monitor', 'status', 'executive'],
	},
	{
		icon: IconShoppingCart,
		keywords: ['shop', 'store', 'order', 'commerce', 'cart', 'checkout', 'merch'],
	},
	{
		icon: IconUsers,
		keywords: [
			'team',
			'people',
			'member',
			'staff',
			'employee',
			'directory',
			'contact',
			'customer',
			'hr',
			'hiring',
			'recruit',
			'candidate',
			'applicant',
			'interview',
			'onboard',
		],
	},
	{
		icon: IconTruck,
		keywords: [
			'delivery',
			'shipping',
			'fleet',
			'driver',
			'logistics',
			'dispatch',
			'rota',
			'route',
			'courier',
			'freight',
		],
	},
	{
		icon: IconForms,
		keywords: ['form', 'survey', 'feedback', 'poll', 'intake', 'signup', 'registration', 'submission'],
	},
	{
		icon: IconClipboardList,
		keywords: ['request', 'approval', 'review', 'audit', 'checklist', 'inspection', 'compliance', 'log'],
	},
	{
		icon: IconInbox,
		keywords: ['inbox', 'queue', 'triage', 'leads'],
	},
	{
		icon: IconBook,
		keywords: ['wiki', 'knowledge', 'handbook', 'guide', 'library', 'manual', 'course', 'learning', 'training'],
	},
	{
		icon: IconFileText,
		keywords: ['doc', 'document', 'contract', 'policy', 'proposal', 'note', 'memo', 'brief', 'spec'],
	},
	{
		icon: IconClock,
		keywords: ['time', 'timesheet', 'shift', 'hours', 'attendance', 'pto', 'leave', 'vacation'],
	},
	{
		icon: IconMapPin,
		keywords: ['map', 'location', 'property', 'venue', 'room', 'office', 'site', 'travel', 'trip', 'real estate'],
	},
	{
		icon: IconBuilding,
		keywords: ['company', 'companies', 'vendor', 'supplier', 'partner', 'org', 'agency', 'tenant'],
	},
	{
		icon: IconHeart,
		keywords: ['health', 'clinic', 'patient', 'care', 'wellness', 'fitness', 'donor', 'charity', 'volunteer'],
	},
	{
		icon: IconMail,
		keywords: ['mail', 'email', 'newsletter', 'campaign', 'outreach'],
	},
	{
		icon: IconMessageCircle,
		keywords: ['chat', 'message', 'comment', 'forum', 'community', 'comms'],
	},
	{
		icon: IconPhone,
		keywords: ['call', 'phone', 'hotline'],
	},
	{
		icon: IconPhoto,
		keywords: ['photo', 'gallery', 'media', 'design', 'creative', 'brand', 'studio'],
	},
	{
		icon: IconShieldCheck,
		keywords: ['security', 'access', 'permission', 'privacy', 'governance', 'risk', 'trust'],
	},
	{
		icon: IconTool,
		keywords: ['maintenance', 'repair', 'ops', 'operation', 'workflow', 'automation', 'tool', 'work order'],
	},
	{
		icon: IconRocket,
		keywords: ['launch', 'release', 'growth', 'marketing', 'startup', 'product'],
	},
	{
		icon: IconWorld,
		keywords: ['web', 'portal', 'website', 'public', 'blog', 'landing'],
	},
	{
		icon: IconHome,
		keywords: ['home', 'house', 'housing', 'rent', 'lease'],
	},
	{
		icon: IconTag,
		keywords: ['price', 'pricing', 'deal', 'coupon', 'promo', 'tag'],
	},
	{
		icon: IconStar,
		keywords: ['rating', 'favorite', 'reward', 'loyalty', 'award'],
	},
	{
		icon: IconFolder,
		keywords: ['folder', 'file', 'archive', 'vault'],
	},
	{
		icon: IconBox,
		keywords: ['box', 'pack', 'kit', 'bundle'],
	},
	{
		icon: IconSettings,
		keywords: ['setting', 'config', 'admin', 'system'],
	},
];

const FALLBACK_ICONS: TablerIcon[] = [IconApps, IconSparkles, IconLayoutDashboard, IconBox];

/** Pick the Tabler icon that best matches an app's explicit icon name, title, slug, or description. */
export function matchProjectIcon(app: { icon?: string; name: string; slug: string; description?: string }): TablerIcon {
	const sources = [app.icon, app.name, app.slug, app.description]
		.filter((s): s is string => Boolean(s))
		.map((s) => s.toLowerCase());

	for (const text of sources) {
		const normalized = text.replace(/^icon[-_]?/, '').replace(/[-_]/g, ' ');
		for (const rule of ICON_RULES) {
			if (rule.keywords.some((kw) => normalized.includes(kw))) return rule.icon;
		}
	}

	let h = 0;
	for (const ch of app.slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return FALLBACK_ICONS[h % FALLBACK_ICONS.length];
}

/** Resolve badge background and icon colour from the project's accent or Sharable's brand swatches. */
export function projectBadgeColors(slug: string, accent?: string): { bg: string; fg: string } {
	if (!accent || accent === 'sharable') return appBadgeColors(slug);
	const plum = BRAND.surfaces.light.fg;
	const rawBg = accent.startsWith('#') ? accent : paletteOf(accent)[600];
	const fg = contrast('#ffffff', rawBg) >= contrast(plum, rawBg) ? '#ffffff' : plum;
	const bg = ensureContrast(rawBg, fg, 4.5);
	return { bg, fg };
}

export function ProjectEmblem({
	slug,
	name,
	description,
	icon,
	logo,
	accent,
	size = 44,
}: {
	slug: string;
	name: string;
	description?: string;
	icon?: string;
	logo?: string;
	accent?: string;
	size?: number;
}) {
	if (logo) {
		return (
			<span
				aria-hidden="true"
				style={{
					width: size,
					height: size,
					borderRadius: 12,
					border: '1px solid var(--mantine-color-default-border)',
					background: 'var(--mantine-color-body)',
					display: 'inline-flex',
					alignItems: 'center',
					justifyContent: 'center',
					overflow: 'hidden',
					padding: 5,
					flex: 'none',
				}}
			>
				<img src={logo} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
			</span>
		);
	}

	const Icon = matchProjectIcon({ icon, name, slug, description });
	const colors = projectBadgeColors(slug, accent);
	return (
		<span
			aria-hidden="true"
			style={{
				width: size,
				height: size,
				borderRadius: 12,
				background: colors.bg,
				color: colors.fg,
				display: 'inline-flex',
				alignItems: 'center',
				justifyContent: 'center',
				flex: 'none',
				boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.22), 0 2px 6px -2px rgb(38 16 41 / 0.22)',
			}}
		>
			<Icon size={Math.round(size * 0.5)} stroke={1.85} />
		</span>
	);
}
