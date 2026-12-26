/**
 * Actions on a record (§9.3): a button per action the app offers for this data type. An action with `inputs` or
 * multi-step `screens` (Screen Flow) opens the lazy-loaded `ActionFlowDialog` (powered by `FieldEditor` for all 18
 * Sharable field types); its result comes back as a message, and the record is read again.
 */

import { ApiError, type AppRuntime, api } from '@sharablework/renderer';
import { Button, notify } from '@sharablework/ui';
import { IconBolt } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { actionDisabledReason } from '../permissions.ts';
import { AccessGate } from './access-request-ctx.tsx';

const ActionFlowDialog = lazy(() => import('./ActionFlowDialog.tsx'));

type Action = NonNullable<AppRuntime['actions']>[number];

/** A result in words: text as it is, an object as its first few values. */
export function resultWords(output: unknown): string {
	if (output === undefined || output === null) return 'Done.';
	if (typeof output === 'string') return output;
	if (typeof output !== 'object') return String(output);
	return Object.entries(output as Record<string, unknown>)
		.slice(0, 4)
		.map(
			([k, v]) =>
				`${k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
		)
		.join(' · ');
}

export function ActionButtons({
	recordType,
	id,
	ids,
	record,
	only,
	onDone,
	size = 'md',
}: {
	recordType: string;
	id?: string;
	ids?: string[];
	/** Current record values when rendered on a record detail screen (available to Screen Flow conditions & banners). */
	record?: Record<string, unknown>;
	only?: string[];
	onDone?: () => void;
	size?: 'sm' | 'md';
}) {
	const bulk = ids !== undefined;
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [asking, setAsking] = useState<Action | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const actions = (env.runtime.actions ?? []).filter(
		(a) => a.recordType === recordType && a.bulk === bulk && (!only || only.includes(a.name)),
	);
	if (!actions.length) return null;
	const run = async (a: Action, values: Record<string, unknown>, steps?: Record<string, unknown>) => {
		setBusy(a.name);
		try {
			const r = await api.post<{ output?: unknown }>(
				`${env.source.base}/_actions/${a.name}`,
				{
					...(bulk ? { recordIds: ids } : { recordId: id }),
					input: values,
					...(steps && Object.keys(steps).length ? { steps } : {}),
				},
				env.source.as ? { headers: { 'sharable-preview-as': env.source.as } } : undefined,
			);
			notify(a.label, { tone: 'success', description: resultWords(r.output) });
			setAsking(null);
			await qc.invalidateQueries({ queryKey: [env.source.key] });
			onDone?.();
		} catch (e) {
			const p = e instanceof ApiError ? (e.problem as unknown as { error?: string }) : undefined;
			const fields = e instanceof ApiError ? e.errors.map((x) => x.message).join(' ') : '';
			notify(`${a.label} didn't work`, { tone: 'danger', description: p?.error ?? (fields || (e as Error).message) });
		} finally {
			setBusy(null);
		}
	};
	return (
		<>
			{actions.map((a) => {
				const disabledReason = actionDisabledReason(a, env.runtime, { id, ids });
				const btn = (
					<Button
						key={a.name}
						variant="secondary"
						size={size}
						disabled={Boolean(disabledReason)}
						loading={busy === a.name}
						data-inspect-action={`function:${a.name}`}
						data-inspect-label={a.label}
						data-inspect-role="Action button"
						data-inspect-focus="action"
						onClick={() => {
							if (disabledReason) return;
							if (a.screens?.length || a.inputs.length) {
								setAsking(a);
							} else void run(a, {});
						}}
					>
						<IconBolt className="size-4 text-accent" />
						{a.label}
					</Button>
				);
				return disabledReason ? (
					<AccessGate key={a.name} reason={disabledReason} actionLabel={a.label}>
						{btn}
					</AccessGate>
				) : (
					btn
				);
			})}
			{asking && (
				<Suspense fallback={null}>
					<ActionFlowDialog
						action={asking}
						record={record}
						recordId={id}
						recordIds={ids}
						busy={busy === asking.name}
						onClose={() => setAsking(null)}
						onSubmit={(values, steps) => run(asking, values, steps)}
					/>
				</Suspense>
			)}
		</>
	);
}
