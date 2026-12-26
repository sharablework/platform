/**
 * A record (§7.9.5): a header with the title, status chips and main actions; fields in two columns on wide screens,
 * each editable where it stands (§7.9.2); related records as compact lists; and its history as a timeline at the
 * end. The same body shows on the full page and in the peek panel beside a list.
 */

import type { DetailViewDef, ResolvedField, ResolvedRecordType, Section } from '@sharablework/metadata';
import { api, type RecordRow, useRecord, useRecordHistory, viewFor, visibleFields } from '@sharablework/renderer';
import { Button, Chip, Confirm, cn, EmptyState, Expand, notify, Skeleton, Timeline, Tooltip } from '@sharablework/ui';
import {
	IconArrowBackUp,
	IconChevronDown,
	IconHistory,
	IconLock,
	IconMessageCircle,
	IconPencil,
	IconSend,
	IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ActionButtons } from '../actions/ActionButtons.tsx';

const LifecycleBar = lazy(() => import('./LifecycleBar.tsx').then((m) => ({ default: m.LifecycleBar })));
const FileFieldDetail = lazy(() => import('../fields/RichFields.tsx').then((m) => ({ default: m.FileFieldDetail })));
const RichTextFieldDetail = lazy(() =>
	import('../fields/RichFields.tsx').then((m) => ({ default: m.RichTextFieldDetail })),
);
const JsonFieldDetail = lazy(() => import('../fields/RichFields.tsx').then((m) => ({ default: m.JsonFieldDetail })));

import { ComponentFrame } from '../ComponentFrame.tsx';
import { DesignHandle, InspectHandle } from '../DesignHandle.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { referenceLabels } from '../fields/FieldEditor.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { RichFieldEditor as FieldEditor } from '../fields/RichFieldEditor.tsx';
import { ListView } from '../list/ListView.tsx';
import { useRecordEditor } from '../mutations.ts';
import { canDeleteComment, canEditRecord, canPostComment, fieldReadOnlyReason } from '../permissions.ts';
import { recordTitle, relativeTime } from '../util.ts';
import { OP_WORDS } from '../words.ts';

export function fieldsSections(sections: Section[] | undefined, rt: ResolvedRecordType): Section[] {
	if (sections?.length) return sections;
	return [
		{
			kind: 'fields',
			layout: { columns: 12, rows: rt.fields.slice(1).map((f) => ({ cells: [{ field: f.name, span: 6 }] })) },
		} as Section,
		{ kind: 'history' } as Section,
	];
}

/** The full record page. */
export function DetailView({ recordType, id }: { recordType: string; id: string }) {
	const env = useRuntimeEnv();
	const rt = env.runtime.recordTypes[recordType];
	const q = useRecord(env.source, recordType, id);
	const list = viewFor(env.runtime, recordType, 'list');
	if (!rt) return <EmptyState title="This page isn't part of the app" description="It may have been removed." />;
	if (q.isPending) return <DetailSkeleton />;
	if (q.error || !q.data)
		return (
			<EmptyState
				title="This record isn't here"
				description="It may have been deleted, or you may not have access to it."
				action={
					list ? (
						<Button asChild variant="secondary" size="sm">
							<Link to={env.viewPath(list.view.name)}>Back to {rt.pluralLabel.toLowerCase()}</Link>
						</Button>
					) : undefined
				}
			/>
		);
	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
			{list && (
				<nav aria-label="Breadcrumb" className="text-sm text-muted">
					<Link to={env.viewPath(list.view.name)} className="hover:text-fg hover:underline">
						{rt.pluralLabel}
					</Link>
					<span className="mx-1.5">/</span>
					<span className="text-fg">{recordTitle(rt, q.data)}</span>
				</nav>
			)}
			<RecordBody rt={rt} row={q.data} />
		</div>
	);
}

