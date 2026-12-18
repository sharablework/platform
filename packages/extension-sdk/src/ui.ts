/**
 * `@sharablework/extension-sdk/ui` (spec §9.4): render functions. A render function turns a field's value into a
 * `DisplayValue` (text, badges, chips, links, progress) that the app draws itself. It runs in the person's browser,
 * in a worker with no page and no network: it gets the value and the record, and returns what to show.
 *
 * ```ts
 * import { defineRenderer } from '@sharablework/extension-sdk/ui';
 *
 * export default defineRenderer({
 *   appliesTo: ['datetime'],
 *   render: ({ value, now }) => {
 *     const hours = (Date.parse(String(value)) - now.getTime()) / 36e5;
 *     return { segments: [{ text: hours < 0 ? 'Breached' : `${Math.round(hours)}h left`, presentation: 'badge',
 *       tone: hours < 0 ? 'negative' : hours < 4 ? 'warning' : 'positive' }] };
 *   },
 * });
 * ```
 */

export type Presentation = 'text' | 'badge' | 'chip' | 'link' | 'avatar' | 'progress';
export type Tone = 'neutral' | 'positive' | 'warning' | 'negative' | 'info';

export interface DisplaySegment {
	text: string;
	presentation: Presentation;
	tone?: Tone;
	/** A theme colour name, e.g. `grape`. */
	color?: string;
	/** For links: https addresses only. */
	href?: string;
	/** For `progress`: 0–100. */
	value?: number;
}

export interface Display {
	segments: DisplaySegment[];
}

export type FieldType =
	| 'text'
	| 'longText'
	| 'richText'
	| 'email'
	| 'phone'
	| 'url'
	| 'number'
	| 'currency'
	| 'percent'
	| 'date'
	| 'datetime'
	| 'time'
	| 'boolean'
	| 'select'
	| 'multiSelect'
	| 'reference'
	| 'json'
	| 'file';

export interface RenderContext {
	/** The field's value, as the data API gives it (dates as ISO strings, links as `{ id, display }`). */
	value: unknown;
	/** The whole record, as the person sees it. */
	record: Record<string, unknown>;
	field: { name: string; label: string; type: FieldType };
	/** The time now, and the workspace's time zone. */
	now: Date;
	timeZone: string;
}

export interface RendererSpec {
	/** The field types it can show. */
	appliesTo?: FieldType[];
	render(ctx: RenderContext): Display;
}

/** Declare a render function. Its name and the fields it shows are set beside the code. */
export function defineRenderer(spec: RendererSpec): RendererSpec {
	if (!spec || typeof spec.render !== 'function') throw new Error('defineRenderer needs a render function.');
	return spec;
}

/** In tests: render with defaults for what the test leaves out. */
export function render(r: RendererSpec, ctx: Partial<RenderContext> & { value: unknown }): Display {
	return r.render({
		record: {},
		field: { name: 'value', label: 'Value', type: r.appliesTo?.[0] ?? 'text' },
		now: new Date(),
		timeZone: 'UTC',
		...ctx,
	});
}

// -------------------------------------------------------------------------------------------------
// UI components (§9.4)
// -------------------------------------------------------------------------------------------------

/** A filter, as in the data API. */
export type BridgeFilter =
	| { field: string; op: string; value?: unknown }
	| { and: BridgeFilter[] }
	| { or: BridgeFilter[] }
	| { not: BridgeFilter };

/**
 * What a UI component can do: everything goes through the app, as the person viewing it, within what the component
 * declares. There is no network.
 */
export interface Bridge {
	data: {
		list(
			recordType: string,
			opts?: { filter?: BridgeFilter; sort?: { field: string; direction?: 'asc' | 'desc' }[]; limit?: number },
		): Promise<Record<string, unknown>[]>;
		get(recordType: string, id: string): Promise<Record<string, unknown>>;
		create(recordType: string, values: Record<string, unknown>): Promise<Record<string, unknown>>;
		update(recordType: string, id: string, values: Record<string, unknown>): Promise<Record<string, unknown>>;
		delete(recordType: string, id: string): Promise<void>;
	};
	/** Run one of the app's actions (that the component declares), as the person. */
	functions: { call(action: string, opts?: { recordId?: string; input?: Record<string, unknown> }): Promise<unknown> };
	/** Open a record or one of the app's views. */
	navigate(to: { recordType: string; id: string } | { view: string }): void;
	/** A short message to the person. */
	notify(message: string, tone?: 'info' | 'positive' | 'warning' | 'negative'): void;
	/** As a field editor: set the field's value in the form (saved with the form, as the person). */
	setValue(value: unknown): void;
}

export interface ComponentProps {
	bridge: Bridge;
	/** The settings the builder gave it where it is placed. */
	props: Record<string, unknown>;
	/** On a record's detail view: the record, as the person sees it. */
	record?: Record<string, unknown>;
	/** Page parameters, when it is on a page. */
	params: Record<string, unknown>;
	/** As a field editor: the field's value now, and the field. Change it with `bridge.setValue`. */
	value?: unknown;
	field?: { name: string; label: string; type: FieldType; required?: boolean };
	/**
	 * The app's look (§7.10). The runtime already applies it to the UI kit's components (`@sharablework/ui`), so a custom
	 * block looks native without reading this; `vars` are the same CSS variables, for anything drawn by hand.
	 */
	theme: { colorScheme: 'light' | 'dark'; primaryColor: string; vars?: Record<string, string> };
}

export interface ComponentSpec {
	/** A React component, built with the UI kit: `import { Button, Chip, Timeline } from '@sharablework/ui'`. */
	render: (p: ComponentProps) => unknown;
}

/** Declare a UI component. Where it goes and what it may use are set beside the code. */
export function defineComponent(spec: ComponentSpec): ComponentSpec {
	if (!spec || typeof spec.render !== 'function') throw new Error('defineComponent needs a render function.');
	return spec;
}
