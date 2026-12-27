/**
 * Forms (§7.1): creating a record, a form a data type asks for, or a public form on a page. One column on phones;
 * steps when the form has them; the rule's own message beside the field when something can't be saved.
 */

import type { FormViewDef, ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import { ApiError, api, type RecordRow, toFormValues, useRecord, useRecordForm, viewFor } from '@sharablework/renderer';
import {
	Alert,
	Appear,
	Button,
	celebrate,
	cn,
	EmptyState,
	notify,
	seriesColors,
	shake,
	sparkle,
	useMotionSettings,
	useTheme,
} from '@sharablework/ui';
import { IconCheck, IconLock } from '@tabler/icons-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { AccessGate } from '../actions/AccessGate.tsx';
import { useOpenAccessRequest } from '../actions/access-request-ctx.tsx';
import { DesignHandle, InspectHandle } from '../DesignHandle.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { referenceLabels } from '../fields/FieldEditor.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { RichFieldEditor as FieldEditor } from '../fields/RichFieldEditor.tsx';
import { type EditResult, markFresh, useRecordEditor } from '../mutations.ts';
import { canEditRecord } from '../permissions.ts';
import { recordTitle } from '../util.ts';
import { DetailSkeleton, fieldsSections } from './Detail.tsx';

/** `refuse` (§7.9.3): once a refused form has drawn its messages, the fields they are about shake. */
function shakeInvalid(el: HTMLElement | null) {
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			const bad = el?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [];
			Array.from(bad)
				.slice(0, 6)
				.forEach((x) => {
					shake(x.closest('[data-field]') ?? x);
				});
		}),
	);
}

/** A save that didn't work, as the error the form maps back onto its fields. */
function failure(r: EditResult, fallback: string): ApiError {
	return new ApiError(
		{
			type: 'about:blank',
			title: r.error ?? fallback,
			status: 422,
			errors: Object.entries(r.fieldErrors ?? {}).map(([path, message]) => ({ path, message, code: 'invalid' })),
		},
		r.trail,
	);
}

const spanClass = (span: number) =>
	span >= 12 ? 'sm:col-span-12' : span >= 8 ? 'sm:col-span-8' : span <= 4 ? 'sm:col-span-4' : 'sm:col-span-6';

export function FormView({ recordType, id }: { recordType: string; id?: string }) {
	const env = useRuntimeEnv();
	const location = useLocation();
	const rt = env.runtime.recordTypes[recordType];
	const q = useRecord(env.source, recordType, id);
	if (!rt) return <EmptyState title="This form isn't part of the app" />;
	if (id && q.isPending) return <DetailSkeleton />;
	if (id && !q.data) return <EmptyState title="This record isn't here" description={q.error?.message} />;
	return <RecordForm key={id ?? `new-${location.key}`} rt={rt} row={q.data} />;
}

