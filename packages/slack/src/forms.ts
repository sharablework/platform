/**
 * Zero-config compiler from Sharable `FormViewDef` + `ResolvedRecordType` → native Slack Modal.
 *
 * Supports:
 * - Create and Edit modes (`/r/:rt/new`, `/r/:rt/:id/edit`, or "New <RecordType>" buttons)
 * - Multi-step forms (`FormViewDef.steps: true`) via `views.update`
 * - All Sharable field types mapped to native Slack input elements
 * - Extracting modal `view.state.values` → Sharable Data API POST/PATCH body
 * - Mapping Sharable 422 `ProblemError.errors` back to Slack's inline `response_action: 'errors'`
 */
import type { FormViewDef, ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import type { SharableAppRuntime, SharableRecord, SlackBlock } from './types.ts';

function fieldToInputBlock(
	field: ResolvedField,
	initialValue: unknown,
	runtime: SharableAppRuntime,
): SlackBlock | undefined {
	if (field.readOnly || field.computed || field.mask) return undefined;
	if (field.type === 'file') return undefined;

	const blockBase = {
		type: 'input',
		block_id: field.name,
		optional: !field.required,
		label: { type: 'plain_text', text: field.label.slice(0, 75) },
		...(field.helpText ? { hint: { type: 'plain_text', text: field.helpText.slice(0, 200) } } : {}),
	};

	if (field.type === 'select' && field.options?.length) {
		const options = field.options.slice(0, 100).map((o) => ({
			text: { type: 'plain_text', text: o.label.slice(0, 75) },
			value: o.value.slice(0, 150),
		}));
		const matched = typeof initialValue === 'string' ? options.find((o) => o.value === initialValue) : undefined;
		return {
			...blockBase,
			element: {
				type: 'static_select',
				action_id: field.name,
				placeholder: { type: 'plain_text', text: `Select ${field.label}`.slice(0, 75) },
				options,
				...(matched ? { initial_option: matched } : {}),
			},
		};
	}

	if (field.type === 'multiSelect' && field.options?.length) {
		const options = field.options.slice(0, 100).map((o) => ({
			text: { type: 'plain_text', text: o.label.slice(0, 75) },
			value: o.value.slice(0, 150),
		}));
		const vals = Array.isArray(initialValue) ? new Set(initialValue.map(String)) : new Set<string>();
		const matched = options.filter((o) => vals.has(o.value));
		return {
			...blockBase,
			element: {
				type: 'multi_static_select',
				action_id: field.name,
				options,
				...(matched.length ? { initial_options: matched } : {}),
			},
		};
	}

	if (field.type === 'boolean') {
		const options = [
			{ text: { type: 'plain_text', text: 'Yes' }, value: 'true' },
			{ text: { type: 'plain_text', text: 'No' }, value: 'false' },
		];
		const matched =
			typeof initialValue === 'boolean' ? options.find((o) => o.value === String(initialValue)) : undefined;
		return {
			...blockBase,
			element: {
				type: 'static_select',
				action_id: field.name,
				options,
				...(matched ? { initial_option: matched } : {}),
			},
		};
	}

	if (field.type === 'date') {
		const initialDate =
			typeof initialValue === 'string' && /^\d{4}-\d{2}-\d{2}/.test(initialValue)
				? initialValue.slice(0, 10)
				: undefined;
		return {
			...blockBase,
			element: {
				type: 'datepicker',
				action_id: field.name,
				...(initialDate ? { initial_date: initialDate } : {}),
			},
		};
	}

	if (field.type === 'datetime') {
		const ts = typeof initialValue === 'string' ? Math.floor(Date.parse(initialValue) / 1000) : undefined;
		return {
			...blockBase,
			element: {
				type: 'datetimepicker',
				action_id: field.name,
				...(ts && Number.isFinite(ts) ? { initial_date_time: ts } : {}),
			},
		};
	}

	if (field.type === 'time') {
		const initialTime =
			typeof initialValue === 'string' && /^\d{2}:\d{2}/.test(initialValue) ? initialValue.slice(0, 5) : undefined;
		return {
			...blockBase,
			element: {
				type: 'timepicker',
				action_id: field.name,
				...(initialTime ? { initial_time: initialTime } : {}),
			},
		};
	}

	if (field.type === 'number' || field.type === 'currency' || field.type === 'percent') {
		return {
			...blockBase,
			element: {
				type: 'number_input',
				action_id: field.name,
				is_decimal_allowed: (field.constraints.scale ?? 2) > 0,
				...(initialValue !== undefined && initialValue !== null ? { initial_value: String(initialValue) } : {}),
				...(field.constraints.min !== undefined ? { min_value: String(field.constraints.min) } : {}),
				...(field.constraints.max !== undefined ? { max_value: String(field.constraints.max) } : {}),
			},
		};
	}

	if (field.type === 'email') {
		return {
			...blockBase,
			element: {
				type: 'email_text_input',
				action_id: field.name,
				...(typeof initialValue === 'string' && initialValue ? { initial_value: initialValue } : {}),
			},
		};
	}

	if (field.type === 'url') {
		return {
			...blockBase,
			element: {
				type: 'url_text_input',
				action_id: field.name,
				...(typeof initialValue === 'string' && initialValue ? { initial_value: initialValue } : {}),
			},
		};
	}

	if (field.type === 'reference' && field.reference) {
		const target = field.reference.targets[0] ?? '';
		if (target === '@member' && runtime.members.length > 0) {
			const options = runtime.members.slice(0, 100).map((m) => ({
				text: { type: 'plain_text', text: m.displayName.slice(0, 75) },
				value: m.id,
			}));
			const refId =
				initialValue && typeof initialValue === 'object' && 'id' in initialValue
					? String((initialValue as { id: unknown }).id)
					: undefined;
			const matched = refId ? options.find((o) => o.value === refId) : undefined;
			return {
				...blockBase,
				element: {
					type: 'static_select',
					action_id: field.name,
					options,
					...(matched ? { initial_option: matched } : {}),
				},
			};
		}
		if (field.reference.cardinality !== 'many' && target && target !== '@member') {
			return {
				...blockBase,
				element: {
					type: 'external_select',
					action_id: `ref:${target}:${field.name}`,
					min_query_length: 0,
					placeholder: { type: 'plain_text', text: `Search ${field.label}`.slice(0, 75) },
				},
			};
		}
	}

	const multiline = field.type === 'longText' || field.type === 'richText' || field.type === 'json';
	const textVal =
		field.type === 'richText' && initialValue && typeof initialValue === 'object' && 'value' in initialValue
			? String((initialValue as { value: unknown }).value)
			: field.type === 'json' && initialValue !== undefined && initialValue !== null
				? JSON.stringify(initialValue)
				: initialValue !== undefined && initialValue !== null
					? String(initialValue)
					: undefined;
	return {
		...blockBase,
		element: {
			type: 'plain_text_input',
			action_id: field.name,
			multiline,
			...(textVal ? { initial_value: textVal.slice(0, 3000) } : {}),
			...(field.constraints.maxLength ? { max_length: Math.min(3000, field.constraints.maxLength) } : {}),
		},
	};
}

export interface FormModalMeta {
	workspace: string;
	app: string;
	recordType: string;
	mode: 'create' | 'edit';
	recordId?: string;
	step?: number;
	totalSteps?: number;
	accumulated?: Record<string, unknown>;
	channelId?: string;
	threadTs?: string;
}

/** Compile a Sharable `FormViewDef` (or default field list) into a Slack Modal view payload. */
export function compileFormModal(opts: {
	workspace: string;
	runtime: SharableAppRuntime;
	recordType: ResolvedRecordType;
	mode: 'create' | 'edit';
	record?: SharableRecord;
	formView?: FormViewDef;
	step?: number;
	accumulated?: Record<string, unknown>;
	channelId?: string;
	threadTs?: string;
}): Record<string, unknown> {
	const {
		workspace,
		runtime,
		recordType: rt,
		mode,
		record,
		formView,
		step = 0,
		accumulated = {},
		channelId,
		threadTs,
	} = opts;

	const fieldSections = (formView?.sections ?? []).filter((s) => s.kind === 'fields');
	const isStepped = Boolean(formView?.steps && fieldSections.length > 1);
	const activeSections = isStepped ? [fieldSections[Math.min(step, fieldSections.length - 1)]] : fieldSections;

	const fieldNames: string[] = [];
	if (activeSections.length > 0) {
		for (const sec of activeSections) {
			if (sec.kind !== 'fields') continue;
			for (const row of sec.layout.rows) {
				for (const cell of row.cells) {
					if (cell.field && !fieldNames.includes(cell.field)) fieldNames.push(cell.field);
				}
			}
		}
	} else {
		for (const f of rt.fields) {
			if ((mode === 'create' ? f.createable : f.updateable) && !f.readOnly && !f.computed) {
				fieldNames.push(f.name);
			}
		}
	}

	const blocks: SlackBlock[] = [];
	if (isStepped) {
		const sec = activeSections[0];
		blocks.push({
			type: 'context',
			elements: [
				{
					type: 'mrkdwn',
					text: `Step *${step + 1}* of *${fieldSections.length}*${sec && 'label' in sec && sec.label ? ` · ${sec.label}` : ''}`,
				},
			],
		});
	}

	for (const name of fieldNames) {
		const f = rt.fields.find((x) => x.name === name);
		if (!f) continue;
		if (mode === 'create' && !f.createable) continue;
		if (mode === 'edit' && !f.updateable) continue;
		const val = name in accumulated ? accumulated[name] : record?.[name];
		const inputBlock = fieldToInputBlock(f, val, runtime);
		if (inputBlock) blocks.push(inputBlock);
	}

	const hasMoreSteps = isStepped && step < fieldSections.length - 1;
	const meta: FormModalMeta = {
		workspace,
		app: runtime.app.slug,
		recordType: rt.name,
		mode,
		...(record?.id ? { recordId: record.id } : {}),
		...(isStepped ? { step, totalSteps: fieldSections.length, accumulated } : {}),
		...(channelId ? { channelId } : {}),
		...(threadTs ? { threadTs } : {}),
	};

	return {
		type: 'modal',
		callback_id: 'sharable_form_submit',
		private_metadata: JSON.stringify(meta),
		title: {
			type: 'plain_text',
			text: (mode === 'edit' ? `Edit ${rt.label}` : (formView?.label ?? `New ${rt.label}`)).slice(0, 24),
		},
		submit: {
			type: 'plain_text',
			text: (hasMoreSteps ? 'Next' : (formView?.submitLabel ?? (mode === 'edit' ? 'Save' : 'Create'))).slice(0, 24),
		},
		close: { type: 'plain_text', text: 'Cancel' },
		blocks: blocks.length
			? blocks
			: [{ type: 'section', text: { type: 'mrkdwn', text: `No editable fields available on ${rt.label}.` } }],
	};
}

/** Extract Sharable record values from a submitted Slack Form Modal `view.state.values`. */
export function extractFormModalValues(
	rt: ResolvedRecordType,
	stateValues: Record<string, Record<string, Record<string, unknown>>>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [blockId, actions] of Object.entries(stateValues)) {
		const field = rt.fields.find((f) => f.name === blockId);
		if (!field) continue;
		const input = Object.values(actions)[0];
		if (!input) continue;
		const type = String(input.type ?? '');
		if (type === 'plain_text_input' || type === 'email_text_input' || type === 'url_text_input') {
			const val = input.value;
			if (val === null || val === undefined || val === '') continue;
			if (field.type === 'richText') out[field.name] = { format: 'markdown', value: String(val) };
			else if (field.type === 'json') {
				try {
					out[field.name] = JSON.parse(String(val));
				} catch {
					out[field.name] = String(val);
				}
			} else out[field.name] = String(val);
		} else if (type === 'number_input') {
			if (input.value !== null && input.value !== undefined && input.value !== '')
				out[field.name] = Number(input.value);
		} else if (type === 'datepicker') {
			if (input.selected_date) out[field.name] = String(input.selected_date);
		} else if (type === 'datetimepicker') {
			if (typeof input.selected_date_time === 'number')
				out[field.name] = new Date(input.selected_date_time * 1000).toISOString();
		} else if (type === 'timepicker') {
			if (input.selected_time) out[field.name] = String(input.selected_time);
		} else if (type === 'static_select' || type === 'external_select') {
			const opt = input.selected_option as { value?: string } | null | undefined;
			if (!opt?.value) continue;
			if (field.type === 'boolean') out[field.name] = opt.value === 'true';
			else if (field.type === 'reference') out[field.name] = { id: opt.value };
			else out[field.name] = opt.value;
		} else if (type === 'multi_static_select') {
			const opts = (input.selected_options as { value?: string }[] | undefined) ?? [];
			if (opts.length) out[field.name] = opts.map((o) => String(o.value ?? '')).filter(Boolean);
		}
	}
	return out;
}

