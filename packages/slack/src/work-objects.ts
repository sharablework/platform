/**
 * Zero-config compiler from Sharable `ResolvedRecordType` + `SharableRecord` → Slack Work Objects.
 *
 * - Channel unfurl defaults to `'summary'` (shows record title, card fields, status tag, and actions).
 * - Flexpane (`entity.presentDetails`) shows all visible DetailView fields, related records (`entity_ref`),
 *   and enables native Slack inline editing (`edit: { enabled: true }`) on updateable fields.
 * - Handles `view_submission` (`view.type === 'entity_detail'`) → Sharable `PATCH` payload & 422 field errors.
 */
import { displayText, formatValue, type ResolvedField, type ResolvedRecordType } from '@sharablework/metadata';
import type {
	ChannelDisclosureMode,
	SharableAppRuntime,
	SharableRecord,
	SlackEntityField,
	SlackEntityPayload,
	SlackEntityType,
	SlackTagColor,
	SlackWorkObjectAction,
	SlackWorkObjectEntity,
} from './types.ts';
import { encodeRecordRef } from './url-parser.ts';

/** Map Sharable option/theme colors to Slack Work Object `tag_color` tokens. */
export function mapTagColor(color: string | undefined): SlackTagColor | undefined {
	if (!color) return undefined;
	const c = color.toLowerCase();
	if (['green', 'emerald', 'teal', 'lime', 'positive', 'success'].includes(c)) return 'green';
	if (['red', 'rose', 'crimson', 'negative', 'danger', 'error'].includes(c)) return 'red';
	if (['yellow', 'amber', 'orange', 'warning'].includes(c)) return 'yellow';
	if (['blue', 'indigo', 'sky', 'cyan', 'purple', 'violet', 'info'].includes(c)) return 'blue';
	if (['gray', 'grey', 'slate', 'zinc', 'neutral'].includes(c)) return 'gray';
	return 'blue';
}

/** Resolve a record's display title from `RecordTypeDef.display.title` or field roles. */
export function resolveRecordTitle(
	rt: ResolvedRecordType,
	record: SharableRecord,
	runtime?: SharableAppRuntime,
): string {
	const memberName = (id: string) => runtime?.members.find((m) => m.id === id)?.displayName;
	const src = rt.display.title;
	if ('field' in src) {
		const f = rt.fields.find((x) => x.name === src.field);
		if (f) {
			const txt = displayText(formatValue(f, record[f.name], { memberName, timeZone: runtime?.timeZone }));
			if (txt) return txt;
		}
		const raw = record[src.field];
		if (raw !== undefined && raw !== null && String(raw).trim()) return String(raw);
	} else if ('template' in src) {
		const rendered = src.template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, name: string) => {
			const f = rt.fields.find((x) => x.name === name);
			if (f) return displayText(formatValue(f, record[f.name], { memberName, timeZone: runtime?.timeZone }));
			return record[name] != null ? String(record[name]) : '';
		});
		if (rendered.trim()) return rendered.trim();
	}
	const fallback = rt.fields.find((f) => f.role === 'title') ?? rt.fields[0];
	if (fallback) {
		const txt = displayText(formatValue(fallback, record[fallback.name], { memberName, timeZone: runtime?.timeZone }));
		if (txt) return txt;
	}
	return `${rt.label} ${record.id}`;
}

/** Infer the best Slack Work Object `entity_type` from a record type's fields without requiring builder config. */
export function inferSlackEntityType(rt: ResolvedRecordType): SlackEntityType {
	const names = new Set(rt.fields.map((f) => f.name.toLowerCase()));
	const hasRole = (r: string) => rt.fields.some((f) => f.role === r);

	const hasStart = names.has('start') || names.has('start_at') || names.has('start_time') || names.has('starts_at');
	const hasEnd = names.has('end') || names.has('end_at') || names.has('end_time') || names.has('ends_at');
	if (hasStart && hasEnd) return 'slack#/entities/calendar_event';

	if (names.has('severity') && (hasRole('status') || names.has('status'))) return 'slack#/entities/incident';
	if (
		(hasRole('status') || names.has('status')) &&
		(names.has('assignee') || names.has('due_date') || names.has('priority') || hasRole('owner'))
	) {
		return 'slack#/entities/task';
	}
	if (rt.fields.some((f) => f.type === 'file')) return 'slack#/entities/file';
	return 'slack#/entities/item';
}