function RecordForm({ rt, row }: { rt: ResolvedRecordType; row?: RecordRow }) {
	const env = useRuntimeEnv();
	const openAccessRequest = useOpenAccessRequest();
	const navigate = useNavigate();
	const mode = row ? 'edit' : 'create';
	const canSubmit = mode === 'create' ? rt.operations.create : canEditRecord(rt, row?.id);
	const submitDisabledReason = canSubmit
		? undefined
		: mode === 'create'
			? `You have view-only access and can't add ${rt.pluralLabel.toLowerCase()}.`
			: `You have view-only access and can't change this ${rt.label.toLowerCase()}.`;
	const formView = viewFor(env.runtime, rt.name, 'form')?.view as FormViewDef | undefined;
	const initial = useMemo(() => toFormValues(rt, row), [rt, row]);
	const form = useRecordForm(rt, mode, initial, env.runtime.timeZone, { recordId: row?.id });
	const editor = useRecordEditor(rt, formView?.name);
	const [busy, setBusy] = useState(false);
	const byName = new Map(rt.fields.map((f) => [f.name, f]));
	const sections = fieldsSections(formView?.sections, rt).filter((s) => s.kind === 'fields');
	const placed = new Set(
		sections.flatMap((s) => (s.kind === 'fields' ? s.layout.rows.flatMap((r) => r.cells.map((c) => c.field)) : [])),
	);
	if (!formView?.sections?.length && rt.fields[0]) placed.delete(rt.fields[0].name);
	// Fields the form doesn't place but the person must fill in still appear, first when it's the title.
	const missing = rt.fields.filter(
		(f) =>
			!placed.has(f.name) && (mode === 'create' ? f.createable : f.updateable) && (f.required || f === rt.fields[0]),
	);
	const fieldsOf = (s: (typeof sections)[number]) =>
		s.kind === 'fields' ? s.layout.rows.flatMap((r) => r.cells.flatMap((c) => (c.field ? [c.field] : []))) : [];
	const stepFields = sections.map(fieldsOf);
	if (stepFields.length && missing.length) stepFields[0].unshift(...missing.map((f) => f.name));
	const stepped = Boolean(formView?.steps) && sections.length > 1;
	const [step, setStepNow] = useState(0);
	// Steps slide in from the side moved towards (§7.9.3).
	const [stepDir, setStepDir] = useState(0);
	const setStep = (i: number) => {
		setStepDir(i > step ? 1 : i < step ? -1 : 0);
		setStepNow(i);
	};
	const formRef = useRef<HTMLFormElement>(null);
	const motion = useMotionSettings();
	const last = sections.length - 1;
	const next = () => {
		if (form.check(stepFields[step])) setStep(Math.min(step + 1, last));
		else shakeInvalid(formRef.current);
	};

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		if (!canSubmit) return;
		if (stepped && step < last) return next();
		if (stepped) {
			const bad = stepFields.findIndex((names) => !form.check(names));
			if (bad >= 0) {
				setStep(bad);
				shakeInvalid(formRef.current);
				return;
			}
		}
		if (!form.check()) {
			shakeInvalid(formRef.current);
			return;
		}
		setBusy(true);
		try {
			let saved: RecordRow;
			if (row) {
				const r = await editor.save(row, form.payload(), undefined, { quiet: true });
				if (!r.ok || !r.row) throw failure(r, "Couldn't save");
				saved = r.row;
			} else {
				const r = await editor.create(form.payload());
				if (!r.ok || !r.row) throw failure(r, "Couldn't add it");
				saved = r.row;
				markFresh(saved.id);
			}
			const after = formView?.afterSubmit;
			if (motion.celebrate) sparkle(formRef.current?.querySelector('button[type="submit"]'));
			notify(after?.message ?? `Saved ${recordTitle(rt, saved)}`, { tone: 'success' });
			const list = viewFor(env.runtime, rt.name, 'list');
			if (after?.go === 'list' && list) navigate(env.viewPath(list.view.name), { replace: true });
			else if (after?.go === 'another' && !row)
				navigate(env.newPath(rt.name), { replace: true, state: { again: Date.now() } });
			else if (list && !row) navigate(`${env.viewPath(list.view.name)}?open=${rt.name}:${saved.id}`, { replace: true });
			else navigate(env.recordPath(rt.name, saved.id), { replace: true });
		} catch (err) {
			form.showError(err);
			shakeInvalid(formRef.current);
			// Builders in the preview can see where the save stopped, on the app's machine.
			const trail = err instanceof ApiError ? err.trail : undefined;
			const why = trail ? env.trailHref?.(trail) : undefined;
			if (trail && (env.inspect?.openTrail || why))
				notify("Couldn't save", {
					tone: 'danger',
					description: err instanceof Error ? err.message : undefined,
					action: {
						label: 'See why',
						onClick: () => (env.inspect?.openTrail ? env.inspect.openTrail(trail) : why && navigate(why)),
					},
				});
			if (stepped && err instanceof ApiError) {
				const at = stepFields.findIndex((names) => err.errors.some((x) => names.includes(x.path)));
				if (at >= 0) setStep(at);
			}
		} finally {
			setBusy(false);
		}
	};

	const cell = (f: ResolvedField) => {
		const s = form.states.get(f.name);
		if (!s?.visible) return null;
		if (!s.editable) {
			if (!canSubmit) {
				if (mode === 'create' && !f.createable) return null;
				return (
					<FieldEditor
						field={f}
						value={form.values[f.name]}
						onChange={() => {}}
						disabled
						required={s.required}
						labels={row ? referenceLabels(row[f.name]) : undefined}
					/>
				);
			}
			if (mode === 'create') return null;
			return (
				<div className="flex flex-col gap-1.5">
					<span className="text-[13px] font-medium">{f.label}</span>
					<FieldValue field={f} value={row?.[f.name]} />
				</div>
			);
		}
		return (
			<FieldEditor
				field={f}
				value={form.values[f.name]}
				onChange={(v) => form.setValue(f.name, v)}
				required={s.required}
				error={s.error}
				labels={row ? referenceLabels(row[f.name]) : undefined}
			/>
		);
	};

	const titleOf = (i: number) => sections[i]?.label || `Step ${i + 1}`;
	const submitLabel = formView?.submitLabel ?? (row ? 'Save changes' : `Add ${rt.label.toLowerCase()}`);
	const submitButton = (
		<Button
			type="submit"
			variant="primary"
			disabled={!canSubmit}
			loading={busy}
			data-inspect-action={formView ? `view:${formView.name}` : `recordType:${rt.name}`}
			data-inspect-label={submitLabel}
			data-inspect-role="Submit button"
			data-inspect-focus="submit-button"
		>
			{submitLabel}
		</Button>
	);
	return (
		<form ref={formRef} onSubmit={submit} className="mx-auto flex w-full max-w-3xl flex-col gap-5" noValidate>
			<div className="flex items-start justify-between gap-3">
				<h1 className="ui-title [--ui-title-base:1.5rem]">
					{row ? `Edit ${recordTitle(rt, row)}` : `New ${rt.label.toLowerCase()}`}
				</h1>
				<div className="flex items-center gap-1.5">
					<DesignHandle target={{ kind: 'form', recordType: rt.name, view: formView?.name }} label="Edit form" />
					<InspectHandle
						blockRef={formView ? `view:${formView.name}` : `recordType:${rt.name}`}
						label={formView?.label ?? rt.label}
					/>
				</div>
			</div>
			{submitDisabledReason && (
				<Alert
					tone="info"
					icon={<IconLock className="size-4 shrink-0" />}
					title="View-only access"
					description={submitDisabledReason}
					actions={
						openAccessRequest ? (
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => openAccessRequest({ reason: submitDisabledReason, actionLabel: submitLabel })}
							>
								Request access
							</Button>
						) : undefined
					}
				/>
			)}
			{form.formError && (
				<p
					role="alert"
					className="animate-enter rounded-ui bg-danger-soft px-4 py-3 text-sm font-medium text-danger-text"
				>
					{form.formError}
				</p>
			)}
			{stepped && (
				<ol className="flex flex-wrap items-center gap-2" aria-label="Steps">
					{sections.map((_, i) => (
						<li key={`st${i}`} className="flex items-center gap-2">
							<button
								type="button"
								disabled={i > step}
								onClick={() => i < step && setStep(i)}
								aria-current={i === step ? 'step' : undefined}
								className={cn(
									'flex items-center gap-2 rounded-full px-1 text-sm',
									i === step ? 'font-semibold text-fg' : i < step ? 'text-accent' : 'text-muted',
								)}
							>
								<span
									className={cn(
										'flex size-6 items-center justify-center rounded-full border text-xs tabular',
										'transition-colors duration-300',
										i < step && 'border-primary bg-primary text-on-primary',
										i === step && 'border-primary text-accent',
										i > step && 'border-line',
									)}
								>
									{i < step ? <IconCheck className="size-3.5 animate-pop" /> : i + 1}
								</span>
								{titleOf(i)}
							</button>
							{i < last && (
								<span className="relative h-px w-6 overflow-hidden bg-line">
									<span
										className={cn(
											'absolute inset-0 origin-left bg-primary transition-[scale] duration-500 ease-(--ui-spring-soft)',
											i < step ? 'scale-x-100' : 'scale-x-0',
										)}
									/>
								</span>
							)}
						</li>
					))}
				</ol>
			)}
			{sections.map((s, i) => {
				if (s.kind !== 'fields' || (stepped && i !== step)) return null;
				const extra = i === 0 ? missing : [];
				return (
					<div
						key={`s-${i}`}
						className={stepDir > 0 ? 'animate-from-right' : stepDir < 0 ? 'animate-from-left' : 'animate-enter'}
					>
						<section className="rounded-ui border border-line bg-surface p-5 shadow-ui">
							{s.label && !stepped && <h2 className="mb-4 text-sm font-semibold">{s.label}</h2>}
							<div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-12">
								{extra.map((f) => {
									const content = cell(f);
									return content ? (
										<div key={f.name} className="sm:col-span-12">
											{content}
										</div>
									) : null;
								})}
								{s.layout.rows.flatMap((r, ri) =>
									r.cells.map((c, ci) => {
										const f = c.field ? byName.get(c.field) : undefined;
										const content = f ? cell(f) : null;
										return content ? (
											<div
												key={`${ri}-${ci}`}
												data-field
												className={cn('animate-enter', spanClass(c.span))}
												style={{ animationDelay: `${Math.min(ri * 2 + ci, 10) * 30}ms` }}
											>
												{content}
											</div>
										) : null;
									}),
								)}
							</div>
						</section>
					</div>
				);
			})}
			<div className="flex flex-wrap items-center gap-2">
				{stepped && step > 0 && (
					<Button variant="secondary" onClick={() => setStep(step - 1)}>
						Back
					</Button>
				)}
				{stepped && step < last ? (
					<Button variant="primary" onClick={next}>
						Next
					</Button>
				) : submitDisabledReason ? (
					<AccessGate reason={submitDisabledReason} actionLabel={submitLabel}>
						{submitButton}
					</AccessGate>
				) : (
					submitButton
				)}
				<Button variant="ghost" onClick={() => navigate(-1)}>
					Cancel
				</Button>
			</div>
		</form>
	);
}

