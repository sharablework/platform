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
import { actionDisabledReason } from '../permissions.ts';
import { resultWords } from './ActionButtons.tsx';
import { AccessGate } from './access-request-ctx.tsx';

const ActionFlowDialog = lazy(() => import('./ActionFlowDialog.tsx'));

type Action = NonNullable<AppRuntime['actions']>[number];

type ResolvedHeaderAction = {
	item: ListHeaderAction;
	action: Action | undefined;
	disabledReason: string | undefined;
};

export default function ListHeaderActions({ items }: { items: ListHeaderAction[] }) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [asking, setAsking] = useState<Action | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const actionsByName = new Map((env.runtime.actions ?? []).map((a) => [a.name, a]));
	const resolved = items
		.map((item): ResolvedHeaderAction | undefined => {
			const action = actionsByName.get(item.action);
			if (action) return { item, action, disabledReason: actionDisabledReason(action, env.runtime) };
			if (item.label) {
				const reason =
					env.runtime.visitor || !env.runtime.currentMember
						? 'Sign in as a workspace member to run this action'
						: "This action isn't available with your current access";
				return { item, action: undefined, disabledReason: reason };
			}
			return undefined;
		})
		.filter((entry): entry is ResolvedHeaderAction => Boolean(entry));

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
			{resolved.map(({ item, action, disabledReason }, idx) => {
				const label = item.label ?? action?.label ?? item.action;
				const key = `${item.action}-${idx}`;
				const btn = (
					<Button
						key={key}
						type="button"
						variant={item.variant ?? 'secondary'}
						size="sm"
						className="shrink-0"
						disabled={Boolean(disabledReason) || !action}
						loading={Boolean(action && busy === action.name)}
						data-inspect-action={`function:${item.action}`}
						data-inspect-label={label}
						data-inspect-role="List header action"
						data-inspect-focus="action"
						onClick={() => {
							if (disabledReason || !action) return;
							if (action.screens?.length || action.inputs.length) setAsking(action);
							else void run(action, {});
						}}
					>
						<IconBolt className="size-3.5" />
						<span>{label}</span>
					</Button>
				);
				return disabledReason ? (
					<AccessGate key={key} reason={disabledReason} actionLabel={label}>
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
						busy={busy === asking.name}
						onClose={() => setAsking(null)}
						onSubmit={(values, steps) => run(asking, values, steps)}
					/>
				</Suspense>
			)}
		</>
	);
}