function unixSeconds(iso: unknown): number | undefined {
	if (typeof iso === 'number' && Number.isFinite(iso)) return Math.floor(iso);
	if (typeof iso !== 'string' || !iso) return undefined;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? undefined : Math.floor(ms / 1000);
}

function fieldEditConfig(
	field: ResolvedField,
	rawValue: unknown,
	rt: ResolvedRecordType,
	record: SharableRecord,
	allowEdit: boolean,
): SlackEntityField['edit'] {
	if (!allowEdit) return undefined;
	if (!rt.operations.update && !rt.editableRecords?.ids.includes(record.id)) return undefined;
	if (!field.updateable || field.readOnly || field.computed || field.mask) return undefined;
	if (rt.editableRecords?.lockedFields.includes(field.name)) return undefined;
	if (['file', 'json', 'richText'].includes(field.type)) return undefined;

	const optional = !field.required;
	if (field.type === 'select' && field.options?.length) {
		return {
			enabled: true,
			optional,
			select: {
				...(typeof rawValue === 'string' && rawValue ? { current_value: rawValue } : {}),
				static_options: field.options.slice(0, 100).map((o) => ({
					value: o.value.slice(0, 150),
					text: { type: 'plain_text', text: o.label.slice(0, 75) },
				})),
			},
		};
	}
	if (field.type === 'multiSelect' && field.options?.length) {
		return {
			enabled: true,
			optional,
			select: {
				...(Array.isArray(rawValue) ? { current_values: rawValue.map(String) } : {}),
				static_options: field.options.slice(0, 100).map((o) => ({
					value: o.value.slice(0, 150),
					text: { type: 'plain_text', text: o.label.slice(0, 75) },
				})),
			},
		};
	}
	if (
		field.type === 'reference' &&
		field.reference &&
		field.reference.cardinality !== 'many' &&
		field.reference.targets[0] !== '@member'
	) {
		const refId =
			rawValue && typeof rawValue === 'object' && 'id' in rawValue
				? String((rawValue as { id: unknown }).id)
				: typeof rawValue === 'string'
					? rawValue
					: undefined;
		return {
			enabled: true,
			optional,
			select: {
				...(refId ? { current_value: refId } : {}),
				fetch_options_dynamically: true,
			},
		};
	}
	if (field.type === 'boolean') {
		return { enabled: true, optional, boolean: { input_type: 'select' } };
	}
	if (field.type === 'number' || field.type === 'currency' || field.type === 'percent') {
		return {
			enabled: true,
			optional,
			...(field.constraints.min !== undefined || field.constraints.max !== undefined
				? {
						number: {
							...(field.constraints.min !== undefined ? { min_value: field.constraints.min } : {}),
							...(field.constraints.max !== undefined ? { max_value: field.constraints.max } : {}),
						},
					}
				: {}),
		};
	}
	if (
		field.type === 'date' ||
		field.type === 'datetime' ||
		field.type === 'time' ||
		field.type === 'email' ||
		field.type === 'url'
	) {
		return { enabled: true, optional };
	}
	if (field.type === 'text' || field.type === 'longText' || field.type === 'phone') {
		if (typeof rawValue === 'string' && rawValue.length > 3000) return undefined;
		return {
			enabled: true,
			optional,
			text: { max_length: Math.min(3000, field.constraints.maxLength ?? 3000) },
		};
	}
	return undefined;
}