/** A form block on a page (§7.3): on a page shared on its own (a public form) it posts to the form endpoint. */
export function PageForm({ page, formView, title }: { page: string; formView: string; title?: string }) {
	const env = useRuntimeEnv();
	const shared = env.runtime.forms?.[formView];
	const view = (shared?.view ?? env.runtime.views[formView])?.view as FormViewDef | undefined;
	const rt = shared?.recordType ?? (view ? env.runtime.recordTypes[view.recordType] : undefined);
	const [round, setRound] = useState(0);
	const [done, setDone] = useState<string>();
	const motion = useMotionSettings();
	const { theme, scheme } = useTheme();
	useEffect(() => {
		if (done && motion.celebrate) celebrate(undefined, seriesColors(theme, scheme, 5));
	}, [done, motion.celebrate, theme, scheme]);
	if (view?.kind !== 'form' || !rt) return <p className="text-sm text-muted">This form isn't available to you.</p>;
	if (done)
		return (
			<Appear>
				<div className="flex flex-col items-center gap-3 rounded-ui border border-line bg-surface px-6 py-10 text-center shadow-ui">
					<span className="flex size-12 animate-pop items-center justify-center rounded-full bg-soft text-on-soft">
						<svg
							viewBox="0 0 24 24"
							className="size-6"
							fill="none"
							stroke="currentColor"
							strokeWidth={2.4}
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden
						>
							<path d="M5 12.5l4.5 4.5L19 7.5" className="animate-draw" style={{ strokeDasharray: 24 }} />
						</svg>
					</span>
					<p className="text-base font-semibold">{done}</p>
					<Button
						variant="secondary"
						size="sm"
						onClick={() => {
							setDone(undefined);
							setRound((n) => n + 1);
						}}
					>
						Send another
					</Button>
				</div>
			</Appear>
		);
	return (
		<PageFormBody
			key={round}
			rt={rt}
			view={view}
			title={title}
			allowCreate={Boolean(shared)}
			submit={async (values) => {
				if (shared) {
					const r = await api.post<{ message: string }>(`${env.source.base}/_forms/${page}/${formView}`, { values });
					return r.message;
				}
				return undefined;
			}}
			onDone={(message) => setDone(message ?? view.afterSubmit?.message ?? 'Thank you. We have it.')}
		/>
	);
}

