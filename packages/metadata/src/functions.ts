/**
 * Functions (§9.3): cron schedules (parse, match, words) and definition checks. The code itself is checked by the
 * build (type check and bundle); this checks what can be known without it.
 */

import type { ComponentDef, FunctionDef } from './definitions.ts';
import type { PathError } from './problem.ts';
import { validateActionInputs, validateFlowScreens } from './screen-flows.ts';
import type { DefinitionContext } from './validate.ts';
import { collectWorkflowStepIds, validateWorkflowSteps } from './workflows.ts';

// ---------------------------------------------------------------------------------------------
// Cron: five fields (minute hour day-of-month month day-of-week), with *, lists, ranges and steps.
// ---------------------------------------------------------------------------------------------

export interface Cron {
	minute: Set<number>;
	hour: Set<number>;
	day: Set<number>;
	month: Set<number>;
	weekday: Set<number>;
	/** Day-of-month and day-of-week both restricted: either may match (classic cron). */
	dayOr: boolean;
}

const RANGES: [number, number][] = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7],
];
const NAMES = ['minute', 'hour', 'day of the month', 'month', 'day of the week'];

/** Parse a cron expression; throws a plain-words Error when it isn't one. */
export function parseCron(expr: string): Cron {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) throw new Error('A schedule has five parts: minute, hour, day, month and weekday.');
	const sets = parts.map((part, i) => {
		const [lo, hi] = RANGES[i];
		const out = new Set<number>();
		for (const item of part.split(',')) {
			const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
			if (!m) throw new Error(`'${item}' isn't a valid ${NAMES[i]}.`);
			const step = m[2] ? Number(m[2]) : 1;
			if (step < 1) throw new Error(`The step in '${item}' must be at least 1.`);
			let from = lo;
			let to = hi;
			if (m[1] !== '*') {
				const [a, b] = m[1].split('-').map(Number);
				from = a;
				to = b ?? (m[2] ? hi : a);
			}
			if (from < lo || to > hi || from > to) throw new Error(`'${item}' is outside the ${NAMES[i]}s (${lo}–${hi}).`);
			for (let v = from; v <= to; v += step) out.add(i === 4 && v === 7 ? 0 : v);
		}
		return out;
	});
	return {
		minute: sets[0],
		hour: sets[1],
		day: sets[2],
		month: sets[3],
		weekday: sets[4],
		dayOr: parts[2] !== '*' && parts[4] !== '*',
	};
}

/** The wall-clock fields of an instant in a time zone. */
function fieldsIn(at: Date, timeZone: string) {
	const f = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		minute: 'numeric',
		hour: 'numeric',
		day: 'numeric',
		month: 'numeric',
		weekday: 'short',
	}).formatToParts(at);
	const get = (t: string) => f.find((p) => p.type === t)?.value ?? '';
	const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
	return {
		minute: Number(get('minute')),
		hour: Number(get('hour')),
		day: Number(get('day')),
		month: Number(get('month')),
		weekday,
	};
}

/** Whether the schedule is due in the minute containing `at`. */
export function cronMatches(cron: Cron, at: Date, timeZone = 'UTC'): boolean {
	const t = fieldsIn(at, timeZone);
	if (!cron.minute.has(t.minute) || !cron.hour.has(t.hour) || !cron.month.has(t.month)) return false;
	const dayOk = cron.day.has(t.day);
	const weekdayOk = cron.weekday.has(t.weekday);
	return cron.dayOr ? dayOk || weekdayOk : dayOk && weekdayOk;
}