/** Convert a single Sharable field + value into a Slack Work Object `custom_field`. */
export function compileCustomField(opts: {
	field: ResolvedField;
	value: unknown;
	rt: ResolvedRecordType;
	record: SharableRecord;
	runtime: SharableAppRuntime;
	workspace: string;
	webUrl: string;
	allowEdit: boolean;
}): (SlackEntityField & { key: string; label: string; type: string }) | undefined {
	const { field, value, rt, record, runtime, workspace, webUrl, allowEdit } = opts;
	const edit = fieldEditConfig(field, value, rt, record, allowEdit);
	const isEmpty = value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
	// In read-only / unfurl views skip empty fields; in editable flexpanes keep editable fields so users can populate them.
	if (isEmpty && !edit) return undefined;

	const memberName = (id: string) => runtime.members.find((m) => m.id === id)?.displayName;
	const appBase = `${webUrl.replace(/\/$/, '')}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(runtime.app.slug)}`;
	const base = { key: field.name, label: field.label, ...(edit ? { edit } : {}) };

	if (field.type === 'boolean') {
		return {
			...base,
			type: 'boolean',
			value: Boolean(value),
			boolean: { type: 'text', true_text: 'Yes', false_text: 'No' },
		};
	}
	if (field.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
		return { ...base, type: 'slack#/types/date', value: value.slice(0, 10) };
	}
	if (field.type === 'datetime') {
		const ts = unixSeconds(value);
		if (ts !== undefined) return { ...base, type: 'slack#/types/timestamp', value: ts };
	}
	if (field.type === 'email' && typeof value === 'string') {
		return { ...base, type: 'slack#/types/email', value };
	}
	if (field.type === 'url' && typeof value === 'string') {
		return { ...base, type: 'slack#/types/link', value };
	}
	if (field.type === 'number' && typeof value === 'number' && Number.isInteger(value)) {
		return { ...base, type: 'integer', value };
	}
	if (field.type === 'select') {
		const dv = formatValue(field, value, { memberName, timeZone: runtime.timeZone });
		const seg = dv.segments[0];
		const tagColor = mapTagColor(seg?.color);
		return {
			...base,
			type: 'string',
			value: seg?.text ?? (value ? String(value) : ''),
			...(tagColor ? { tag_color: tagColor } : {}),
		};
	}
	if (field.type === 'multiSelect') {
		const arr = Array.isArray(value) ? value.map(String) : [];
		return {
			...base,
			type: 'array',
			item_type: 'string',
			value: arr.map((v) => ({ value: field.options?.find((o) => o.value === v)?.label ?? v })),
		};
	}
	if (field.type === 'reference' && field.reference) {
		const target = field.reference.targets[0] ?? '';
		const refs = (Array.isArray(value) ? value : value ? [value] : []) as { id: string; display?: string }[];
		if (target === '@member') {
			const first = refs[0];
			if (!first) return edit ? { ...base, type: 'string', value: '' } : undefined;
			const name = first.display ?? memberName(first.id) ?? first.id;
			return { ...base, type: 'slack#/types/user', user: { text: name } };
		}
		if (field.reference.cardinality !== 'many' && refs[0] && runtime.recordTypes[target]) {
			const r = refs[0];
			const targetRt = runtime.recordTypes[target];
			const entityUrl = `${appBase}/r/${encodeURIComponent(target)}/${encodeURIComponent(r.id)}`;
			// Note: Slack entity_ref fields are not editable; if editing is enabled, fall back to string+link with external select.
			if (edit) {
				return {
					...base,
					type: 'string',
					value: r.display ?? r.id,
					link: entityUrl,
				};
			}
			return {
				...base,
				type: 'slack#/types/entity_ref',
				entity_ref: {
					entity_url: entityUrl,
					external_ref: encodeRecordRef(workspace, runtime.app.slug, target, r.id),
					title: r.display ?? `${targetRt.label} ${r.id}`,
					display_type: targetRt.label,
				},
			};
		}
		if (field.reference.cardinality === 'many' && refs.length > 0 && runtime.recordTypes[target]) {
			const targetRt = runtime.recordTypes[target];
			return {
				...base,
				type: 'array',
				item_type: 'slack#/types/entity_ref',
				value: refs.slice(0, 10).map((r) => ({
					type: 'slack#/types/entity_ref',
					entity_ref: {
						entity_url: `${appBase}/r/${encodeURIComponent(target)}/${encodeURIComponent(r.id)}`,
						external_ref: encodeRecordRef(workspace, runtime.app.slug, target, r.id),
						title: r.display ?? `${targetRt.label} ${r.id}`,
						display_type: targetRt.label,
					},
				})),
			};
		}
	}

	const formatted = isEmpty ? '' : displayText(formatValue(field, value, { memberName, timeZone: runtime.timeZone }));
	const isLong = field.type === 'longText' || field.type === 'richText' || formatted.length > 90;
	return {
		...base,
		type: 'string',
		value: formatted.slice(0, 2900),
		...(field.type === 'richText' ? { format: 'markdown' as const } : {}),
		...(isLong ? { long: true } : {}),
	};
}