function PageFormBody({
	rt,
	view,
	title,
	allowCreate,
	submit,
	onDone,
}: {
	rt: ResolvedRecordType;
	view: FormViewDef;
	title?: string;
	allowCreate?: boolean;
	submit: (values: Record<string, unknown>) => Promise<string | undefined>;
	onDone: (message?: string) => void;
}) {
	const env = useRuntimeEnv();
	const openAccessRequest = useOpenAccessRequest();
	const canSubmit = Boolean(allowCreate) || rt.operations.create;
	const disabledReason = canSubmit
		? undefined
		: `You have view-only access and can't add ${rt.pluralLabel.toLowerCase()}.`;
	const initial = useMemo(() => toFormValues(rt, undefined), [rt]);
	const form = useRecordForm(rt, 'create', initial, env.runtime.timeZone, { allowCreate });
	const editor = useRecordEditor(rt);
	const [busy, setBusy] = useState(false);
	const formRef = useRef<HTMLFormElement>(null);
	const byName = new Map(rt.fields.map((f) => [f.name, f]));
	const cells = view.sections.flatMap((s) =>
		s.kind === 'fields' ? s.layout.rows.flatMap((r) => r.cells.flatMap((c) => (c.field ? [c] : []))) : [],
	);
	const submitLabel = view.submitLabel ?? 'Send';
	const submitBtn = (
		<Button
			type="submit"
			variant="primary"
			disabled={!canSubmit}
			loading={busy}
			size="lg"
			data-inspect-action={`view:${view.name}`}
			data-inspect-label={submitLabel}
			data-inspect-role="Submit button"
			data-inspect-focus="submit-button"
		>
			{submitLabel}
		</Button>
	);
	return (
		<form
			ref={formRef}
			noValidate
			className="flex flex-col gap-5 rounded-ui border border-line bg-surface p-5 shadow-ui"
			onSubmit={async (e) => {
				e.preventDefault();
				if (!canSubmit) return;
				if (!form.check()) {
					shakeInvalid(formRef.current);
					return;
				}
				setBusy(true);
				try {
					const message = await submit(form.payload());
					if (message === undefined) {
						const r = await editor.create(form.payload());
						if (!r.ok) throw new Error(r.error);
					}
					onDone(message);
				} catch (err) {
					form.showError(err);
					shakeInvalid(formRef.current);
				} finally {
					setBusy(false);
				}
			}}
		>
			{(title ?? view.label) && <h2 className="text-base font-semibold">{title ?? view.label}</h2>}
			{disabledReason && (
				<Alert
					tone="info"
					icon={<IconLock className="size-4 shrink-0" />}
					title="View-only access"
					description={disabledReason}
					actions={
						openAccessRequest ? (
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() =>
									openAccessRequest({ reason: disabledReason, actionLabel: title ?? view.label ?? view.submitLabel })
								}
							>
								Request access
							</Button>
						) : undefined
					}
				/>
			)}
			{form.formError && (
				<p role="alert" className="rounded-control bg-danger-soft px-3 py-2 text-sm font-medium text-danger-text">
					{form.formError}
				</p>
			)}
			<div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-12">
				{cells.map((c, i) => {
					const f = c.field ? byName.get(c.field) : undefined;
					const s = f ? form.states.get(f.name) : undefined;
					if (!f || !s?.visible) return null;
					if (!s.editable && (canSubmit || !f.createable)) return null;
					return (
						<div
							key={c.field}
							data-field
							className={cn('animate-enter', spanClass(c.span))}
							style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}
						>
							<FieldEditor
								field={f}
								value={form.values[f.name]}
								onChange={(v) => form.setValue(f.name, v)}
								disabled={!s.editable}
								required={s.required}
								error={s.error}
							/>
						</div>
					);
				})}
			</div>
			<div>
				{disabledReason ? (
					<AccessGate reason={disabledReason} actionLabel={view.submitLabel ?? 'Send'}>
						{submitBtn}
					</AccessGate>
				) : (
					submitBtn
				)}
			</div>
		</form>
	);
}
