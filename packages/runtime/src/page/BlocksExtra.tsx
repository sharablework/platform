/**
 * Wave 2 declarative page blocks: `callout`, `actions` (quick action bar + Screen Flows), `detail` (master-detail
 * record inspector bound to `?f.<param>`), `tabs`, and `accordion` layout containers.
 */
import type { Block, LeafBlock, PageActionItem, PageDef } from '@sharablework/metadata';
import { ApiError, type AppRuntime, api, useRecord } from '@sharablework/renderer';
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
	Button,
	Callout,
	cn,
	EmptyState,
	notify,
	Skeleton,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@sharablework/ui';
import { IconBolt, IconClick, IconExternalLink, IconPlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AccessGate } from '../actions/AccessGate.tsx';
import { resultWords } from '../actions/ActionButtons.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { actionDisabledReason } from '../permissions.ts';
import { DetailSkeleton, RecordBody } from '../record/Detail.tsx';

const ActionFlowDialog = lazy(() => import('../actions/ActionFlowDialog.tsx'));

type AppAction = NonNullable<AppRuntime['actions']>[number];

const spanClass = (span: number) =>
	(
		({
			1: 'sm:col-span-1',
			2: 'sm:col-span-2',
			3: 'sm:col-span-3',
			4: 'sm:col-span-4',
			5: 'sm:col-span-5',
			6: 'sm:col-span-6',
			7: 'sm:col-span-7',
			8: 'sm:col-span-8',
			9: 'sm:col-span-9',
			10: 'sm:col-span-10',
			11: 'sm:col-span-11',
		}) as Record<number, string>
	)[span] ?? 'sm:col-span-12';

function PageActionButton({ item, size = 'sm' }: { item: PageActionItem; size?: 'sm' | 'md' }) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const qc = useQueryClient();
	const [asking, setAsking] = useState<AppAction | null>(null);
	const [busy, setBusy] = useState(false);

	const variant = item.variant ?? 'secondary';
	const target = item.target;

	if (target.kind === 'url') {
		return (
			<Button asChild variant={variant} size={size}>
				<a href={target.url} target="_blank" rel="noreferrer">
					{item.label}
					<IconExternalLink className="size-3.5" />
				</a>
			</Button>
		);
	}

	const runAction = async (action: AppAction, values: Record<string, unknown>, steps?: Record<string, unknown>) => {
		setBusy(true);
		try {
			const r = await api.post<{ output?: unknown }>(
				`${env.source.base}/_actions/${action.name}`,
				{ input: values, ...(steps && Object.keys(steps).length ? { steps } : {}) },
				env.source.as ? { headers: { 'sharable-preview-as': env.source.as } } : undefined,
			);
			notify(action.label, { tone: 'success', description: resultWords(r.output) });
			setAsking(null);
			await qc.invalidateQueries({ queryKey: [env.source.key] });
		} catch (e) {
			const p = e instanceof ApiError ? (e.problem as unknown as { error?: string }) : undefined;
			const fields = e instanceof ApiError ? e.errors.map((x) => x.message).join(' ') : '';
			notify(`${action.label} didn't work`, {
				tone: 'danger',
				description: p?.error ?? (fields || (e as Error).message),
			});
		} finally {
			setBusy(false);
		}
	};

	const foundAction =
		target.kind === 'action' ? (env.runtime.actions ?? []).find((a) => a.name === target.action) : undefined;
	const disabledReason = (() => {
		if (target.kind === 'create') {
			const rt = env.runtime.recordTypes[target.recordType];
			if (!rt) return "You don't have access to add these records";
			if (!rt.operations.create) return `You don't have permission to add ${rt.pluralLabel.toLowerCase()}`;
			return undefined;
		}
		if (target.kind === 'action') {
			if (!foundAction) {
				return env.runtime.visitor || !env.runtime.currentMember
					? 'Sign in as a workspace member to run this action'
					: "This action isn't available with your current access";
			}
			return actionDisabledReason(foundAction, env.runtime);
		}
		if (target.kind === 'view') {
			return env.runtime.views[target.view] ? undefined : "You don't have access to this view";
		}
		if (target.kind === 'page') {
			return env.runtime.pages[target.page] ? undefined : "You don't have access to this page";
		}
		return undefined;
	})();

	const onClick = () => {
		if (disabledReason) return;
		if (target.kind === 'view') {
			navigate(env.viewPath(target.view));
		} else if (target.kind === 'page') {
			navigate(env.pagePath(target.page));
		} else if (target.kind === 'create') {
			navigate(env.newPath(target.recordType));
		} else if (target.kind === 'action' && foundAction) {
			if (foundAction.screens?.length || foundAction.inputs.length) setAsking(foundAction);
			else void runAction(foundAction, {});
		}
	};

	const inspectProps = (() => {
		if (target.kind === 'action') {
			return {
				'data-inspect-action': `function:${target.action}`,
				'data-inspect-label': item.label,
				'data-inspect-role': 'Action button',
				'data-inspect-focus': 'action',
			};
		}
		if (target.kind === 'create') {
			const formView = Object.values(env.runtime.views).find(
				(v) => v.view.kind === 'form' && v.recordType.name === target.recordType,
			);
			return {
				'data-inspect-action': formView ? `view:${formView.view.name}` : `recordType:${target.recordType}`,
				'data-inspect-label': item.label,
				'data-inspect-role': 'Create button',
				'data-inspect-focus': 'submit-button',
			};
		}
		if (target.kind === 'view') {
			return {
				'data-inspect-action': `view:${target.view}`,
				'data-inspect-label': item.label,
				'data-inspect-role': 'View button',
				'data-inspect-focus': 'view',
			};
		}
		if (target.kind === 'page') {
			return {
				'data-inspect-action': `page:${target.page}`,
				'data-inspect-label': item.label,
				'data-inspect-role': 'Page button',
				'data-inspect-focus': 'view',
			};
		}
		return {};
	})();

	const btn = (
		<Button
			type="button"
			variant={variant}
			size={size}
			disabled={Boolean(disabledReason)}
			loading={busy}
			onClick={onClick}
			{...inspectProps}
		>
			{target.kind === 'create' && <IconPlus className="size-3.5" />}
			{target.kind === 'action' && <IconBolt className="size-3.5" />}
			{item.label}
		</Button>
	);

	return (
		<>
			{disabledReason ? (
				<AccessGate reason={disabledReason} actionLabel={item.label}>
					{btn}
				</AccessGate>
			) : (
				btn
			)}
			{asking && (
				<Suspense fallback={null}>
					<ActionFlowDialog
						action={asking}
						busy={busy}
						onClose={() => setAsking(null)}
						onSubmit={(values, steps) => runAction(asking, values, steps)}
					/>
				</Suspense>
			)}
		</>
	);
}