function buildRecordActions(opts: {
	workspace: string;
	runtime: SharableAppRuntime;
	rt: ResolvedRecordType;
	record: SharableRecord;
	canonicalUrl: string;
	surface: 'unfurl' | 'flexpane';
}): SlackEntityPayload['actions'] {
	const { workspace, runtime, rt, record, canonicalUrl, surface } = opts;
	const actions = (runtime.actions ?? []).filter(
		(a) => a.recordType === rt.name || (rt.actions ?? []).includes(a.name),
	);
	const primary: SlackWorkObjectAction[] = [];
	const overflow: SlackWorkObjectAction[] = [];

	for (const a of actions) {
		const actionPayload: SlackWorkObjectAction = {
			text: a.label.slice(0, 75),
			action_id: `sharable_action:${a.name}`,
			value: JSON.stringify({
				workspace,
				app: runtime.app.slug,
				recordType: rt.name,
				recordId: record.id,
				action: a.name,
			}),
		};
		if (primary.length < 2) primary.push(actionPayload);
		else if (overflow.length < 5) overflow.push(actionPayload);
	}

	if (primary.length < 2) {
		primary.push({
			text: `Open in ${runtime.app.name}`.slice(0, 75),
			action_id: 'sharable_open_record',
			url: canonicalUrl,
		});
	} else if (overflow.length < 5 && surface === 'flexpane') {
		overflow.push({
			text: `Open in ${runtime.app.name}`.slice(0, 75),
			action_id: 'sharable_open_record',
			url: canonicalUrl,
		});
	}

	return {
		...(primary.length ? { primary_actions: primary } : {}),
		...(overflow.length ? { overflow_actions: overflow } : {}),
	};
}

export interface CompileRecordWorkObjectOptions {
	workspace: string;
	runtime: SharableAppRuntime;
	recordType: ResolvedRecordType;
	record: SharableRecord;
	canonicalUrl: string;
	appUnfurlUrl?: string;
	webUrl: string;
	surface: 'unfurl' | 'flexpane';
	disclosure?: ChannelDisclosureMode;
	enableEmbeds?: boolean;
	embedPreviewUrl?: string;
}

