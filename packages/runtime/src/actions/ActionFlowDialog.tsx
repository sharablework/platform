/**
 * Action Input & Multi-Step Screen Flow Dialog (Phase 13):
 *
 * Lazy-loaded only when a user opens an action modal or Screen Flow so the first-view app bundle stays untouched.
 * Uses `FieldEditor` for every input so ALL 18 Sharable field types (`reference` / `@member`, `multiSelect`,
 * `currency`, `percent`, `datetime`, `time`, `phone`, `richText`, `file`, `json`, etc.) work identically to
 * standard Sharable forms. Supports multi-screen wizards (`action.screens`) with conditional `when` / `cel`
 * branching, Back navigation along the exact taken path, `visibleWhen` / `requiredWhen`, and Liquid banners.
 */
import {
	type ActionInput,
	DEFAULT_CLASSIFICATION,
	evalScreenCondition,
	type FlowScreen,
	type ResolvedField,
	renderScreenBanner,
	resolveNextScreen,
} from '@sharablework/metadata';
import { ApiError, type AppRuntime, api } from '@sharablework/renderer';
import { Button, Dialog, DialogContent, DialogFooter } from '@sharablework/ui';
import { IconArrowLeft, IconArrowRight } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useOptionalRuntimeEnv } from '../env.tsx';
import { RichFieldEditor as FieldEditor } from '../fields/RichFieldEditor.tsx';

type Action = NonNullable<AppRuntime['actions']>[number];

/** Adapt a declarative `ActionInput` into a `ResolvedField` so `FieldEditor` renders all 18 Sharable field types. */
export function inputToResolvedField(i: ActionInput, required: boolean): ResolvedField {
	return {
		id: `inp_${i.name}`,
		name: i.name,
		label: i.label,
		type: i.type,
		required,
		allowCustom: false,
		createable: true,
		updateable: true,
		readOnly: false,
		computed: false,
		volatile: false,
		classification: DEFAULT_CLASSIFICATION,
		helpText: i.helpText,
		constraints: i.constraints ?? {},
		...(i.options?.length ? { options: i.options.map((v) => ({ value: v, label: v })) } : {}),
		...(i.reference
			? {
					reference: {
						targets: i.reference.targets,
						cardinality: i.reference.cardinality ?? 'one',
						...(i.reference.displayField ? { displayField: i.reference.displayField } : {}),
					},
				}
			: {}),
		capabilities: { filter: [], sort: false, search: false, aggregate: false },
	};
}

export interface ActionDefaultContext {
	timeZone?: string;
	currentMember?: string;
	record?: Record<string, unknown>;
	steps?: Record<string, unknown>;
	now?: Date;
}

function readDotPath(root: Record<string, unknown>, path: string): unknown {
	let cur: unknown = root;
	for (const part of path.split('.')) {
		if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
		cur = (cur as Record<string, unknown>)[part];
	}
	return cur;
}

/**
 * Resolve an `ActionInput.default` value for initial or step-derived form state:
 * - `{ context: 'today' }` → `YYYY-MM-DD` in workspace time zone
 * - `{ context: 'now' }` → ISO 8601 timestamp
 * - `{ context: 'currentUser' }` → current workspace member id
 * - `{ ref: 'record.<field>' }` → field value from the active record
 * - `{ ref: 'steps.<id>.<field>' }` → value returned by a mid-flow screen step (e.g. AI receipt scan)
 * Unresolved `{ ref }` / `{ context }` expressions return `undefined` instead of leaking raw AST objects into inputs.
 */
export function resolveActionDefault(raw: unknown, ctx: ActionDefaultContext = {}): unknown {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw === 'object' && !Array.isArray(raw)) {
		const obj = raw as Record<string, unknown>;
		if (typeof obj.context === 'string') {
			const now = ctx.now ?? new Date();
			if (obj.context === 'today') {
				return new Intl.DateTimeFormat('en-CA', { timeZone: ctx.timeZone || 'UTC' }).format(now);
			}
			if (obj.context === 'now') return now.toISOString();
			if (obj.context === 'currentUser') return ctx.currentMember;
			return undefined;
		}
		if (typeof obj.ref === 'string') {
			if (obj.ref.startsWith('record.') && ctx.record) {
				return readDotPath(ctx.record, obj.ref.slice('record.'.length));
			}
			if (obj.ref.startsWith('steps.') && ctx.steps) {
				return readDotPath(ctx.steps, obj.ref.slice('steps.'.length));
			}
			return undefined;
		}
	}
	return raw;
}

