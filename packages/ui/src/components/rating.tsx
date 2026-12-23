/** Interactive and read-only star rating input/display (surveys, QA scores, vendor reviews). */
import { IconStar, IconStarFilled } from '@tabler/icons-react';
import { useState } from 'react';
import { cn } from '../cn.ts';

export function Rating({
	value,
	onChange,
	max = 5,
	readOnly,
	size = 'md',
	label = 'Rating',
	className,
}: {
	value: number;
	onChange?: (next: number) => void;
	max?: number;
	readOnly?: boolean;
	size?: 'sm' | 'md' | 'lg';
	label?: string;
	className?: string;
}) {
	const [hover, setHover] = useState<number | null>(null);
	const interactive = Boolean(onChange && !readOnly);
	const shown = hover ?? value;
	const iconSize = { sm: 'size-3.5', md: 'size-5', lg: 'size-6' }[size];

	if (!interactive) {
		return (
			<span
				role="img"
				aria-label={`${value} out of ${max} stars`}
				className={cn('inline-flex items-center gap-0.5', className)}
			>
				{Array.from({ length: max }, (_, i) => {
					const filled = i + 1 <= Math.round(value);
					return filled ? (
						<IconStarFilled
							key={`s-${i + 1}`}
							className={cn(iconSize, 'shrink-0')}
							style={{ color: 'var(--chip-amber-dot)' }}
						/>
					) : (
						<IconStar key={`s-${i + 1}`} className={cn(iconSize, 'shrink-0 text-faint')} />
					);
				})}
			</span>
		);
	}

	return (
		<fieldset
			aria-label={label}
			className={cn('m-0 inline-flex items-center gap-0.5 border-0 p-0', className)}
			onMouseLeave={() => setHover(null)}
		>
			{Array.from({ length: max }, (_, i) => {
				const n = i + 1;
				const filled = n <= shown;
				return (
					<button
						key={`s-${n}`}
						type="button"
						aria-pressed={value === n}
						aria-label={`${n} of ${max} stars`}
						onMouseEnter={() => setHover(n)}
						onClick={() => onChange?.(n === value ? 0 : n)}
						className="press rounded p-0.5 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-ring"
					>
						{filled ? (
							<IconStarFilled className={cn(iconSize, 'shrink-0')} style={{ color: 'var(--chip-amber-dot)' }} />
						) : (
							<IconStar className={cn(iconSize, 'shrink-0 text-muted hover:text-fg')} />
						)}
					</button>
				);
			})}
		</fieldset>
	);
}
