/**
 * List-view header actions (Wave 2): standalone action buttons rendered in a list view's header toolbar
 * (e.g. "📸 Scan Receipt" or "Quick Capture") that launch an action or multi-step Screen Flow without requiring
 * a row to be selected first. Lazy-loaded by `ListView` only when `view.headerActions` is non-empty.
 */
import type { ListHeaderAction } from '@sharablework/metadata';
import { ApiError, type AppRuntime, api } from '@sharablework/renderer';
import { Button, notify } from '@sharablework/ui';
import { IconBolt } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { resultWords } from './ActionButtons.tsx';

const ActionFlowDialog = lazy(() => import('./ActionFlowDialog.tsx'));

type Action = NonNullable<AppRuntime['actions']>[number];

export default function ListHeaderActions({ items }: { items: ListHeaderAction[] }) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [asking, setAsking] = useState<Action | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const actionsByName = new Map((env.runtime.actions ?? []).map((a) => [a.name, a]));
	const resolved = items
		.map((item) => {
			const action = actionsByName.get(item.action);
			return action ? { item, action } : undefined;
		})
		.filter((entry): entry is { item: ListHeaderAction; action: Action } => Boolean(entry));

	if (!resolved.length) return null;

	const run = async (a: Action, values: Record<string, unknown>, steps?: Record<string, unknown>) => {
		setBusy(a.name);
		try {
			const r = await api.post<{ output?: unknown }>(
				`${env.source.base}/_actions/${a.name}`,
				{ input: values, ...(steps && Object.keys(steps).length ? { steps } : {}) },
				env.source.as ? { headers: { 'sharable-preview-as': env.source.as } } : undefined,
			);
			notify(a.label, { tone: 'success', description: resultWords(r.output) });
			setAsking(null);
			await qc.invalidateQueries({ queryKey: [env.source.key] });
		} catch (e) {
			const p = e instanceof ApiError ? (e.problem as unknown as { error?: string }) : undefined;
			const fields = e instanceof ApiError ? e.errors.map((x) => x.message).join(' ') : '';
			notify(`${a.label} didn't work`, {
				tone: 'danger',
				description: p?.error ?? (fields || (e as Error).message),
			});
		} finally {
			setBusy(null);
		}
	};

	return (
		<>
			{resolved.map(({ item, action }, idx) => (
				<Button
					key={`${action.name}-${idx}`}
					type="button"
					variant={item.variant ?? 'secondary'}
					size="sm"
					className="shrink-0"
					loading={busy === action.name}
					data-inspect-action={`function:${action.name}`}
					data-inspect-label={item.label ?? action.label}
					data-inspect-role="List header action"
					data-inspect-focus="action"
					onClick={() => {
						if (action.screens?.length || action.inputs.length) setAsking(action);
						else void run(action, {});
					}}
				>
					<IconBolt className="size-3.5" />
					<span>{item.label ?? action.label}</span>
				</Button>
			))}
			{asking && (
				<Suspense fallback={null}>
					<ActionFlowDialog
						action={asking}
						busy={busy === asking.name}
						onClose={() => setAsking(null)}
						onSubmit={(values, steps) => run(asking, values, steps)}
					/>
				</Suspense>
			)}
		</>
	);
}
