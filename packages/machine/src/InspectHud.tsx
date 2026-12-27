/**
 * Docked Data & Flow Inspector HUD for Inspect mode: sits cleanly beside the live 3D world with a horizontal resize
 * handle on its left edge. Focused exclusively on Data & Flow (recent write transactions, step-by-step playback,
 * live step details, warnings, and upstream/downstream pipe-walking). Block configuration opens full-screen from 3D.
 */

import type { TrailDetail, TrailStepView, TrailSummary } from '@sharablework/metadata';
import { Button, Chip, cn, Spinner, Text } from '@sharablework/ui';
import {
	IconAlertTriangle,
	IconChevronLeft,
	IconChevronRight,
	IconCircleCheck,
	IconCircleX,
	IconPlayerPause,
	IconPlayerPlay,
	IconRotateClockwise,
	IconX,
} from '@tabler/icons-react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { ArchFloorId, ArchModel, ArchNode, TransactionHop } from './architecture.ts';
import { BlockIcon } from './icons.tsx';
import { channelWords, operationWords } from './layout.ts';

const FLOOR_KICKER: Record<ArchFloorId, string> = {
	screens: 'Floor 1 · Screens & Summaries',
	engine: 'Floor 2 · Engine Room',
	vaults: 'Floor 3 · Data Storage',
	external: 'Floor 4 · External Systems',
};

const STEP_KIND_LABEL: Record<string, string> = {
	view: 'Screen',
	surface: 'Entry',
	access: 'Permissions',
	input: 'Input check',
	default: 'Default value',
	formula: 'Formula',
	required: 'Required field',
	rule: 'Validation rule',
	scope: 'Scope check',
	unique: 'Uniqueness check',
	reference: 'Link check',
	data_rule: 'Data rule',
	hook: 'Automation hook',
	table: 'Table write',
	storage: 'Stored',
	connector: 'External system',
	after: 'After-save',
	action: 'Action',
};

function iconKindOf(node: ArchNode) {
	if (node.kind === 'rule' || node.kind === 'formula') return 'dataType' as const;
	return node.kind;
}

const timeShort = (iso: string) =>
	new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

function trailTitle(t: TrailSummary): string {
	const what = t.recordTitle ? `“${t.recordTitle}”` : t.recordCount != null ? `${t.recordCount} records` : 'a record';
	return `${operationWords(t.operation)} ${what}`;
}

function channelBadge(channel: string): string | undefined {
	if (channel === 'api') return 'API';
	if (channel === 'mcp' || channel === 'ai') return 'AI';
	if (channel === 'function') return 'Auto';
	return undefined;
}

function formatValue(v: unknown): string {
	if (v === null || v === undefined || v === '') return 'empty';
	if (typeof v === 'object') return JSON.stringify(v);
	return String(v);
}

