/**
 * Record form state over a resolved record type: values, which fields show (`visibleWhen`), which are required
 * (`required`, `requiredWhen`), client-side checks from the same `schemaFor` the server uses, and server errors
 * mapped back onto fields. The server stays the authority; the client only saves a round trip.
 */
import { evaluateIn } from '@sharablework/expressions';
import {
	celVars,
	type FieldDef,
	type PathError,
	type ResolvedField,
	type ResolvedRecordType,
	schemaForResolved,
	toPathErrors,
} from '@sharablework/metadata';
import { useCallback, useMemo, useState } from 'react';
import { ApiError } from './client.ts';
import type { RecordRow } from './data.ts';

export type FormMode = 'create' | 'edit';

/** Values as the form edits them: references as ids, everything else as the API sends it. */
export function toFormValues(rt: ResolvedRecordType, row: RecordRow | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of rt.fields) {
		const v = row ? row[f.name] : undefined;
		if (f.type === 'reference') {
			if (Array.isArray(v)) out[f.name] = v.map((x) => (x as { id: string }).id);
			else out[f.name] = v && typeof v === 'object' ? (v as { id: string }).id : (v ?? null);
		} else out[f.name] = v ?? null;
	}
	return out;
}

function asFieldDefs(rt: ResolvedRecordType): FieldDef[] {
	return rt.fields as unknown as FieldDef[];
}

/** Which fields of a record show, by their "show only when" conditions: record pages use the same rules as forms. */
export function visibleFields(rt: ResolvedRecordType, row: RecordRow, timeZone = 'UTC'): Set<string> {
	const vars = celVars(asFieldDefs(rt), toFormValues(rt, row), timeZone);
	const out = new Set<string>();
	for (const f of rt.fields)
		if (!f.visibleWhen || evaluateIn('visibility', f.visibleWhen, vars, { timeZone })) out.add(f.name);
	return out;
}

export interface FieldState {
	field: ResolvedField;
	visible: boolean;
	required: boolean;
	editable: boolean;
	error?: string;
}

export function useRecordForm(
	rt: ResolvedRecordType,
	mode: FormMode,
	initial: Record<string, unknown>,
	timeZone = 'UTC',
	opts?: { recordId?: string; allowCreate?: boolean },
) {
	const [values, setValues] = useState<Record<string, unknown>>(initial);
	const [touched, setTouched] = useState<Set<string>>(new Set());
	const [serverErrors, setServerErrors] = useState<PathError[]>([]);
	const [formError, setFormError] = useState<string | undefined>();

	const vars = useMemo(() => celVars(asFieldDefs(rt), values, timeZone), [rt, values, timeZone]);

	const states = useMemo(() => {
		const map = new Map<string, FieldState>();
		const recordId = opts?.recordId;
		const allowCreate = Boolean(opts?.allowCreate);
		const sharedEdit = Boolean(recordId && rt.editableRecords?.ids.includes(recordId));
		const canCreate = allowCreate || rt.operations.create;
		const canUpdate = rt.operations.update || sharedEdit;
		for (const f of rt.fields) {
			const visible = f.visibleWhen ? Boolean(evaluateIn('visibility', f.visibleWhen, vars, { timeZone })) : true;
			const required =
				f.required || (f.requiredWhen ? Boolean(evaluateIn('visibility', f.requiredWhen, vars, { timeZone })) : false);
			const lockedByGrant =
				sharedEdit && !rt.operations.update && Boolean(rt.editableRecords?.lockedFields.includes(f.name));
			const editable = mode === 'create' ? canCreate && f.createable : canUpdate && f.updateable && !lockedByGrant;
			map.set(f.name, { field: f, visible, required, editable });
		}
		for (const e of serverErrors) {
			const s = map.get(e.path);
			if (s && !s.error) s.error = e.message;
		}
		return map;
	}, [rt, vars, mode, serverErrors, timeZone, opts?.recordId, opts?.allowCreate]);

	const setValue = useCallback((name: string, value: unknown) => {
		setValues((v) => ({ ...v, [name]: value }));
		setTouched((t) => new Set(t).add(name));
		setServerErrors((errs) => errs.filter((e) => e.path !== name));
	}, []);

	/** The payload to send: on create, everything editable that has a value; on edit, only what changed. */
	const payload = useCallback((): Record<string, unknown> => {
		const out: Record<string, unknown> = {};
		for (const [name, s] of states) {
			if (!s.editable) continue;
			const v = values[name];
			if (mode === 'create') {
				if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)) out[name] = v;
			} else if (touched.has(name)) {
				out[name] = v === '' ? null : v;
			}
		}
		return out;
	}, [states, values, touched, mode]);

	/**
	 * Client-side checks with the server's schema; returns true when the payload may be sent. With `only`, checks just
	 * those fields (one step of a form with steps).
	 */
	const check = useCallback(
		(only?: string[]): boolean => {
			const body = payload();
			const r = schemaForResolved(rt, mode === 'create' ? 'create' : 'update').safeParse(body);
			let errors: PathError[] = r.success ? [] : toPathErrors(r.error, rt, body);
			for (const [name, s] of states) {
				if (!s.visible || !s.required || !s.editable) continue;
				const v = values[name];
				if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) {
					if (!errors.some((e) => e.path === name))
						errors.push({ path: name, code: 'required', message: `'${s.field.label}' is required.` });
				}
			}
			if (only) errors = errors.filter((e) => only.includes(e.path));
			setServerErrors(errors);
			setFormError(
				errors.length ? (errors.length === 1 ? errors[0].message : `${errors.length} things need fixing.`) : undefined,
			);
			return errors.length === 0;
		},
		[payload, rt, mode, states, values],
	);

	/** Show an API error on the form: field errors on fields, the rest at the top. */
	const showError = useCallback(
		(e: unknown) => {
			if (e instanceof ApiError) {
				const known = e.errors.filter((x) => states.has(x.path));
				setServerErrors(known);
				const other = e.errors.filter((x) => !states.has(x.path));
				setFormError(other.length ? other.map((x) => x.message).join(' ') : known.length ? undefined : e.message);
			} else setFormError(e instanceof Error ? e.message : String(e));
		},
		[states],
	);

	return { values, setValue, states, payload, check, showError, formError, dirty: touched.size > 0 };
}