/** Compile a Sharable record into a Slack Work Object entity payload (for `chat.unfurl` or `entity.presentDetails`). */
export function compileRecordWorkObject(opts: CompileRecordWorkObjectOptions): SlackWorkObjectEntity {
	const {
		workspace,
		runtime,
		recordType: rt,
		record,
		canonicalUrl,
		appUnfurlUrl,
		webUrl,
		surface,
		disclosure = 'summary',
		enableEmbeds = false,
		embedPreviewUrl,
	} = opts;

	const titleText =
		surface === 'unfurl' && disclosure === 'teaser'
			? `${rt.label} in ${runtime.app.name}`
			: resolveRecordTitle(rt, record, runtime);

	// Use `slack#/entities/item` by default for maximal custom_fields flexibility, or typed entity when task/incident/calendar_event
	const entityType: SlackEntityType = inferSlackEntityType(rt);
	const allowEdit = surface === 'flexpane';

	// Choose which fields to display
	let chosenFields: ResolvedField[] = [];
	if (surface === 'unfurl') {
		if (disclosure === 'summary') {
			const preferred = rt.display.cardFields.length
				? rt.display.cardFields
				: rt.fields
						.filter((f) => f.role !== 'title')
						.slice(0, 6)
						.map((f) => f.name);
			chosenFields = preferred
				.map((name) => rt.fields.find((f) => f.name === name))
				.filter((f): f is ResolvedField => Boolean(f));
		}
	} else {
		// Flexpane: order by the app's detail view sections when available, else all visible fields.
		const detailView = Object.values(runtime.views).find(
			(v) => v.view.kind === 'detail' && v.view.recordType === rt.name,
		);
		const orderedNames: string[] = [];
		if (detailView && detailView.view.kind === 'detail') {
			for (const sec of detailView.view.sections) {
				if (sec.kind === 'fields') {
					for (const row of sec.layout.rows) {
						for (const cell of row.cells) {
							if (cell.field && !orderedNames.includes(cell.field)) orderedNames.push(cell.field);
						}
					}
				}
			}
		}
		for (const f of rt.fields) {
			if (!orderedNames.includes(f.name)) orderedNames.push(f.name);
		}
		chosenFields = orderedNames
			.map((name) => rt.fields.find((f) => f.name === name))
			.filter((f): f is ResolvedField => Boolean(f));
	}

	const fields: Record<string, SlackEntityField> = {};
	const customFields: (SlackEntityField & { key: string; label: string; type: string })[] = [];
	const displayOrder: string[] = [];

	// Populate standard entity `fields` for typed entities (`task`, `incident`, `calendar_event`, `file`),
	// and put all remaining fields in `custom_fields`.
	const reservedHandled = new Set<string>();
	if (entityType !== 'slack#/entities/item' && !(surface === 'unfurl' && disclosure !== 'summary')) {
		const updatedTs = unixSeconds(record.updated_at);
		const createdTs = unixSeconds(record.created_at);
		if (createdTs !== undefined && surface === 'flexpane') fields.date_created = { value: createdTs };
		if (updatedTs !== undefined) fields.date_updated = { value: updatedTs };

		if (entityType === 'slack#/entities/task' || entityType === 'slack#/entities/incident') {
			const statusField = rt.fields.find((f) => f.role === 'status' || f.name.toLowerCase() === 'status');
			if (statusField && record[statusField.name] != null) {
				const cf = compileCustomField({
					field: statusField,
					value: record[statusField.name],
					rt,
					record,
					runtime,
					workspace,
					webUrl,
					allowEdit,
				});
				if (cf) {
					fields.status = {
						value: cf.value,
						...(cf.tag_color ? { tag_color: cf.tag_color } : {}),
						...(cf.edit ? { edit: cf.edit } : {}),
					};
					reservedHandled.add(statusField.name);
					displayOrder.push('status');
				}
			}
			const descField = rt.fields.find((f) => f.name.toLowerCase() === 'description');
			if (descField && record[descField.name] != null) {
				const cf = compileCustomField({
					field: descField,
					value: record[descField.name],
					rt,
					record,
					runtime,
					workspace,
					webUrl,
					allowEdit,
				});
				if (cf) {
					fields.description = {
						value: cf.value,
						...(cf.format ? { format: cf.format } : {}),
						...(cf.edit ? { edit: cf.edit } : {}),
					};
					reservedHandled.add(descField.name);
					displayOrder.push('description');
				}
			}
			if (entityType === 'slack#/entities/task') {
				const dueField = rt.fields.find(
					(f) => f.name.toLowerCase() === 'due_date' || f.name.toLowerCase() === 'duedate',
				);
				if (dueField && record[dueField.name] != null) {
					const cf = compileCustomField({
						field: dueField,
						value: record[dueField.name],
						rt,
						record,
						runtime,
						workspace,
						webUrl,
						allowEdit,
					});
					if (cf) {
						fields.due_date = { value: cf.value, type: cf.type, ...(cf.edit ? { edit: cf.edit } : {}) };
						reservedHandled.add(dueField.name);
						displayOrder.push('due_date');
					}
				}
			}
		}
	}

	for (const f of chosenFields) {
		if (reservedHandled.has(f.name)) continue;
		const cf = compileCustomField({
			field: f,
			value: record[f.name],
			rt,
			record,
			runtime,
			workspace,
			webUrl,
			allowEdit,
		});
		if (!cf) continue;
		customFields.push(cf);
		displayOrder.push(cf.key);
	}

	const titleSrc = rt.display.title;
	const titleField = 'field' in titleSrc ? rt.fields.find((f) => f.name === titleSrc.field) : undefined;
	const titleEdit =
		allowEdit && titleField?.updateable && !titleField.readOnly && !titleField.computed
			? { enabled: true, text: { max_length: Math.min(200, titleField.constraints.maxLength ?? 200) } }
			: undefined;

	const lastModified = unixSeconds(record.updated_at);
	const payload: SlackEntityPayload = {
		attributes: {
			title: { text: titleText.slice(0, 200), ...(titleEdit ? { edit: titleEdit } : {}) },
			display_id: record.id,
			display_type: rt.label,
			product_name: runtime.app.name,
			...(lastModified ? { metadata_last_modified: lastModified } : {}),
			...(enableEmbeds
				? {
						full_size_preview: {
							is_supported: true,
							mime_type: 'application/vnd.slack-embed',
							...(surface === 'flexpane' && embedPreviewUrl ? { preview_url: embedPreviewUrl } : {}),
						},
					}
				: {}),
		},
		...(entityType !== 'slack#/entities/item' || Object.keys(fields).length ? { fields } : {}),
		...(customFields.length ? { custom_fields: customFields } : {}),
		...(displayOrder.length ? { display_order: displayOrder } : {}),
		actions: buildRecordActions({ workspace, runtime, rt, record, canonicalUrl, surface }),
	};

	return {
		...(surface === 'unfurl' && appUnfurlUrl ? { app_unfurl_url: appUnfurlUrl } : {}),
		url: canonicalUrl,
		external_ref: encodeRecordRef(workspace, runtime.app.slug, rt.name, record.id),
		entity_type: entityType,
		entity_payload: payload,
	};
}

