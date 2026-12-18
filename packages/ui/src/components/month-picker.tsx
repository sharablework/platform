/** The month grid of the date picker (§7.6), in the theme's look. Loaded when a date picker first opens. */
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { DayPicker } from 'react-day-picker';

export default function MonthPicker({
	selected,
	onSelect,
}: {
	selected?: Date;
	onSelect: (d: Date | undefined) => void;
}) {
	return (
		<DayPicker
			mode="single"
			weekStartsOn={1}
			selected={selected}
			defaultMonth={selected}
			onSelect={onSelect}
			components={{
				Chevron: ({ orientation }) =>
					orientation === 'left' ? <IconChevronLeft className="size-4" /> : <IconChevronRight className="size-4" />,
			}}
			classNames={{
				root: 'text-sm',
				months: 'relative',
				month_caption: 'flex h-8 items-center px-2 font-semibold',
				nav: 'absolute right-0 top-0 flex gap-1',
				button_previous: 'size-8 inline-flex items-center justify-center rounded-control hover:bg-hover',
				button_next: 'size-8 inline-flex items-center justify-center rounded-control hover:bg-hover',
				weekdays: 'flex',
				weekday: 'w-9 text-center text-xs font-medium text-muted py-1',
				week: 'flex',
				day: 'size-9 p-0.5',
				day_button:
					'size-full rounded-control text-sm tabular transition-colors hover:bg-hover aria-selected:bg-primary aria-selected:text-on-primary',
				today: 'font-bold text-accent',
				outside: 'text-muted opacity-60',
				selected: '',
				disabled: 'opacity-40',
			}}
		/>
	);
}