/** The next time the schedule is due after `after` (searches up to a year ahead). */
export function nextRun(cron: Cron, after: Date, timeZone = 'UTC'): Date | null {
	const t = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
	for (let i = 0; i < 366 * 24 * 60; i++) {
		if (cronMatches(cron, t, timeZone)) return t;
		t.setTime(t.getTime() + 60_000);
	}
	return null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A schedule in words, for makers: "Every weekday at 07:00", "Every hour at :15". Falls back to the cron. */
export function cronWords(expr: string): string {
	let c: Cron;
	try {
		c = parseCron(expr);
	} catch {
		return expr;
	}
	const parts = expr.trim().split(/\s+/);
	const two = (n: number) => String(n).padStart(2, '0');
	const one = (s: Set<number>) => (s.size === 1 ? [...s][0] : undefined);
	const minute = one(c.minute);
	const hour = one(c.hour);
	const everyDay = parts[2] === '*' && parts[3] === '*';
	if (parts[0].startsWith('*/') && parts.slice(1).every((p) => p === '*')) return `Every ${parts[0].slice(2)} minutes`;
	if (minute !== undefined && parts[1] === '*' && parts.slice(2).every((p) => p === '*'))
		return `Every hour at :${two(minute)}`;
	if (minute === undefined || hour === undefined) return `On the schedule ${expr}`;
	const time = `${two(hour)}:${two(minute)}`;
	if (everyDay && parts[4] === '*') return `Every day at ${time}`;
	if (everyDay && parts[4] === '1-5') return `Every weekday at ${time}`;
	if (everyDay && c.weekday.size < 7)
		return `Every ${[...c.weekday]
			.sort()
			.map((d) => WEEKDAYS[d])
			.join(', ')} at ${time}`;
	if (parts[3] === '*' && parts[4] === '*' && c.day.size === 1)
		return `On day ${[...c.day][0]} of each month at ${time}`;
	return `On the schedule ${expr}`;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

/** Checks on a render function (§9.4): it exports its renderer. Type errors and tests come from the build. */
export function validateComponent(c: ComponentDef): PathError[] {
	const errors: PathError[] = [];
	if (!/export\s+default/.test(c.source))
		errors.push({
			path: 'source',
			code: 'no_default_export',
			message: 'The code must `export default defineRenderer({...})`.',
		});
	return errors;
}

export function validateFunction(fn: FunctionDef, ctx: DefinitionContext): PathError[] {
	const errors: PathError[] = [];
	if (fn.trigger.kind === 'schedule') {
		try {
			parseCron(fn.trigger.cron);
		} catch (e) {
			errors.push({ path: 'trigger.cron', code: 'invalid_cron', message: (e as Error).message });
		}
		if (fn.trigger.timeZone) {
			try {
				new Intl.DateTimeFormat('en-US', { timeZone: fn.trigger.timeZone });
			} catch {
				errors.push({
					path: 'trigger.timeZone',
					code: 'invalid_time_zone',
					message: `'${fn.trigger.timeZone}' isn't a time zone.`,
				});
			}
		}
	}
	if (fn.trigger.kind === 'action' && fn.trigger.recordType && !ctx.recordType(fn.trigger.recordType))
		errors.push({
			path: 'trigger.recordType',
			code: 'unknown_record_type',
			message: `There is no data type '${fn.trigger.recordType}' for this action's button.`,
		});
	if (fn.longRunning && !['schedule', 'manual', 'event'].includes(fn.trigger.kind))
		errors.push({
			path: 'longRunning',
			code: 'invalid',
			message: 'Only scheduled, manual and event automations run long: someone waits for the others.',
		});
	if (fn.trigger.kind === 'event')
		for (const [i, rt] of (fn.trigger.recordTypes ?? []).entries())
			if (!ctx.recordType(rt))
				errors.push({
					path: `trigger.recordTypes.${i}`,
					code: 'unknown_record_type',
					message: `There is no data type '${rt}' to listen to.`,
				});
	const primaryRecordType =
		fn.trigger.kind === 'action'
			? fn.trigger.recordType
			: fn.trigger.kind === 'event' && fn.trigger.recordTypes?.length === 1
				? fn.trigger.recordTypes[0]
				: undefined;
	const fileFieldNames = new Set<string>();
	if (primaryRecordType) {
		const rt = ctx.recordType(primaryRecordType);
		const table = rt ? ctx.table(rt.table) : undefined;
		for (const f of table?.fields ?? []) {
			if (f.type === 'file') fileFieldNames.add(f.name);
		}
	}
	const fileInputNames = new Set<string>();
	for (const inp of fn.inputs ?? []) {
		if (inp.type === 'file') fileInputNames.add(inp.name);
	}
	for (const sc of fn.screens ?? []) {
		for (const inp of sc.inputs) {
			if (inp.type === 'file') fileInputNames.add(inp.name);
		}
	}
	const topLevelStepIds = collectWorkflowStepIds(fn.steps);

	if (fn.inputs?.length && fn.screens?.length) {
		errors.push({
			path: 'screens',
			code: 'invalid',
			message: 'Use either single-step inputs or a multi-step screen flow (screens), not both.',
		});
	}
	if (fn.inputs?.length) {
		errors.push(...validateActionInputs(fn.inputs, ctx, 'inputs'));
	}
	if (fn.screens?.length) {
		if (fn.trigger.kind !== 'action') {
			errors.push({
				path: 'screens',
				code: 'invalid',
				message: 'Screen flows (screens) can only be attached to an action button.',
			});
		} else {
			errors.push(...validateFlowScreens(fn.screens, ctx, { topLevelStepIds, primaryRecordType, fileFieldNames }));
		}
	}
	for (const name of Object.keys(fn.capabilities.data ?? {})) {
		if (!ctx.recordType(name) && !ctx.table(name))
			errors.push({
				path: `capabilities.data.${name}`,
				code: 'unknown_record_type',
				message: `There is no data type or table '${name}'. Use its name as in get_generated_types, e.g. at_risk_deal.`,
			});
	}
	// Other services by name, over https, through the egress proxy (§9.3): a host, or `*.example.com`.
	for (const [i, h] of (fn.capabilities.network ?? []).entries()) {
		if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) || /^\d+(\.\d+){3}$/.test(h))
			errors.push({
				path: `capabilities.network.${i}`,
				code: 'invalid_host',
				message: `'${h}' isn't a host name. Give just the name, like api.example.com (or *.example.com).`,
			});
	}
	for (const [i, n] of (fn.capabilities.secrets ?? []).entries()) {
		if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(n))
			errors.push({
				path: `capabilities.secrets.${i}`,
				code: 'invalid_secret_name',
				message: `Name secrets in capitals with underscores, like PAGERDUTY_ROUTING_KEY ('${n}').`,
			});
	}

	if (fn.steps && fn.source) {
		errors.push({
			path: 'steps',
			code: 'invalid',
			message: 'An automation must use either declarative steps or TypeScript code, not both.',
		});
	} else if (fn.steps) {
		errors.push(
			...validateWorkflowSteps(fn.steps, ctx, {
				when: fn.when,
				primaryRecordType,
				fileInputNames,
				fileFieldNames,
			}),
		);
	} else if (fn.source) {
		if (!/export\s+default/.test(fn.source))
			errors.push({
				path: 'source',
				code: 'no_default_export',
				message: 'The code must `export default defineFunction({...})`.',
			});
	} else {
		errors.push({
			path: 'steps',
			code: 'required',
			message: 'An automation needs either declarative steps or TypeScript code.',
		});
	}
	return errors;
}
