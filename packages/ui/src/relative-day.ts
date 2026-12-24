const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

let relative: Intl.RelativeTimeFormat | undefined;

/** A date relative to today when it is near ("in 2 days", "yesterday"), else undefined. */
export function relativeDay(date: string, now = new Date()): string | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
	if (!m) return undefined;
	const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]];
	const target = new Date(y, mo, d);
	if (target.getFullYear() !== y || target.getMonth() !== mo || target.getDate() !== d) return undefined;
	const days = Math.round(
		(target.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000,
	);
	if (!(Math.abs(days) <= 6)) return undefined;
	relative ??= new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
	return relative.format(days, 'day');
}