/** Structured plain-language facts extracted from a single `TrailStepView.detail`. */
function StepEventCard({ step }: { step: TrailStepView }) {
	const d = step.detail ?? {};
	const stopped = step.outcome === 'stopped';
	const kindLabel = STEP_KIND_LABEL[step.kind] ?? step.kind;
	const changed = Array.isArray(d.changed) ? (d.changed as unknown[]).map(String) : undefined;
	const fields = Array.isArray(d.fields) ? (d.fields as unknown[]).map(String) : undefined;
	const field = typeof d.field === 'string' ? d.field : undefined;
	const expression = typeof d.expression === 'string' ? d.expression : undefined;
	const message = typeof d.message === 'string' && d.message !== step.title ? d.message : undefined;
	const version = typeof d.version === 'number' ? d.version : undefined;
	const passed = typeof d.passed === 'boolean' ? d.passed : undefined;
	const hasValue = 'value' in d;

	return (
		<div
			className={cn(
				'rounded-control border p-2.5 text-xs',
				stopped ? 'border-danger/50 bg-danger-soft text-danger-text' : 'border-ring/40 bg-surface text-fg',
			)}
		>
			<div className="flex items-center justify-between gap-2">
				<span className="font-mono text-[10px] font-bold tracking-wider uppercase opacity-80">{kindLabel}</span>
				<span
					className={cn(
						'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
						stopped ? 'bg-danger text-white' : 'bg-success/15 text-success',
					)}
				>
					{stopped ? 'Stopped' : passed === true ? 'Passed' : 'OK'}
				</span>
			</div>
			<div className="mt-1 text-[12.5px] leading-snug font-semibold">{step.title}</div>
			{message && <p className="mt-1 text-[11px] leading-snug opacity-90">{message}</p>}

			<dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1 text-[11px]">
				{field && (
					<div className="contents">
						<dt className="text-muted">Field</dt>
						<dd className="font-mono">{field}</dd>
					</div>
				)}
				{hasValue && (
					<div className="contents">
						<dt className="text-muted">Value</dt>
						<dd className="font-mono break-all">{formatValue(d.value)}</dd>
					</div>
				)}
				{fields && fields.length > 0 && (
					<div className="contents">
						<dt className="text-muted">Fields</dt>
						<dd className="font-mono">{fields.join(', ')}</dd>
					</div>
				)}
				{changed && changed.length > 0 && (
					<div className="contents">
						<dt className="text-muted">Changed</dt>
						<dd>{changed.join(', ')}</dd>
					</div>
				)}
				{version != null && (
					<div className="contents">
						<dt className="text-muted">Stored as</dt>
						<dd>Version {version} (history recorded)</dd>
					</div>
				)}
				{step.ms != null && step.ms > 0 && (
					<div className="contents">
						<dt className="text-muted">Duration</dt>
						<dd className="tabular-nums">{Math.round(step.ms * 10) / 10} ms</dd>
					</div>
				)}
			</dl>

			{expression && (
				<code className="mt-2 block overflow-x-auto rounded bg-subtle/80 px-2 py-1 font-mono text-[10.5px] text-fg break-all">
					{expression}
				</code>
			)}
		</div>
	);
}

