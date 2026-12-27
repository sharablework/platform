/**
 * Hosts the unified 3D `InspectWorld` inside Build with AI (and standalone Preview): provides the `MachineApi`
 * queries and full Studio block configuration editors (zoomed full-screen on 2nd click of a 3D block or when clicking
 * a button/action/component hotspot inside the live view).
 */
import { Alert, Button, Stack, Tabs, Text, Title } from '@mantine/core';
import {
	type ActiveScreenInfo,
	type InspectEditorOptions,
	type InspectJumpRequest,
	InspectWorld,
	type LiveTrailPulse,
	type MachineApi,
} from '@sharablework/machine';
import type {
	GridLayout,
	Machine,
	MachineActivity,
	MachineBlock,
	PageDef,
	ResolvedRecordType,
	TrailDetail,
	TrailSummary,
	TrailWindow,
} from '@sharablework/metadata';
import { api, previewSource, useAppRuntime } from '@sharablework/renderer';
import { type DesignTarget, makeEnv, type RuntimeEnv, RuntimeProvider } from '@sharablework/runtime';
import { AppRoot } from '@sharablework/ui';
import { loadFont } from '@sharablework/ui/fonts';
import { IconArrowLeft, IconClick } from '@tabler/icons-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutomationEditor } from '../studio/AutomationsView.tsx';
import { ConnectionEditor } from '../studio/ConnectionsPage.tsx';
import { DataRuleEditor } from '../studio/DataRulesPage.tsx';
import {
	AiAssistantsEditor,
	ComponentEditor,
	DataApiEditor,
	StorageInfo,
	WorkspaceNote,
} from '../studio/MachineEditors.tsx';
import { DataFlowEditor } from '../studio/PipelinesPage.tsx';
import { SiteDomainsView } from '../studio/SiteDomainsView.tsx';
import { TableEditor } from '../studio/TableEditor.tsx';
import { AppLookPanel } from './AppPanels.tsx';
import { DirectCalculatorPanel } from './CalculatedField.tsx';
import { FieldPanel } from './FieldPanel.tsx';
import { LayoutPanel } from './LayoutPanel.tsx';
import { LifecycleEditor } from './LifecycleEditor.tsx';
import { ListPanel } from './ListPanel.tsx';
import { BlockPanel, PagePanel } from './PagePanels.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { RulesPanel } from './RulesPanel.tsx';
import { useSaveDefinition } from './useDefinition.ts';

function DataTypeTabs({
	ws,
	app,
	name,
	rt,
	defaultTab,
	focusRuleIndex,
	focusTransitionIndex,
	focusFormulaField,
}: {
	ws: string;
	app: string;
	name: string;
	rt?: ResolvedRecordType;
	defaultTab: string;
	focusRuleIndex?: number;
	focusTransitionIndex?: number;
	focusFormulaField?: string;
}) {
	const [tab, setTab] = useState<string | null>(defaultTab);
	const [formulaField, setFormulaField] = useState<string | undefined>(focusFormulaField);
	useEffect(() => {
		setTab(defaultTab);
		setFormulaField(focusFormulaField);
	}, [defaultTab, focusFormulaField]);
	return (
		<Tabs value={tab} onChange={setTab} keepMounted={false}>
			<Tabs.List mb="md">
				<Tabs.Tab value="rules">Save checks</Tabs.Tab>
				<Tabs.Tab value="lifecycle">Stage map &amp; approvals</Tabs.Tab>
				{rt?.table && <Tabs.Tab value="fields">Fields &amp; formulas</Tabs.Tab>}
				<Tabs.Tab value="roles">Who can do what</Tabs.Tab>
			</Tabs.List>
			<Tabs.Panel value="rules">
				<RulesPanel
					ws={ws}
					app={app}
					recordType={name}
					focusRuleIndex={focusRuleIndex}
					onOpenLifecycle={() => setTab('lifecycle')}
				/>
			</Tabs.Panel>
			<Tabs.Panel value="lifecycle">
				<LifecycleEditor ws={ws} app={app} recordType={name} focusTransitionIndex={focusTransitionIndex} />
			</Tabs.Panel>
			{rt?.table && (
				<Tabs.Panel value="fields">
					{formulaField ? (
						<DirectCalculatorPanel
							ws={ws}
							app={app}
							rt={rt}
							fieldName={formulaField}
							onShowAllFields={() => setFormulaField(undefined)}
						/>
					) : (
						<TableEditor ws={ws} table={rt.table.name} defaultTab="fields" withShare />
					)}
				</Tabs.Panel>
			)}
			<Tabs.Panel value="roles">
				<RolesPanel ws={ws} app={app} focusRecordType={name} onPreviewAs={() => {}} />
			</Tabs.Panel>
		</Tabs>
	);
}

