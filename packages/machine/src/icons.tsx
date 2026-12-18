import type { MachineBlockKind } from '@sharablework/metadata';
import {
	type Icon,
	IconApi,
	IconBolt,
	IconBox,
	IconChartBar,
	IconClick,
	IconCube,
	IconDatabase,
	IconFileText,
	IconForms,
	IconLayoutDashboard,
	IconLayoutList,
	IconPlugConnected,
	IconShieldCheck,
	IconTable,
	IconTransfer,
	IconWebhook,
	IconWorld,
} from '@tabler/icons-react';

const ICONS: Record<MachineBlockKind, Icon> = {
	surface: IconWorld,
	form: IconForms,
	list: IconLayoutList,
	detail: IconFileText,
	formView: IconForms,
	page: IconLayoutDashboard,
	query: IconChartBar,
	action: IconClick,
	automation: IconBolt,
	endpoint: IconWebhook,
	component: IconCube,
	dataType: IconBox,
	dataRule: IconShieldCheck,
	table: IconTable,
	dataFlow: IconTransfer,
	storage: IconDatabase,
	connection: IconPlugConnected,
};

export function BlockIcon({
	kind,
	size = 16,
	className,
}: {
	kind: MachineBlockKind;
	size?: number;
	className?: string;
}) {
	const I = ICONS[kind] ?? IconApi;
	return <I size={size} className={className} aria-hidden />;
}