/**
 * Extract a Sharable `PATCH` body from Slack's `view_submission` (`view.type === 'entity_detail'`) state values.
 */
export function extractWorkObjectEdits(
	rt: ResolvedRecordType,
	stateValues: Record<string, Record<string, Record<string, unknown>>>,
): Record<string, unknown> {
	const patch: Record<string, unknown> = {};
	const titleFieldName = 'field' in rt.display.title ? rt.display.title.field : undefined;

	for (const [blockId, actions] of Object.entries(stateValues)) {
		const fieldName = blockId === 'title' && titleFieldName ? titleFieldName : blockId;
		const field = rt.fields.find((f) => f.name === fieldName);
		if (!field?.updateable || field.readOnly || field.computed) continue;
		const input = Object.values(actions)[0];
		if (!input) continue;

		const type = String(input.type ?? '');
		if (type === 'plain_text_input' || type === 'email_text_input' || type === 'url_text_input') {
			patch[field.name] = input.value ?? null;
		} else if (type === 'number_input') {
			const raw = input.value;
			patch[field.name] = raw === null || raw === undefined || raw === '' ? null : Number(raw);
		} else if (type === 'datepicker') {
			patch[field.name] = input.selected_date ?? null;
		} else if (type === 'datetimepicker') {
			const ts = input.selected_date_time;
			patch[field.name] = typeof ts === 'number' ? new Date(ts * 1000).toISOString() : null;
		} else if (type === 'timepicker') {
			patch[field.name] = input.selected_time ?? null;
		} else if (type === 'static_select' || type === 'external_select') {
			const opt = input.selected_option as { value?: string } | null | undefined;
			if (field.type === 'boolean') {
				patch[field.name] = opt?.value === 'true';
			} else if (field.type === 'reference') {
				patch[field.name] = opt?.value ? { id: opt.value } : null;
			} else {
				patch[field.name] = opt?.value ?? null;
			}
		} else if (type === 'multi_static_select' || type === 'multi_external_select') {
			const opts = (input.selected_options as { value?: string }[] | undefined) ?? [];
			patch[field.name] = opts.map((o) => String(o.value ?? '')).filter(Boolean);
		} else if (type === 'checkboxes') {
			const opts = (input.selected_options as unknown[] | undefined) ?? [];
			patch[field.name] = opts.length > 0;
		}
	}
	return patch;
}

/** Build a Slack `entity.presentDetails` `custom_partial_view` error card offering in-Slack Request Access. */
export function buildRequestAccessError(opts: {
	workspace: string;
	app: string;
	path: string;
	from?: string;
	appLabel?: string;
	requested?: boolean;
}) {
	if (opts.requested) {
		return {
			status: 'custom_partial_view' as const,
			custom_title: 'Access requested',
			custom_message: `:hourglass_flowing_sand: Your request to access *${opts.appLabel ?? opts.app}* has been sent to the app owner.`,
			message_format: 'markdown' as const,
		};
	}
	return {
		status: 'custom_partial_view' as const,
		custom_title: 'Access required',
		custom_message: `:lock: You don't currently have access to this record in *${opts.appLabel ?? opts.app}*. Request access right here and the owner will be notified.`,
		message_format: 'markdown' as const,
		actions: [
			{
				text: 'Request access',
				action_id: 'sharable_request_access',
				style: 'primary' as const,
				value: JSON.stringify({
					workspace: opts.workspace,
					app: opts.app,
					path: opts.path,
					...(opts.from ? { from: opts.from } : {}),
				}),
				processing_state: { enabled: true },
			},
		],
	};
}
