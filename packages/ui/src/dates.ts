/**
 * Dates typed the way people say them (§7.6): "today", "tomorrow", "fri", "next tue 3pm", "in 2 weeks", "dec 5",
 * "5/12", or ISO. Returns a calendar date and, when one was typed, a time of day. Pure, so it is tested.
 */

export interface ParsedDate {
	/** YYYY-MM-DD */
	date: string;
	/** HH:MM, when a time was typed. */
	time?: string;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function addDays(d: Date, n: number): Date {
	const x = new Date(d);
	x.setDate(x.getDate() + n);
	return x;
}

/** Whether the person's locale writes the month first (5/12 = May 12). */
export function monthFirst(locale?: string): boolean {
	const parts = new Intl.DateTimeFormat(locale).formatToParts(new Date(2020, 10, 22));
	return parts.findIndex((p) => p.type === 'month') < parts.findIndex((p) => p.type === 'day');
}

function parseTime(s: string): { time?: string; rest: string } {
	const m = /(?:^|\s|at\s)(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*$/i.exec(s);
	const noon = /\b(noon|midday)\s*$/i.exec(s);
	const midnight = /\bmidnight\s*$/i.exec(s);
	if (noon) return { time: '12:00', rest: s.slice(0, noon.index).trim() };
	if (midnight) return { time: '00:00', rest: s.slice(0, midnight.index).trim() };
	// A bare number is a time only with a colon or am/pm (otherwise "5" could be a day).
	if (!m || (!m[2] && !m[3])) return { rest: s };
	let h = Number(m[1]);
	const min = Number(m[2] ?? 0);
	const ap = m[3]?.toLowerCase();
	if (ap?.startsWith('p') && h < 12) h += 12;
	if (ap?.startsWith('a') && h === 12) h = 0;
	if (h > 23 || min > 59) return { rest: s };
	return { time: `${pad(h)}:${pad(min)}`, rest: s.slice(0, m.index).replace(/\bat$/i, '').trim() };
}

export function parseDate(input: string, now = new Date(), locale?: string): ParsedDate | undefined {
	const raw = input.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
	if (!raw) return undefined;
	const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2}))?/.exec(raw);
	if (iso) return { date: `${iso[1]}-${iso[2]}-${iso[3]}`, ...(iso[4] ? { time: `${iso[4]}:${iso[5]}` } : {}) };
	const { time, rest } = parseTime(raw);
	const s = rest;
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const out = (d: Date | undefined) => (d ? { date: ymd(d), ...(time ? { time } : {}) } : undefined);
	if (!s || s === 'today' || s === 'now') return out(today);
	if (s === 'tomorrow' || s === 'tmr' || s === 'tmrw') return out(addDays(today, 1));
	if (s === 'yesterday') return out(addDays(today, -1));
	const rel = /^in (\d+) (day|week|month)s?$/.exec(s) ?? /^(\d+) (day|week|month)s? from now$/.exec(s);
	const ago = /^(\d+) (day|week|month)s? ago$/.exec(s);
	const shift = (n: number, unit: string) => {
		if (unit === 'month') {
			const d = new Date(today);
			d.setMonth(d.getMonth() + n);
			return d;
		}
		return addDays(today, unit === 'week' ? n * 7 : n);
	};
	if (rel) return out(shift(Number(rel[1]), rel[2]));
	if (ago) return out(shift(-Number(ago[1]), ago[2]));
	if (s === 'next week') return out(addDays(today, 7));
	if (s === 'next month') return out(shift(1, 'month'));
	const wd = /^(next |this )?([a-z]+)$/.exec(s);
	if (wd) {
		const i = DAYS.findIndex((d) => wd[2].startsWith(d) && wd[2].length >= 3);
		if (i >= 0) {
			let diff = (i - today.getDay() + 7) % 7;
			if (diff === 0) diff = wd[1] === 'this ' ? 0 : 7;
			// "next fri": the Friday of next week (weeks start on Monday), not this week's.
			const weekOf = (d: Date) => addDays(d, -((d.getDay() + 6) % 7)).getTime();
			if (wd[1] === 'next ' && weekOf(addDays(today, diff)) === weekOf(today)) diff += 7;
			return out(addDays(today, diff));
		}
	}
	// "dec 5", "5 dec", "december 5 2027"
	const named =
		/^([a-z]{3,})\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(s) ??
		/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,})\.?(?: (\d{4}))?$/.exec(s);
	if (named) {
		const [a, b] = /^\d/.test(named[1]) ? [named[2], named[1]] : [named[1], named[2]];
		const m = MONTHS.findIndex((x) => a.startsWith(x));
		if (m >= 0) {
			let year = named[3] ? Number(named[3]) : today.getFullYear();
			const d = new Date(year, m, Number(b));
			// Without a year, a date already past means next year's.
			if (!named[3] && d < addDays(today, -30)) d.setFullYear(++year);
			return d.getMonth() === m ? out(d) : undefined;
		}
	}
	const slash = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(s);
	if (slash) {
		const [m, d] = monthFirst(locale) ? [slash[1], slash[2]] : [slash[2], slash[1]];
		let year = slash[3] ? Number(slash[3]) : today.getFullYear();
		if (year < 100) year += 2000;
		const date = new Date(year, Number(m) - 1, Number(d));
		return date.getMonth() === Number(m) - 1 ? out(date) : undefined;
	}
	return undefined;
}

let relative: Intl.RelativeTimeFormat | undefined;

/** A date relative to today when it is near ("in 2 days", "yesterday"), else undefined. */
export function relativeDay(date: string, now = new Date()): string | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
	if (!match) return undefined;
	const y = Number(match[1]);
	const m = Number(match[2]);
	const d = Number(match[3]);
	const target = new Date(y, m - 1, d);
	if (target.getFullYear() !== y || target.getMonth() !== m - 1 || target.getDate() !== d) return undefined;
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
	if (!Number.isFinite(days) || Math.abs(days) > 6) return undefined;
	relative ??= new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
	return relative.format(days, 'day');
}