function StudioBlockConfig({
	ws,
	app,
	block,
	runtimeEnv,
	opts,
}: {
	ws: string;
	app: string;
	block: MachineBlock;
	runtimeEnv?: RuntimeEnv;
	opts?: InspectEditorOptions;
}) {
	const [subTarget, setSubTarget] = useState<DesignTarget | undefined>();
	const wrapRef = useRef<HTMLDivElement>(null);
	const savePageDef = useSaveDefinition(ws, app, 'page');

	// Reset any nested Design sub-panel when switching to a different block.
	useEffect(() => {
		setSubTarget(undefined);
	}, [block.ref]);

	// When opened from a form/create button hotspot inside the live view, highlight & focus the Save button field.
	useEffect(() => {
		if (opts?.focus !== 'submit-button') return;
		const timer = setTimeout(() => {
			const root = wrapRef.current;
			if (!root) return;
			const labels = root.querySelectorAll<HTMLLabelElement>('label');
			for (const lbl of labels) {
				if (/save button/i.test(lbl.textContent ?? '')) {
					const input = lbl.htmlFor ? root.querySelector<HTMLInputElement>(`#${CSS.escape(lbl.htmlFor)}`) : null;
					input?.focus();
					input?.select();
					lbl.scrollIntoView({ block: 'center', behavior: 'smooth' });
					return;
				}
			}
		}, 120);
		return () => clearTimeout(timer);
	}, [opts?.focus, block.ref]);

	const envWithDesign = useMemo<RuntimeEnv | undefined>(() => {
		if (!runtimeEnv) return undefined;
		return {
			...runtimeEnv,
			design: {
				target: subTarget,
				select: (t) => setSubTarget(t),
				savePage: (page: string, layout: GridLayout) => savePageDef<PageDef>(page, { layout }),
			},
		};
	}, [runtimeEnv, subTarget, savePageDef]);

	const name = block.ref.slice(block.ref.indexOf(':') + 1);

	const renderSubTarget = (): ReactNode => {
		if (!subTarget) return null;
		switch (subTarget.kind) {
			case 'rules':
				return <RulesPanel ws={ws} app={app} recordType={subTarget.recordType} />;
			case 'field':
				return <FieldPanel ws={ws} app={app} recordType={subTarget.recordType} field={subTarget.field} />;
			case 'block':
				return <BlockPanel ws={ws} app={app} page={subTarget.page} row={subTarget.row} cell={subTarget.cell} />;
			case 'list':
				return <ListPanel ws={ws} app={app} view={subTarget.view} />;
			case 'form':
			case 'detail':
				return (
					<LayoutPanel
						ws={ws}
						app={app}
						kind={subTarget.kind}
						view={subTarget.view}
						recordType={subTarget.recordType}
					/>
				);
			case 'page':
				return <PagePanel ws={ws} app={app} page={subTarget.page} />;
			case 'roles':
				return <RolesPanel ws={ws} app={app} onPreviewAs={() => {}} />;
			default:
				return null;
		}
	};

	const renderPrimary = (): ReactNode => {
		switch (block.kind) {
			case 'list':
				return <ListPanel ws={ws} app={app} view={name} />;
			case 'detail':
			case 'formView':
				return (
					<LayoutPanel
						ws={ws}
						app={app}
						kind={block.kind === 'detail' ? 'detail' : 'form'}
						view={name}
						recordType={runtimeEnv?.runtime.views[name]?.recordType.name ?? ''}
					/>
				);
			case 'page':
				return <PagePanel ws={ws} app={app} page={name} />;
			case 'form':
				return <PagePanel ws={ws} app={app} page={name.replace(/^form:/, '')} />;
			case 'dataType': {
				const rt = runtimeEnv?.runtime.recordTypes[name];
				const nodeId = opts?.node?.id ?? '';
				const isFormula = opts?.node?.kind === 'formula' && Boolean(rt?.table);
				const isLifecycle = nodeId.startsWith('lifecycle:');
				const defaultTab = isFormula ? 'fields' : isLifecycle ? 'lifecycle' : 'rules';

				const ruleMatch = /^rule:[^:]+:(\d+)$/.exec(nodeId);
				const lifecycleMatch = /^lifecycle:[^:]+:(\d+)$/.exec(nodeId);
				const formulaMatch = /^formula:[^:]+:(.+)$/.exec(nodeId);

				return (
					<DataTypeTabs
						key={`${block.ref}:${nodeId || defaultTab}`}
						ws={ws}
						app={app}
						name={name}
						rt={rt}
						defaultTab={defaultTab}
						focusRuleIndex={ruleMatch ? Number(ruleMatch[1]) : undefined}
						focusTransitionIndex={lifecycleMatch ? Number(lifecycleMatch[1]) : undefined}
						focusFormulaField={formulaMatch ? formulaMatch[1] : undefined}
					/>
				);
			}
			case 'surface':
				if (block.ref === 'surface:api') return <DataApiEditor ws={ws} app={app} />;
				if (block.ref === 'surface:mcp') return <AiAssistantsEditor ws={ws} app={app} />;
				return (
					<Stack gap="xl">
						<AppLookPanel ws={ws} app={app} />
						<Stack gap="xs">
							<Title order={5}>Its own address</Title>
							<SiteDomainsView ws={ws} app={app} />
						</Stack>
					</Stack>
				);
			case 'table':
				return <TableEditor ws={ws} table={name} withShare onOpenBlock={opts?.onOpenBlock} />;
			case 'dataFlow':
				return (
					<Stack gap="sm">
						{block.shared && <WorkspaceNote thing="data flow" usedBy={block.usedBy} />}
						<DataFlowEditor ws={ws} app={app} name={name} onOpenBlock={opts?.onOpenBlock} />
					</Stack>
				);
			case 'connection':
				return (
					<Stack gap="sm">
						<WorkspaceNote thing="connection" usedBy={block.usedBy} />
						<ConnectionEditor ws={ws} name={name} />
					</Stack>
				);
			case 'dataRule':
				return (
					<Stack gap="sm">
						<WorkspaceNote thing="data rule" usedBy={block.usedBy} />
						<DataRuleEditor ws={ws} id={name} />
					</Stack>
				);
			case 'automation':
			case 'action':
			case 'endpoint':
				return <AutomationEditor ws={ws} app={app} name={name} showWebhooks />;
			case 'component':
				return <ComponentEditor ws={ws} app={app} name={name} label={block.label} />;
			case 'storage': {
				const tables = Object.values(runtimeEnv?.runtime.recordTypes ?? {})
					.map((rt) => rt.pluralLabel)
					.filter((v, i, a) => a.indexOf(v) === i);
				return <StorageInfo tables={tables} />;
			}
			case 'query':
				return (
					<Text size="sm" c="dimmed">
						A summary is configured on the dashboard page that shows it, or by asking the assistant in the chat on the
						left.
					</Text>
				);
		}
	};

	const subView = renderSubTarget();
	const body = (
		<div ref={wrapRef} data-studio-panel className="mx-auto max-w-4xl">
			<Stack gap="md">
				{opts?.focus === 'submit-button' && !subView && (
					<Alert color="violet" variant="light" icon={<IconClick size={16} />} p="xs">
						<Text size="sm">
							Configuring the <b>“{opts.focusLabel ?? 'Submit'}”</b> button and its form settings below.
						</Text>
					</Alert>
				)}
				{subView ? (
					<>
						<Button
							size="xs"
							variant="subtle"
							leftSection={<IconArrowLeft size={14} />}
							style={{ alignSelf: 'flex-start' }}
							onClick={() => setSubTarget(undefined)}
						>
							Back to {block.label}
						</Button>
						{subView}
					</>
				) : (
					renderPrimary()
				)}
			</Stack>
		</div>
	);

	return envWithDesign ? <RuntimeProvider value={envWithDesign}>{body}</RuntimeProvider> : body;
}

