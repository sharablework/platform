/** An icon per field type (§7.9.5): in column headers, form labels and pickers. */

import type { ResolvedField } from '@sharablework/metadata';
import {
	IconAlignLeft,
	IconArrowUpRight,
	IconBraces,
	IconCalendar,
	IconCalendarClock,
	IconCircleDot,
	IconClock,
	IconCurrencyDollar,
	IconHash,
	IconLetterCase,
	IconLink,
	IconMail,
	IconPaperclip,
	IconPercentage,
	IconPhone,
	IconSquareCheck,
	IconTags,
	IconUser,
} from '@tabler/icons-react';

export function FieldIcon({ field, className = 'size-3.5' }: { field: ResolvedField; className?: string }) {
	const props = { className, 'aria-hidden': true } as const;
	switch (field.type) {
		case 'text':
			return <IconLetterCase {...props} />;
		case 'longText':
		case 'richText':
			return <IconAlignLeft {...props} />;
		case 'number':
			return <IconHash {...props} />;
		case 'currency':
			return <IconCurrencyDollar {...props} />;
		case 'percent':
			return <IconPercentage {...props} />;
		case 'date':
			return <IconCalendar {...props} />;
		case 'datetime':
			return <IconCalendarClock {...props} />;
		case 'time':
			return <IconClock {...props} />;
		case 'boolean':
			return <IconSquareCheck {...props} />;
		case 'select':
			return <IconCircleDot {...props} />;
		case 'multiSelect':
			return <IconTags {...props} />;
		case 'email':
			return <IconMail {...props} />;
		case 'phone':
			return <IconPhone {...props} />;
		case 'url':
			return <IconLink {...props} />;
		case 'reference':
			return field.reference?.targets[0] === '@member' ? <IconUser {...props} /> : <IconArrowUpRight {...props} />;
		case 'file':
			return <IconPaperclip {...props} />;
		default:
			return <IconBraces {...props} />;
	}
}