export function InspectHud({
	model,
	node,
	width,
	resizing = false,
	transactions,
	isolatedTrailId,
	isolatedTrail,
	isolatedLoading,
	hops,
	hopIndex,
	playing,
	onSelectTransaction,
	onExitIsolation,
	onTogglePlay,
	onStep,
	onResizeStart,
	onResetWidth,
	onClose,
}: {
	model: ArchModel;
	node: ArchNode;
	width: number;
	resizing?: boolean;
	/** Recent write transactions (newest first; reads excluded). */
	transactions: TrailSummary[];
	isolatedTrailId?: string;
	isolatedTrail?: TrailDetail;
	isolatedLoading: boolean;
	hops: TransactionHop[];
	hopIndex: number;
	playing: boolean;
	onSelectTransaction: (id: string) => void;
	onExitIsolation: () => void;
	onTogglePlay: () => void;
	onStep: (index: number) => void;
	onResizeStart?: (e: ReactPointerEvent<HTMLElement>) => void;
	onResetWidth?: () => void;
	onClose?: () => void;
}) {
	const stuck = node.stopped > 0;
	const currentHop = isolatedTrailId && hops.length ? hops[Math.min(hopIndex, hops.length - 1)] : undefined;
	const atEnd = hops.length > 0 && hopIndex >= hops.length - 1;

	return (
		<aside
			aria-label={`Data & Flow for ${node.label}`}
			style={{ width }}
			className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-line bg-surface text-fg"
		>
			{/* Horizontal resize handle along the left edge */}
			{onResizeStart && (
				<hr
					aria-orientation="vertical"
					aria-label="Resize Data & Flow pane"
					title="Drag to resize pane (double-click to reset)"
					onPointerDown={onResizeStart}
					onDoubleClick={onResetWidth}
					className={cn(
						'absolute inset-y-0 -left-1.5 z-20 m-0 h-full w-3 cursor-col-resize border-0 bg-transparent touch-none select-none',
						'after:absolute after:top-1/2 after:left-1 after:h-12 after:w-1 after:-translate-y-1/2 after:rounded-full after:transition-colors',
						resizing ? 'after:bg-primary' : 'after:bg-line hover:after:bg-primary/70',
					)}
				/>
			)}

			<header className="flex items-start gap-2 border-b border-line px-3 py-2.5">
				<div className="grid size-7 shrink-0 place-items-center rounded-control bg-subtle text-fg">
					<BlockIcon kind={iconKindOf(node)} size={15} />
				</div>
				<div className="min-w-0 flex-1">
					<div className="font-mono text-[10px] font-semibold tracking-[0.08em] text-accent uppercase">
						{FLOOR_KICKER[node.floor]}
					</div>
					<h3 className="truncate text-sm leading-tight font-semibold">{node.label}</h3>
					<Text size="xs" muted className="truncate">
						{node.sub}
					</Text>
				</div>
				{onClose && (
					<Button size="icon-sm" variant="ghost" aria-label="Hide inspector" onClick={onClose}>
						<IconX size={15} />
					</Button>
				)}
			</header>

			<div className="flex items-center justify-between border-b border-line bg-subtle/40 px-3 py-1.5">
				<span className="font-mono text-[10px] font-bold tracking-[0.09em] text-muted uppercase">Data &amp; Flow</span>
				<span className="text-[10px] text-muted">Click block again to configure</span>
			</div>

			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-xs">
				{/* Isolated Transaction Story Player */}
				{isolatedTrailId ? (
					<div className="flex flex-col gap-2 rounded-ui border border-ring/50 bg-subtle/40 p-2.5">
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-accent uppercase">
									<span>Following transaction</span>
									{isolatedTrail && channelBadge(isolatedTrail.channel) && (
										<span className="rounded bg-surface px-1 py-0.5 text-[9px] text-fg">
											{channelBadge(isolatedTrail.channel)}
										</span>
									)}
								</div>
								<div className="truncate text-xs font-semibold">
									{isolatedTrail ? trailTitle(isolatedTrail) : 'Loading…'}
								</div>
								{isolatedTrail && (
									<div className="text-[10.5px] text-muted">
										{timeShort(isolatedTrail.at)} · {channelWords(isolatedTrail.channel)} · {isolatedTrail.durationMs}{' '}
										ms
									</div>
								)}
							</div>
							<button
								type="button"
								onClick={onExitIsolation}
								className="shrink-0 rounded-[5px] border border-line bg-surface px-2 py-0.5 text-[10.5px] font-semibold text-muted hover:bg-hover hover:text-fg"
							>
								Show all
							</button>
						</div>

						{isolatedLoading ? (
							<div className="grid h-16 place-items-center">
								<Spinner />
							</div>
						) : hops.length > 0 ? (
							<>
								{/* Transport Controls: Play/Pause, Prev/Next, Step Counter, Speed */}
								<div className="flex items-center gap-1 rounded-control border border-line bg-surface p-1">
									<Button
										size="sm"
										variant={playing ? 'secondary' : 'primary'}
										onClick={onTogglePlay}
										aria-label={playing ? 'Pause playback' : atEnd ? 'Replay transaction' : 'Play transaction'}
										className="h-7 px-2 text-xs"
									>
										{playing ? (
											<>
												<IconPlayerPause size={13} />
												Pause
											</>
										) : atEnd ? (
											<>
												<IconRotateClockwise size={13} />
												Replay
											</>
										) : (
											<>
												<IconPlayerPlay size={13} />
												Play
											</>
										)}
									</Button>
									<Button
										size="icon-sm"
										variant="ghost"
										aria-label="Previous step"
										disabled={hopIndex <= 0}
										onClick={() => onStep(Math.max(0, hopIndex - 1))}
									>
										<IconChevronLeft size={14} />
									</Button>
									<Button
										size="icon-sm"
										variant="ghost"
										aria-label="Next step"
										disabled={hopIndex >= hops.length - 1}
										onClick={() => onStep(Math.min(hops.length - 1, hopIndex + 1))}
									>
										<IconChevronRight size={14} />
									</Button>
								</div>

								{/* Rich Event Detail for the Active Step */}
								{currentHop && <StepEventCard step={currentHop.step} />}

								{/* Full Clickable Step Story */}
								<ol className="flex flex-col gap-1" aria-label="Transaction steps">
									{hops.map((h, i) => {
										const active = i === hopIndex;
										const visited = i < hopIndex;
										const failed = h.step.outcome === 'stopped';
										return (
											<li key={`${h.stepIndex}-${h.nodeId}`}>
												<button
													type="button"
													aria-current={active ? 'step' : undefined}
													onClick={() => onStep(i)}
													className={cn(
														'flex w-full items-start gap-1.5 rounded-[6px] border px-2 py-1 text-left text-[11px] transition-colors',
														active
															? failed
																? 'border-danger bg-danger-soft font-semibold text-danger-text'
																: 'border-ring bg-selected font-semibold text-fg'
															: visited
																? 'border-line bg-surface text-fg'
																: 'border-transparent bg-surface/60 text-muted hover:border-line hover:text-fg',
													)}
												>
													<span
														className={cn(
															'mt-0.5 shrink-0 font-bold',
															failed ? 'text-danger' : active || visited ? 'text-success' : 'text-muted',
														)}
													>
														{failed ? '✕' : '✓'}
													</span>
													<span className="min-w-0 flex-1">
														<span className="block leading-snug">{h.step.title}</span>
														<span className="block text-[9.5px] text-muted">
															{model.nodesById[h.nodeId]?.label ?? h.nodeId}
														</span>
													</span>
												</button>
											</li>
										);
									})}
								</ol>
							</>
						) : (
							<Text size="xs" muted>
								No step details were recorded for this transaction.
							</Text>
						)}
					</div>
				) : (
					<>
						{/* Block Health / Stuck Summary */}
						<div
							className={cn(
								'rounded-control border px-2.5 py-2',
								stuck ? 'border-danger/40 bg-danger-soft text-danger-text' : 'border-success/30 bg-success/10 text-fg',
							)}
						>
							<div className="flex items-center gap-1.5 font-semibold">
								{stuck ? (
									<IconCircleX size={14} className="shrink-0 text-danger" />
								) : (
									<IconCircleCheck size={14} className="shrink-0 text-success" />
								)}
								<span>
									{stuck
										? `${node.stopped} ${node.stopped === 1 ? 'change' : 'changes'} stuck here`
										: node.passed > 0
											? `${node.passed.toLocaleString()} passed cleanly`
											: 'Ready · no recent changes'}
								</span>
							</div>
							{node.stuckReason && <p className="mt-1 leading-snug opacity-90">{node.stuckReason}</p>}
						</div>

						{/* Recent Write Transactions Picker */}
						<div>
							<div className="mb-1 flex items-center justify-between">
								<span className="text-[10px] font-semibold tracking-wider text-muted uppercase">
									Recent changes ({transactions.length})
								</span>
								<span className="text-[10px] text-muted">Click one to play</span>
							</div>
							{transactions.length === 0 ? (
								<div className="rounded-control border border-line bg-subtle/40 px-2.5 py-2 text-muted">
									Add or edit a record in the live app, then click it here to watch it travel through the building.
								</div>
							) : (
								<ul className="flex flex-col gap-1" aria-label="Recent transactions">
									{transactions.slice(0, 8).map((t) => {
										const badge = channelBadge(t.channel);
										return (
											<li key={t.id}>
												<button
													type="button"
													onClick={() => onSelectTransaction(t.id)}
													className="flex w-full items-center gap-1.5 rounded-[6px] border border-line bg-surface px-2 py-1.5 text-left transition-colors hover:border-ring hover:bg-hover"
												>
													<span
														className={cn(
															'size-2 shrink-0 rounded-full',
															t.outcome === 'ok' ? 'bg-success' : 'bg-danger',
														)}
													/>
													<span className="min-w-0 flex-1 truncate font-medium">{trailTitle(t)}</span>
													{badge && (
														<span className="shrink-0 rounded bg-subtle px-1 text-[9px] font-semibold text-muted">
															{badge}
														</span>
													)}
													<span className="shrink-0 font-mono text-[10px] text-muted">{timeShort(t.at)}</span>
												</button>
											</li>
										);
									})}
								</ul>
							)}
						</div>
					</>
				)}

				{node.warnings?.map((w) => (
					<div key={w} className="flex gap-1.5 rounded-control border border-warning/40 bg-warning/10 px-2.5 py-2">
						<IconAlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />
						<span>{w}</span>
					</div>
				))}

				{node.shared && (
					<div className="flex flex-wrap items-center gap-1.5 rounded-control border border-line bg-subtle/50 px-2.5 py-1.5">
						<Chip color="sharable">Shared</Chip>
						<span className="text-muted">
							{node.usedBy?.length
								? `Also in ${node.usedBy.join(', ')}. Changes affect all of them.`
								: 'Shared in this workspace’s Library.'}
						</span>
					</div>
				)}
			</div>
		</aside>
	);
}