export function DetailSkeleton() {
	return (
		<div className="mx-auto flex w-full max-w-5xl flex-col gap-5" role="status" aria-busy aria-label="Loading">
			<Skeleton className="h-7 w-72" />
			<div className="flex gap-2">
				<Skeleton className="h-5 w-20" />
				<Skeleton className="h-5 w-24" />
			</div>
			<div className="grid grid-cols-1 gap-4 rounded-ui border border-line bg-surface p-5 sm:grid-cols-2">
				{Array.from({ length: 6 }, (_, i) => (
					<div key={`s${i}`} className="space-y-2">
						<Skeleton className="h-3 w-20" />
						<Skeleton className="h-4 w-40" />
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * The record's header and sections; `compact` in the peek panel. Lists of related records keep their state in the
 * address under `<scope>.s<section>` (§11.6.5); the peek panel's scope is `peek`, cleared as it closes or moves on.
 */
export function RecordBody({
	rt,
	row,
	compact,
	scope,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	compact?: boolean;
	scope?: string;
}) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const editor = useRecordEditor(rt);
	const detail = viewFor(env.runtime, rt.name, 'detail');
	const view = detail?.view as DetailViewDef | undefined;
	const byName = new Map(rt.fields.map((f) => [f.name, f]));
	const badges = (view?.header?.badges ?? []).map((n) => byName.get(n)).filter((f): f is ResolvedField => Boolean(f));
	const titleField = 'field' in rt.display.title ? byName.get(rt.display.title.field) : undefined;
	const list = viewFor(env.runtime, rt.name, 'list');
	const deleted = Boolean(row.archived_at);
	const viewOnly = !deleted && !canEditRecord(rt, row.id);
	return (
		<article className="flex flex-col gap-5" aria-label={recordTitle(rt, row)}>
			<header className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-2">
					{titleField && !fieldReadOnlyReason(rt, titleField, { id: row.id, archived: deleted }) ? (
						<EditableTitle rt={rt} row={row} field={titleField} compact={compact} />
					) : (
						<h1
							className={cn('ui-title', compact ? '[--ui-title-base:1.125rem]' : '[--ui-title-base:1.5rem]')}
							style={compact ? { viewTransitionName: 'ui-hero' } : undefined}
						>
							{recordTitle(rt, row)}
						</h1>
					)}
					{(badges.length > 0 || deleted || viewOnly) && (
						<div className="flex flex-wrap items-center gap-1.5">
							{badges.map((f) => (
								<FieldValue key={f.name} field={f} value={row[f.name]} record={row} />
							))}
							{deleted && <Chip color="red">Deleted</Chip>}
							{viewOnly && (
								<Tooltip label="You can view this record, not change it">
									<Chip color="slate">
										<IconLock className="size-3" aria-hidden />
										View only
									</Chip>
								</Tooltip>
							)}
						</div>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					<DesignHandle target={{ kind: 'detail', recordType: rt.name, view: detail?.view.name }} label="Edit page" />
					<InspectHandle
						blockRef={detail ? `view:${detail.view.name}` : `recordType:${rt.name}`}
						label={detail?.view.label ?? rt.label}
					/>
					{deleted ? (
						rt.operations.delete && (
							<Button variant="secondary" onClick={() => void editor.restore(row)}>
								<IconArrowBackUp className="size-4" /> Restore
							</Button>
						)
					) : (
						<>
							<ActionButtons recordType={rt.name} id={row.id} record={row} size={compact ? 'sm' : 'md'} />
							{rt.operations.delete && (
								<Tooltip label="Delete">
									<Button
										variant="danger-ghost"
										size={compact ? 'icon-sm' : 'icon'}
										aria-label="Delete"
										onClick={async () => {
											if (await editor.remove(row)) {
												if (!compact) navigate(list ? env.viewPath(list.view.name) : '..');
											}
										}}
									>
										<IconTrash className="size-4" />
									</Button>
								</Tooltip>
							)}
						</>
					)}
				</div>
			</header>
			{rt.lifecycle && !deleted && (
				<Suspense fallback={<Skeleton className="h-16 w-full" />}>
					<LifecycleBar rt={rt} row={row} lifecycle={rt.lifecycle} />
				</Suspense>
			)}
			{fieldsSections(view?.sections, rt).map((s, i) => (
				<div
					key={`${s.kind}-${i}`}
					className="animate-enter"
					style={{ animationDelay: `${Math.min(i + 1, 6) * 40}ms` }}
				>
					<DetailSection section={s} rt={rt} row={row} compact={compact} scope={scope ? `${scope}.s${i}` : `s${i}`} />
				</div>
			))}
		</article>
	);
}

function EditableTitle({
	rt,
	row,
	field,
	compact,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	field: ResolvedField;
	compact?: boolean;
}) {
	const editor = useRecordEditor(rt);
	const ref = useRef<HTMLHeadingElement>(null);
	const save = () => {
		const text = ref.current?.textContent?.trim() ?? '';
		if (!text || text === String(row[field.name] ?? '')) {
			if (ref.current) ref.current.textContent = recordTitle(rt, row);
			return;
		}
		void editor.save(row, { [field.name]: text });
	};
	return (
		<h1
			ref={ref}
			contentEditable
			suppressContentEditableWarning
			spellCheck={false}
			aria-label={`${field.label}, editable`}
			onBlur={save}
			onKeyDown={(e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					e.currentTarget.blur();
				}
				if (e.key === 'Escape') {
					e.currentTarget.textContent = recordTitle(rt, row);
					e.currentTarget.blur();
				}
			}}
			className={cn(
				'-mx-1.5 rounded-control px-1.5 font-semibold tracking-tight outline-none transition-colors hover:bg-hover focus:bg-surface focus:ring-3 focus:ring-ring/25',
				compact ? 'text-lg' : 'text-2xl',
			)}
			style={compact ? { viewTransitionName: 'ui-hero' } : undefined}
		>
			{recordTitle(rt, row)}
		</h1>
	);
}

function DetailSection({
	section,
	rt,
	row,
	compact,
	scope,
}: {
	section: Section;
	rt: ResolvedRecordType;
	row: RecordRow;
	compact?: boolean;
	scope: string;
}) {
	const env = useRuntimeEnv();
	const byName = new Map(rt.fields.map((f) => [f.name, f]));
	const visible = useMemo(() => visibleFields(rt, row, env.runtime.timeZone), [rt, row, env.runtime.timeZone]);
	const [open, setOpen] = useState(true);
	if (section.kind === 'fields') {
		const folds = Boolean(section.collapsible);
		const cells = section.layout.rows.flatMap((r, ri) =>
			r.cells.map((c, ci) => ({ key: `${ri}-${ci}`, f: c.field ? byName.get(c.field) : undefined, span: c.span })),
		);
		// The title is in the header, editable there; it isn't repeated as a field.
		const title = 'field' in rt.display.title ? rt.display.title.field : undefined;
		const shown = cells.filter((c) => c.f && visible.has(c.f.name) && c.f.name !== title);
		if (!shown.length) return null;
		return (
			<section className="rounded-ui border border-line bg-surface shadow-ui">
				{(section.label || folds) && (
					<button
						type="button"
						disabled={!folds}
						aria-expanded={open}
						onClick={() => setOpen((o) => !o)}
						className="flex w-full items-center justify-between px-5 pt-4 text-left text-sm font-semibold disabled:cursor-default"
					>
						{section.label ?? 'Details'}
						{folds && (
							<IconChevronDown
								className={cn(
									'size-4 text-muted transition-transform duration-300 ease-(--ui-spring)',
									!open && '-rotate-90',
								)}
							/>
						)}
					</button>
				)}
				<Expand open={open}>
					<dl className={cn('grid grid-cols-1 gap-x-6 gap-y-1 p-3', compact ? 'sm:grid-cols-2' : 'sm:grid-cols-12')}>
						{shown.map(({ key, f, span }) =>
							f ? (
								<InlineField
									key={key}
									rt={rt}
									row={row}
									field={f}
									className={
										compact
											? span >= 8 || f.type === 'longText' || f.type === 'richText'
												? 'sm:col-span-2'
												: undefined
											: span >= 12
												? 'sm:col-span-12'
												: span >= 8
													? 'sm:col-span-8'
													: span <= 4
														? 'sm:col-span-4'
														: 'sm:col-span-6'
									}
								/>
							) : null,
						)}
					</dl>
				</Expand>
			</section>
		);
	}
	if (section.kind === 'related') {
		const list = section.listView
			? env.runtime.views[section.listView]
			: viewFor(env.runtime, section.recordType, 'list');
		if (!list) return null;
		return (
			<section className="rounded-ui border border-line bg-surface p-4 shadow-ui">
				<ListView
					resolved={list}
					title={section.label}
					extraFilter={{ field: section.via, op: 'eq', value: row.id }}
					embedded
					scope={scope}
				/>
			</section>
		);
	}
	if (section.kind === 'history')
		return <HistorySection rt={rt} id={row.id} label={section.label} version={row.version} />;
	if (section.kind === 'comments') return <CommentsSection rt={rt} id={row.id} label={section.label} />;
	if (section.kind === 'component')
		return (
			<section className="rounded-ui border border-line bg-surface p-4 shadow-ui">
				<ComponentFrame name={section.component} props={section.props} record={row} />
			</section>
		);
	return null;
}

/**
 * A field on a record page: its value, which turns into its editor on click and saves when left (§7.9.2). Clicking
 * the value starts editing; for the keyboard and screen readers, an edit button sits beside it (a value can hold
 * links, so the value itself is never a button).
 */
export function InlineField({
	rt,
	row,
	field,
	className,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	field: ResolvedField;
	className?: string;
}) {
	const editor = useRecordEditor(rt);
	const [editing, setEditing] = useState(false);
	const [error, setError] = useState<string>();
	const pending = useRef<{ value: unknown; display?: unknown; changed: boolean }>({ value: null, changed: false });
	const locked = fieldReadOnlyReason(rt, field, { id: row.id, archived: Boolean(row.archived_at) });
	// Only the field that was saved tints and shows its check (§7.9.3).
	const [saved, setSaved] = useState<number>();
	const start = () => {
		if (locked) return;
		pending.current = { value: row[field.name], changed: false };
		setError(undefined);
		setEditing(true);
	};
	const finish = async (how: string) => {
		setEditing(false);
		if (how === 'escape' || !pending.current.changed) return;
		const { value, display } = pending.current;
		pending.current = { value: null, changed: false };
		const r = await editor.save(row, { [field.name]: value }, { [field.name]: display ?? value }, { quiet: true });
		setError(r.ok ? undefined : (r.fieldErrors?.[field.name] ?? r.error));
		if (r.ok) setSaved(Date.now());
	};
	return (
		<div
			className={cn('group/f relative flex min-h-14 flex-col justify-center rounded-control px-2 py-1.5', className)}
		>
			<dt className="flex items-center gap-1 text-xs font-medium text-muted">
				{field.label}
				{locked && (
					<Tooltip label={locked}>
						<IconLock className="size-3 opacity-50 transition-opacity group-hover/f:opacity-100" aria-label={locked} />
					</Tooltip>
				)}
			</dt>
			<dd className="mt-0.5 min-h-7 text-sm">
				{editing ? (
					<FieldEditor
						inline
						field={field}
						value={row[field.name]}
						labels={referenceLabels(row[field.name])}
						error={error}
						onChange={(v, d) => {
							pending.current = { value: v, display: d, changed: true };
						}}
						onDone={(how) => void finish(how)}
					/>
				) : (
					// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a mouse shortcut; the edit button beside it is the keyboard's way in
					<div
						onClick={(e) => {
							if ((e.target as HTMLElement).closest('a')) return;
							start();
						}}
						className={cn(
							'relative -mx-1.5 flex min-h-7 items-center gap-2 rounded-control px-1.5 transition-colors',
							!locked && 'cursor-text hover:bg-hover',
							error && 'animate-shake bg-danger-soft ring-2 ring-danger',
						)}
					>
						{saved && (
							<span key={saved} className="pointer-events-none absolute inset-0 rounded-control animate-flash" />
						)}
						{!field.renderer &&
						!field.mask &&
						row[field.name] !== null &&
						row[field.name] !== undefined &&
						row[field.name] !== '' &&
						field.type === 'file' ? (
							<div className="min-w-0 flex-1">
								<Suspense fallback={<Skeleton className="h-12 w-48" />}>
									<FileFieldDetail value={row[field.name]} />
								</Suspense>
							</div>
						) : !field.renderer &&
							!field.mask &&
							row[field.name] !== null &&
							row[field.name] !== undefined &&
							row[field.name] !== '' &&
							field.type === 'richText' ? (
							<div className="min-w-0 flex-1">
								<Suspense fallback={<Skeleton className="h-10 w-full" />}>
									<RichTextFieldDetail
										text={
											typeof row[field.name] === 'object' && row[field.name] && 'value' in (row[field.name] as object)
												? String((row[field.name] as { value: unknown }).value)
												: String(row[field.name])
										}
									/>
								</Suspense>
							</div>
						) : !field.renderer &&
							!field.mask &&
							row[field.name] !== null &&
							row[field.name] !== undefined &&
							field.type === 'json' ? (
							<div className="min-w-0 flex-1">
								<Suspense fallback={<Skeleton className="h-12 w-full" />}>
									<JsonFieldDetail value={row[field.name]} />
								</Suspense>
							</div>
						) : (
							<FieldValue field={field} value={row[field.name]} record={row} className="min-w-0 flex-1" />
						)}
						{saved && <Confirm key={`c${saved}`} className="shrink-0" />}
						{!locked && (
							<button
								type="button"
								onClick={(e) => {
									e.stopPropagation();
									start();
								}}
								className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded text-muted opacity-0 hover:bg-surface hover:text-fg group-hover/f:opacity-100 focus-visible:opacity-100"
							>
								<IconPencil className="size-3.5" aria-hidden />
								<span className="sr-only">Change {field.label}</span>
							</button>
						)}
					</div>
				)}
				{error && !editing && <p className="mt-1 animate-enter text-xs font-medium text-danger-text">{error}</p>}
			</dd>
		</div>
	);
}

function HistorySection({
	rt,
	id,
	label,
	version,
}: {
	rt: ResolvedRecordType;
	id: string;
	label?: string;
	version: number;
}) {
	const env = useRuntimeEnv();
	const q = useRecordHistory(env.source, rt.name, id);
	const [all, setAll] = useState(false);
	void version;
	const who = (principal: string) => {
		if (principal.startsWith('sync:')) return 'the sync';
		const m = principal.startsWith('member:')
			? env.runtime.members.find((x) => `member:${x.id}` === principal)
			: undefined;
		return m?.displayName ?? (principal === 'system' ? 'Sharable' : 'Someone');
	};
	const labelOf = (n: string) => rt.fields.find((f) => f.name === n)?.label ?? n;
	const items = q.data?.items ?? [];
	const shown = all ? items : items.slice(0, 6);
	return (
		<section className="rounded-ui border border-line bg-surface p-5 shadow-ui">
			<h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
				<IconHistory className="size-4 text-muted" />
				{label ?? 'History'}
			</h2>
			{q.isPending ? (
				<div className="space-y-3">
					<Skeleton className="h-4 w-56" />
					<Skeleton className="h-4 w-40" />
				</div>
			) : (
				<>
					<Timeline>
						{shown.map((h, i) => (
							<Timeline.Item key={h.id} index={i} title={`${OP_WORDS[h.operation]} by ${who(h.principal)}`}>
								{h.operation === 'update' && h.changed.length > 0 && (
									<span>{h.changed.map(labelOf).join(', ')} · </span>
								)}
								<time dateTime={h.at} title={new Date(h.at).toLocaleString()}>
									{relativeTime(h.at)}
								</time>
								{h.trail && (env.inspect?.openTrail || env.trailHref) && (
									<>
										{' · '}
										{env.inspect?.openTrail ? (
											<button
												type="button"
												onClick={() => env.inspect?.openTrail?.(h.trail as string)}
												className="text-accent underline-offset-4 hover:underline"
											>
												See how this was saved
											</button>
										) : (
											<a href={env.trailHref?.(h.trail)} className="text-accent underline-offset-4 hover:underline">
												See how this was saved
											</a>
										)}
									</>
								)}
							</Timeline.Item>
						))}
					</Timeline>
					{items.length > 6 && !all && (
						<Button variant="link" size="sm" className="mt-3" onClick={() => setAll(true)}>
							Show all {items.length} changes
						</Button>
					)}
				</>
			)}
		</section>
	);
}

interface RecordCommentItem {
	id: string;
	authorMemberId: string;
	authorName: string;
	body: string;
	createdAt: string;
}

function CommentsSection({ rt, id, label }: { rt: ResolvedRecordType; id: string; label?: string }) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [draftBody, setDraftBody] = useState('');
	const endpoint = `${env.source.base}/${rt.name}/${id}/_comments`;
	const headers = env.source.as ? { 'sharable-preview-as': env.source.as } : undefined;
	const queryKey = ['comments', env.source.key, rt.name, id, env.source.as ?? null];
	const canComment = canPostComment(env.runtime);

	const q = useQuery({
		queryKey,
		queryFn: () => api.get<{ items: RecordCommentItem[] }>(endpoint, { headers }),
	});

	const post = useMutation({
		mutationFn: (body: string) => api.post<RecordCommentItem>(endpoint, { body }, { headers }),
		onSuccess: () => {
			setDraftBody('');
			void qc.invalidateQueries({ queryKey });
		},
		onError: (e: unknown) => {
			notify("Couldn't post comment", { tone: 'danger', description: e instanceof Error ? e.message : String(e) });
		},
	});

	const remove = useMutation({
		mutationFn: (commentId: string) => api.delete(`${endpoint}/${commentId}`, { headers }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey });
		},
		onError: (e: unknown) => {
			notify("Couldn't delete comment", { tone: 'danger', description: e instanceof Error ? e.message : String(e) });
		},
	});

	const items = q.data?.items ?? [];
	const submit = () => {
		if (!canComment) return;
		const trimmed = draftBody.trim();
		if (!trimmed || post.isPending) return;
		post.mutate(trimmed);
	};

	const postBtn = (
		<Button size="sm" onClick={submit} disabled={!canComment || !draftBody.trim() || post.isPending}>
			<IconSend className="size-3.5" />
			Post
		</Button>
	);

	return (
		<section className="rounded-ui border border-line bg-surface p-5 shadow-ui">
			<h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
				<IconMessageCircle className="size-4 text-muted" />
				{label ?? 'Comments'}
				{items.length > 0 && <span className="text-xs font-normal text-muted">({items.length})</span>}
			</h2>
			{q.isPending ? (
				<div className="space-y-3">
					<Skeleton className="h-4 w-56" />
					<Skeleton className="h-4 w-40" />
				</div>
			) : (
				<div className="space-y-3">
					{items.length === 0 ? (
						<p className="text-sm text-muted">
							{canComment ? 'No comments yet. Mention teammates with @email.' : 'No comments yet.'}
						</p>
					) : (
						<ul className="space-y-3">
							{items.map((c) => {
								const allowDelete = canDeleteComment(c.authorMemberId, env.runtime);
								return (
									<li key={c.id} className="group rounded-control border border-line bg-subtle/40 px-3.5 py-2.5">
										<div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted">
											<span className="font-medium text-ink">{c.authorName}</span>
											<div className="flex items-center gap-2">
												<time dateTime={c.createdAt} title={new Date(c.createdAt).toLocaleString()}>
													{relativeTime(c.createdAt)}
												</time>
												{allowDelete && (
													<button
														type="button"
														aria-label="Delete comment"
														disabled={remove.isPending}
														onClick={() => remove.mutate(c.id)}
														className="opacity-0 transition-opacity hover:text-danger disabled:opacity-40 group-hover:opacity-100 focus:opacity-100"
													>
														<IconTrash className="size-3.5" />
													</button>
												)}
											</div>
										</div>
										<p className="whitespace-pre-wrap text-sm text-ink">{c.body}</p>
									</li>
								);
							})}
						</ul>
					)}
					<div className="flex items-end gap-2 pt-1">
						<textarea
							rows={2}
							disabled={!canComment}
							value={draftBody}
							onChange={(e) => setDraftBody(e.target.value)}
							onKeyDown={(e) => {
								if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
									e.preventDefault();
									submit();
								}
							}}
							placeholder={
								canComment
									? 'Write a comment… (mention with @email, ⌘Enter to send)'
									: 'Sign in as a workspace member to post comments'
							}
							className="min-h-[60px] flex-1 resize-y rounded-control border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-ring/25 disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60"
						/>
						{canComment ? postBtn : <Tooltip label="Sign in as a workspace member to post comments">{postBtn}</Tooltip>}
					</div>
				</div>
			)}
		</section>
	);
}
