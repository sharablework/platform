/** Words the runtime shows (§2.1). */
import type { TotalFn } from '@sharablework/metadata';

export const MODE_LABELS: Record<string, string> = {
	table: 'Table',
	cards: 'Cards',
	board: 'Board',
	calendar: 'Calendar',
	timeline: 'Timeline',
	tree: 'Tree',
	feed: 'Activity feed',
};

export const TOTAL_WORDS: Record<TotalFn, string> = { sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest' };

export const OP_WORDS = { create: 'Created', update: 'Changed', delete: 'Deleted', restore: 'Restored' } as const;

/** "1 booking", "3 bookings". */
export function count(n: number, one: string, many: string): string {
	return `${n.toLocaleString()} ${n === 1 ? one.toLowerCase() : many.toLowerCase()}`;
}

/** An error in words: the server's message and its fields' messages, never a code. */
export function errorWords(e: unknown): string {
	const err = e as { message?: string; errors?: { message: string }[] };
	const fields = err?.errors?.map((x) => x.message).join(' ');
	return fields || err?.message || 'Something went wrong. Try again.';
}