export function BuildInspectHost({
	ws,
	app,
	inspecting,
	activeScreen,
	latestTrail,
	jumpRequest,
	onNavigateScreen,
	onScrollScreen,
	children,
}: {
	ws: string;
	app: string;
	inspecting: boolean;
	activeScreen?: ActiveScreenInfo;
	latestTrail?: LiveTrailPulse;
	jumpRequest?: InspectJumpRequest;
	onNavigateScreen?: (ref: string) => void;
	onScrollScreen?: (dx: number, dy: number) => void;
	children: ReactNode;
}) {
	const admin = `/api/admin/v1/w/${ws}`;
	const machineApi: MachineApi = useMemo(
		() => ({
			machine: () => api.get<Machine>(`${admin}/apps/${app}/machine`),
			activity: (window: TrailWindow) => api.get<MachineActivity>(`${admin}/apps/${app}/activity?window=${window}`),
			trails: (f) => {
				const q = new URLSearchParams({ window: f.window });
				if (f.outcome) q.set('outcome', f.outcome);
				if (f.block) q.set('block', f.block);
				if (f.q) q.set('q', f.q);
				return api.get<{ items: TrailSummary[] }>(`${admin}/apps/${app}/trails?${q}`);
			},
			trail: (id: string) => api.get<TrailDetail>(`${admin}/trails/${id}`),
		}),
		[admin, app],
	);

	// Load the app's preview runtime only when Inspect is on so full-screen Studio configuration has its RuntimeProvider.
	const rtQuery = useAppRuntime(ws, app, true, undefined, inspecting);
	const runtimeEnv = useMemo(
		() =>
			rtQuery.data
				? makeEnv(rtQuery.data, previewSource(ws, rtQuery.data.app.slug), `/w/${ws}/p/${rtQuery.data.app.slug}`)
				: undefined,
		[rtQuery.data, ws],
	);

	const renderEditor = useCallback(
		(block: MachineBlock, opts?: InspectEditorOptions): ReactNode => (
			<StudioBlockConfig ws={ws} app={app} block={block} runtimeEnv={runtimeEnv} opts={opts} />
		),
		[ws, app, runtimeEnv],
	);

	return (
		<AppRoot
			theme={{ neutral: 'plum' }}
			loadFont={loadFont}
			toaster={false}
			style={{ background: 'transparent', height: '100%', width: '100%' }}
		>
			<InspectWorld
				api={machineApi}
				queryKey={[`draft:${ws}`, 'machine', app]}
				inspecting={inspecting}
				activeScreen={activeScreen}
				latestTrail={latestTrail}
				jumpRequest={jumpRequest}
				renderEditor={renderEditor}
				onNavigateScreen={onNavigateScreen}
				onScrollScreen={onScrollScreen}
			>
				{children}
			</InspectWorld>
		</AppRoot>
	);
}