/** Map Sharable 422 `ProblemError.errors` (`[{ path, message }]`) to Slack's modal `errors` map. */
export function mapValidationErrorsToSlack(
	errors: { path: string; message: string }[] | undefined,
	fallbackField: string,
	fallbackMessage: string,
): Record<string, string> {
	const map: Record<string, string> = {};
	for (const e of errors ?? []) {
		const key = e.path.replace(/^\//, '').split('.')[0] || fallbackField;
		if (!map[key]) map[key] = e.message.slice(0, 150);
	}
	if (Object.keys(map).length === 0) map[fallbackField] = fallbackMessage.slice(0, 150);
	return map;
}

/** Compile a compact unfurl card for a Sharable form link (`/r/:rt/new` or `/r/:rt/:id/edit`). */
export function compileFormUnfurlBlocks(opts: {
	workspace: string;
	runtime: SharableAppRuntime;
	recordType: ResolvedRecordType;
	mode: 'create' | 'edit';
	recordId?: string;
	canonicalUrl: string;
}): SlackBlock[] {
	const { workspace, runtime, recordType: rt, mode, recordId, canonicalUrl } = opts;
	const title = mode === 'edit' ? `Edit ${rt.label}` : `New ${rt.label}`;
	return [
		{
			type: 'section',
			text: {
				type: 'mrkdwn',
				text: `*${title}* · ${runtime.app.name}\n${rt.description ?? `Fill out this ${rt.label.toLowerCase()} form directly inside Slack or open it in Sharable.`}`,
			},
		},
		{
			type: 'actions',
			elements: [
				{
					type: 'button',
					text: { type: 'plain_text', text: 'Fill Out in Slack', emoji: true },
					style: 'primary',
					action_id: 'sharable_open_form_modal',
					value: JSON.stringify({
						workspace,
						app: runtime.app.slug,
						recordType: rt.name,
						mode,
						...(recordId ? { recordId } : {}),
					}),
				},
				{
					type: 'button',
					text: { type: 'plain_text', text: 'Open in Browser', emoji: true },
					url: canonicalUrl,
					action_id: 'sharable_open_form_url',
				},
			],
		},
	];
}