/** Apply `steps.*` defaults from newly executed mid-flow screen steps onto the destination screen's inputs. */
export function applyStepDefaults(
	screen: FlowScreen,
	currentInput: Record<string, unknown>,
	ctx: ActionDefaultContext,
): Record<string, unknown> {
	let changed = false;
	const next = { ...currentInput };
	for (const inp of screen.inputs) {
		if (
			inp.default &&
			typeof inp.default === 'object' &&
			!Array.isArray(inp.default) &&
			typeof (inp.default as { ref?: unknown }).ref === 'string' &&
			(inp.default as { ref: string }).ref.startsWith('steps.')
		) {
			const resolved = resolveActionDefault(inp.default, ctx);
			if (resolved !== undefined) {
				next[inp.name] = resolved;
				changed = true;
			}
		}
	}
	return changed ? next : currentInput;
}

function initialValues(action: Action, ctx: ActionDefaultContext): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const allInputs = action.screens?.length ? action.screens.flatMap((s) => s.inputs) : action.inputs;
	for (const i of allInputs) {
		const resolved = resolveActionDefault(i.default, ctx);
		if (resolved !== undefined) out[i.name] = resolved;
	}
	return out;
}

function isEmptyAnswer(v: unknown): boolean {
	return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export default function ActionFlowDialog({
	action,
	record,
	recordId,
	recordIds,
	busy,
	onClose,
	onSubmit,
}: {
	action: Action;
	record?: Record<string, unknown>;
	recordId?: string;
	recordIds?: string[];
	busy: boolean;
	onClose: () => void;
	onSubmit: (values: Record<string, unknown>, steps?: Record<string, unknown>) => Promise<void>;
}) {
	const screens: FlowScreen[] = useMemo(
		() =>
			action.screens?.length
				? action.screens
				: [
						{
							id: 'input',
							title: action.label,
							description: action.description,
							inputs: action.inputs,
							nextLabel: action.label,
						},
					],
		[action],
	);
	const env = useOptionalRuntimeEnv();
	const defaultCtx: ActionDefaultContext = useMemo(
		() => ({
			timeZone: env?.runtime.timeZone,
			currentMember: env?.runtime.currentMember,
			record,
		}),
		[env?.runtime.timeZone, env?.runtime.currentMember, record],
	);
	const isMultiScreen = Boolean(action.screens?.length && action.screens.length > 1);
	const [input, setInput] = useState<Record<string, unknown>>(() => initialValues(action, defaultCtx));
	const [trail, setTrail] = useState<string[]>(() => [screens[0].id]);
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [stepOutputs, setStepOutputs] = useState<Record<string, unknown>>({});
	const [stepping, setStepping] = useState(false);
	const [stepError, setStepError] = useState<string | null>(null);

	useEffect(() => {
		setInput(initialValues(action, defaultCtx));
		setTrail([screens[0].id]);
		setErrors({});
		setStepOutputs({});
		setStepping(false);
		setStepError(null);
	}, [action, screens, defaultCtx]);

	const currentId = trail[trail.length - 1] ?? screens[0].id;
	const screen = screens.find((s) => s.id === currentId) ?? screens[0];

	const visibleInputs = screen.inputs.filter(
		(i) => !i.visibleWhen || evalScreenCondition(i.visibleWhen, input, record, stepOutputs),
	);

	const nextTarget = resolveNextScreen(screens, screen.id, input, record, stepOutputs);
	const isFinal = nextTarget === 'submit' || !screens.some((s) => s.id === nextTarget);
	const bannerText = screen.banner ? renderScreenBanner(screen.banner, input, record, stepOutputs) : undefined;

	const validateScreen = (): boolean => {
		const nextErrors: Record<string, string> = {};
		for (const i of visibleInputs) {
			const req = Boolean(
				i.required || (i.requiredWhen && evalScreenCondition(i.requiredWhen, input, record, stepOutputs)),
			);
			if (req && isEmptyAnswer(input[i.name])) {
				nextErrors[i.name] = `'${i.label}' is required.`;
			}
		}
		setErrors(nextErrors);
		return Object.keys(nextErrors).length === 0;
	};

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (busy || stepping) return;
		if (!validateScreen()) return;
		setStepError(null);
		let mergedSteps = stepOutputs;
		if (screen.steps?.length && env) {
			setStepping(true);
			try {
				const res = await api.post<{ steps?: Record<string, unknown> }>(
					`${env.source.base}/_actions/${action.name}/_screen`,
					{
						screenId: screen.id,
						...(recordIds?.length ? { recordIds } : recordId ? { recordId } : {}),
						input,
						steps: stepOutputs,
					},
					env.source.as ? { headers: { 'sharable-preview-as': env.source.as } } : undefined,
				);
				mergedSteps = { ...stepOutputs, ...(res.steps ?? {}) };
				setStepOutputs(mergedSteps);
			} catch (err) {
				const p = err instanceof ApiError ? (err.problem as unknown as { detail?: string; error?: string }) : undefined;
				const fields = err instanceof ApiError ? err.errors.map((x) => x.message).join(' ') : '';
				setStepError(p?.detail ?? p?.error ?? (fields || (err as Error).message));
				setStepping(false);
				return;
			} finally {
				setStepping(false);
			}
		}
		const target = resolveNextScreen(screens, screen.id, input, record, mergedSteps);
		const destScreen = target === 'submit' ? undefined : screens.find((s) => s.id === target);
		if (!destScreen) {
			void onSubmit(input, mergedSteps);
		} else {
			setInput((cur) => applyStepDefaults(destScreen, cur, { ...defaultCtx, steps: mergedSteps }));
			setTrail((t) => [...t, destScreen.id]);
			setErrors({});
		}
	};

	const handleBack = () => {
		if (trail.length <= 1 || busy || stepping) return;
		setTrail((t) => t.slice(0, -1));
		setErrors({});
		setStepError(null);
	};

	const working = busy || stepping;

	return (
		<Dialog open onOpenChange={(o) => !o && !working && onClose()}>
			<DialogContent
				title={isMultiScreen ? `${action.label} · ${screen.title}` : screen.title}
				description={
					isMultiScreen
						? `Step ${trail.length}${screen.description ? ` — ${screen.description}` : ''}`
						: screen.description
				}
			>
				<form className="flex flex-col gap-4" onSubmit={handleSubmit}>
					{bannerText && (
						<div className="rounded-control border border-line bg-subtle px-3 py-2 text-sm text-fg">{bannerText}</div>
					)}
					{stepError && (
						<div
							role="alert"
							className="rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger"
						>
							{stepError}
						</div>
					)}
					{visibleInputs.map((i) => {
						const req = Boolean(
							i.required || (i.requiredWhen && evalScreenCondition(i.requiredWhen, input, record, stepOutputs)),
						);
						const field = inputToResolvedField(i, req);
						return (
							<FieldEditor
								key={i.name}
								field={field}
								value={input[i.name]}
								required={req}
								error={errors[i.name]}
								onChange={(v) => {
									setInput((x) => ({ ...x, [i.name]: v }));
									if (errors[i.name]) {
										setErrors((prev) => {
											const next = { ...prev };
											delete next[i.name];
											return next;
										});
									}
								}}
							/>
						);
					})}
					<DialogFooter>
						{trail.length > 1 ? (
							<Button type="button" variant="ghost" onClick={handleBack} disabled={working}>
								<IconArrowLeft className="size-4" />
								Back
							</Button>
						) : (
							<Button type="button" variant="ghost" onClick={onClose} disabled={working}>
								Cancel
							</Button>
						)}
						<Button type="submit" variant="primary" loading={working}>
							{isFinal ? (
								(screen.nextLabel ?? action.label)
							) : (
								<>
									{screen.nextLabel ?? 'Next'}
									<IconArrowRight className="size-4" />
								</>
							)}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
