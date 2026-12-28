/**
 * Reverse-chronological Activity / Communications Timeline (`ListMode: 'feed'`):
 * renders records along `@sharablework/ui`'s vertical `<Timeline>` with channel icons (Email vs Meeting note),
 * sender/actor, relative + exact timestamps, preview excerpt, metadata chips, and click-to-peek.
 */
import type { ResolvedField } from '@sharablework/metadata';
import { useRecords } from '@sharablework/renderer';
import { Chip, EmptyState, Skeleton, Timeline } from '@sharablework/ui';
import { IconClock, IconMail, IconNotes, IconVideo } from '@tabler/icons-react';
import { useEffect, useMemo } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle, relativeTime } from '../util.ts';
import type { ModeProps } from './cards.tsx';

function excerptOf(raw: unknown): string {
	if (raw === null || raw === undefined) return '';
	const text =
		typeof raw === 'object' && 'value' in (raw as object)
			? String((raw as { value: unknown }).value ?? '')
			: String(raw);
	return text
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/[*_`[\]]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function channelIcon(kindRaw: unknown) {
	const s = String(kindRaw ?? '').toLowerCase();
	if (s.includes('mail') || s.includes('email')) return <IconMail aria-hidden />;
	if (s.includes('meet') || s.includes('call') || s.includes('video')) return <IconVideo aria-hidden />;
	if (s.includes('note') || s.includes('transcript')) return <IconNotes aria-hidden />;
	return <IconClock aria-hidden />;
}

export function FeedMode({
	rt,
	dateField,
	kindField,
	bodyField,
	actorField,
	metaFields,
	filter,
	search,
	sort,
	empty,
}: ModeProps & {
	dateField: string;
	kindField?: string;
	bodyField?: string;
	actorField?: string;
	metaFields?: string[];
}) {
	const env = useRuntimeEnv();
	const peek = usePeek();
	const sequence = usePeekSequence();

	const effectiveSort = useMemo(
		() => (sort?.length ? sort : [{ field: dateField, direction: 'desc' as const }]),
		[sort, dateField],
	);

	const q = useRecords(env.source, rt.name, {
		filter,
		search: search || undefined,
		sort: effectiveSort,
		limit: 100,
	});
	const rows = q.data?.items ?? [];

	useEffect(
		() =>
			sequence.set(
				rt.name,
				rows.map((r) => r.id),
			),
		[sequence, rt.name, rows],
	);

	const byName = useMemo(() => new Map(rt.fields.map((f) => [f.name, f])), [rt.fields]);
	const kindF = kindField ? byName.get(kindField) : undefined;
	const actorF = actorField ? byName.get(actorField) : undefined;
	const metaFs = useMemo(
		() => (metaFields ?? []).map((n) => byName.get(n)).filter((f): f is ResolvedField => Boolean(f)),
		[metaFields, byName],
	);

	if (q.isPending) {
		return (
			<div className="space-y-4 py-2" role="status" aria-busy aria-label="Loading timeline">
				{Array.from({ length: 4 }, (_, i) => (
					<div key={`f${i}`} className="space-y-1.5 pl-5">
						<Skeleton className="h-4 w-56" />
						<Skeleton className="h-3 w-full max-w-md" />
					</div>
				))}
			</div>
		);
	}

	if (!rows.length) {
		return (
			empty ?? (
				<EmptyState
					icon={<IconClock />}
					title={`No ${rt.pluralLabel.toLowerCase()} yet`}
					description="Matching emails and meeting notes will appear here chronologically."
					className="rounded-ui border border-dashed border-line"
				/>
			)
		);
	}

	return (
		<Timeline className="py-1">
			{rows.map((row, idx) => {
				const title = recordTitle(rt, row);
				const whenRaw = row[dateField];
				const whenIso = typeof whenRaw === 'string' && whenRaw ? whenRaw : undefined;
				const kindVal = kindField ? row[kindField] : undefined;
				const actorVal = actorField ? row[actorField] : undefined;
				const preview = bodyField ? excerptOf(row[bodyField]) : '';
				return (
					<Timeline.Item
						key={row.id}
						index={idx}
						icon={channelIcon(kindVal)}
						title={
							<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
								<button
									type="button"
									onClick={() => peek.open(rt.name, row.id)}
									className="text-left font-semibold text-fg transition-colors hover:text-accent hover:underline"
								>
									{title}
								</button>
								{kindF && kindVal !== null && kindVal !== undefined && kindVal !== '' && (
									<FieldValue field={kindF} value={kindVal} record={row} compact />
								)}
								{whenIso && (
									<time
										dateTime={whenIso}
										title={new Date(whenIso).toLocaleString()}
										className="ml-auto text-xs font-normal text-muted tabular"
									>
										{relativeTime(whenIso)}
									</time>
								)}
							</div>
						}
					>
						<div className="mt-1 space-y-1.5">
							{actorVal !== null && actorVal !== undefined && actorVal !== '' && (
								<div className="text-xs text-muted">
									{actorF ? <FieldValue field={actorF} value={actorVal} record={row} compact /> : String(actorVal)}
								</div>
							)}
							{preview && (
								<button
									type="button"
									onClick={() => peek.open(rt.name, row.id)}
									className="line-clamp-3 block w-full text-left text-sm text-fg/85 transition-colors hover:text-fg"
								>
									{preview}
								</button>
							)}
							{metaFs.length > 0 && (
								<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
									{metaFs.map((f) => {
										const v = row[f.name];
										if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return null;
										return (
											<Chip key={f.name} color="gray" className="text-[11px]">
												<FieldValue field={f} value={v} record={row} compact />
											</Chip>
										);
									})}
								</div>
							)}
						</div>
					</Timeline.Item>
				);
			})}
		</Timeline>
	);
}
