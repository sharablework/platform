/**
 * Toasts (§7.9.2, §7.9.4): what just happened, with **Undo** for 8 seconds instead of asking "Are you sure?" first.
 */
import { toast as sonner } from 'sonner';

export interface NotifyOptions {
	tone?: 'neutral' | 'success' | 'danger' | 'warning';
	description?: string;
	action?: { label: string; onClick: () => void };
	duration?: number;
}

export function notify(message: string, o: NotifyOptions = {}): void {
	const opts = {
		description: o.description,
		duration: o.duration ?? (o.tone === 'danger' ? 8000 : 4000),
		...(o.action ? { action: { label: o.action.label, onClick: o.action.onClick } } : {}),
	};
	if (o.tone === 'success') sonner.success(message, opts);
	else if (o.tone === 'danger') sonner.error(message, opts);
	else if (o.tone === 'warning') sonner.warning(message, opts);
	else sonner(message, opts);
}

/** Something done that can be taken back: the toast offers Undo for 8 seconds. */
export function notifyUndo(message: string, undo: () => void | Promise<void>): void {
	sonner(message, {
		duration: 8000,
		// The time left to undo shows as a bar running out (§7.9.3).
		className: 'ui-countdown',
		action: {
			label: 'Undo',
			onClick: () => {
				void Promise.resolve(undo()).catch((e: unknown) =>
					sonner.error("Couldn't undo that", { description: e instanceof Error ? e.message : String(e) }),
				);
			},
		},
	});
}