export function CalloutBlock({ block }: { block: Extract<Block, { kind: 'callout' }> }) {
	return (
		<Callout
			tone={block.tone ?? 'info'}
			title={block.title}
			action={block.action ? <PageActionButton item={block.action} size="sm" /> : undefined}
		>
			{block.content}
		</Callout>
	);
}

export function ActionsBlock({ block }: { block: Extract<Block, { kind: 'actions' }> }) {
	return (
		<div className="flex flex-wrap items-center gap-2">
			{block.items.map((item, i) => (
				<PageActionButton key={`${item.label}-${i}`} item={item} size="md" />
			))}
		</div>
	);
}

export function RecordDetailBlock({ block, scope }: { block: Extract<Block, { kind: 'detail' }>; scope: string }) {
	const env = useRuntimeEnv();
	const [search] = useSearchParams();
	const selectedId = search.get(`f.${block.param}`) ?? undefined;
	const rt = env.runtime.recordTypes[block.recordType];
	const q = useRecord(env.source, block.recordType, selectedId);

	if (!rt) {
		return <p className="text-sm text-muted">This record type isn't available to you.</p>;
	}
	if (!selectedId) {
		const canChangeAny = rt.operations.update || Boolean(rt.editableRecords?.ids.length);
		return (
			<EmptyState
				icon={<IconClick />}
				title={block.emptyTitle ?? `Select a ${rt.label.toLowerCase()} to inspect`}
				description={
					canChangeAny
						? 'Click any row in the linked list to view and edit its details here.'
						: 'Click any row in the linked list to view its details here.'
				}
				className="py-10"
			/>
		);
	}
	if (q.isPending) return <DetailSkeleton />;
	if (q.error || !q.data) {
		return (
			<EmptyState
				title={`This ${rt.label.toLowerCase()} isn't available`}
				description={q.error?.message ?? 'It may have been deleted or removed from view.'}
				className="py-10"
			/>
		);
	}
	return <RecordBody rt={rt} row={q.data} compact scope={scope} />;
}

export function TabsBlock({
	block,
	page,
	at,
	renderLeaf,
}: {
	block: Extract<Block, { kind: 'tabs' }>;
	page: PageDef;
	at: [number, number];
	renderLeaf: (leaf: LeafBlock, page: PageDef, at: [number, number]) => ReactNode;
}) {
	const firstId = block.tabs[0]?.id ?? '';
	return (
		<Tabs defaultValue={firstId} className="flex flex-col gap-3">
			<TabsList className="overflow-x-auto">
				{block.tabs.map((t) => (
					<TabsTrigger key={t.id} value={t.id}>
						{t.label}
					</TabsTrigger>
				))}
			</TabsList>
			{block.tabs.map((t, ti) => (
				<TabsContent key={t.id} value={t.id} className="outline-none">
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
						{t.blocks.map((cell, bi) => (
							<div key={`${t.id}-${bi}`} className={cn('min-w-0', spanClass(cell.span))}>
								<Suspense fallback={<Skeleton className="h-32 w-full" />}>
									{renderLeaf(cell.block, page, [at[0] * 100 + ti, at[1] * 100 + bi])}
								</Suspense>
							</div>
						))}
					</div>
				</TabsContent>
			))}
		</Tabs>
	);
}

export function AccordionBlock({
	block,
	page,
	at,
	renderLeaf,
}: {
	block: Extract<Block, { kind: 'accordion' }>;
	page: PageDef;
	at: [number, number];
	renderLeaf: (leaf: LeafBlock, page: PageDef, at: [number, number]) => ReactNode;
}) {
	const defaults = block.items.filter((it) => it.defaultOpen).map((it) => it.id);
	return (
		<Accordion
			type="multiple"
			defaultValue={defaults.length ? defaults : block.items[0] ? [block.items[0].id] : []}
			className="flex flex-col gap-2.5"
		>
			{block.items.map((item, ii) => (
				<AccordionItem key={item.id} value={item.id}>
					<AccordionTrigger>{item.label}</AccordionTrigger>
					<AccordionContent>
						<div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
							{item.blocks.map((cell, bi) => (
								<div key={`${item.id}-${bi}`} className={cn('min-w-0', spanClass(cell.span))}>
									<Suspense fallback={<Skeleton className="h-32 w-full" />}>
										{renderLeaf(cell.block, page, [at[0] * 100 + ii, at[1] * 100 + bi])}
									</Suspense>
								</div>
							))}
						</div>
					</AccordionContent>
				</AccordionItem>
			))}
		</Accordion>
	);
}
