/** Icons for menu items (§7.9.9): the AI names one per page or list; unknown names fall back by kind. */
import {
	IconBook,
	IconBox,
	IconBriefcase,
	IconBuilding,
	IconCalendar,
	IconCash,
	IconChartBar,
	IconChecklist,
	IconClipboardList,
	IconClock,
	IconFile,
	IconFlag,
	IconFolder,
	IconHeart,
	IconHome,
	IconInbox,
	IconLayoutDashboard,
	IconLink,
	IconList,
	IconMail,
	IconMap,
	IconMessage,
	IconPhone,
	IconPhoto,
	IconSettings,
	IconShoppingCart,
	IconStar,
	IconTag,
	IconTicket,
	IconTool,
	IconTruck,
	IconUser,
	IconUsers,
	IconWorld,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

const NAMED: Record<string, ComponentType<{ className?: string }>> = {
	book: IconBook,
	box: IconBox,
	package: IconBox,
	briefcase: IconBriefcase,
	building: IconBuilding,
	company: IconBuilding,
	calendar: IconCalendar,
	cash: IconCash,
	money: IconCash,
	dollar: IconCash,
	chart: IconChartBar,
	dashboard: IconLayoutDashboard,
	checklist: IconChecklist,
	tasks: IconChecklist,
	check: IconChecklist,
	clipboard: IconClipboardList,
	clock: IconClock,
	time: IconClock,
	file: IconFile,
	document: IconFile,
	flag: IconFlag,
	folder: IconFolder,
	heart: IconHeart,
	home: IconHome,
	inbox: IconInbox,
	link: IconLink,
	list: IconList,
	mail: IconMail,
	map: IconMap,
	location: IconMap,
	message: IconMessage,
	chat: IconMessage,
	phone: IconPhone,
	photo: IconPhoto,
	image: IconPhoto,
	settings: IconSettings,
	cart: IconShoppingCart,
	order: IconShoppingCart,
	star: IconStar,
	tag: IconTag,
	ticket: IconTicket,
	support: IconTicket,
	tool: IconTool,
	tools: IconTool,
	truck: IconTruck,
	delivery: IconTruck,
	user: IconUser,
	person: IconUser,
	users: IconUsers,
	people: IconUsers,
	team: IconUsers,
	web: IconWorld,
	globe: IconWorld,
};

export function NavIcon({
	name,
	kind,
	className = 'size-[18px]',
}: {
	name?: string;
	kind: 'view' | 'page' | 'dashboard' | 'link';
	className?: string;
}) {
	const key = name
		?.toLowerCase()
		.replace(/^icon[-_]?/, '')
		.replace(/[-_ ]+/g, '');
	const Icon =
		(key && (NAMED[key] ?? Object.entries(NAMED).find(([k]) => key.includes(k))?.[1])) ||
		(kind === 'dashboard' ? IconLayoutDashboard : kind === 'page' ? IconFile : kind === 'link' ? IconLink : IconList);
	return <Icon className={className} aria-hidden />;
}
