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
import type { AppRuntime } from '@sharablework/renderer';
import { Button, Dialog, DialogContent, DialogFooter } from '@sharablework/ui';
import { IconArrowLeft, IconArrowRight } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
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

function initialValues(action: Action): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const allInputs = action.screens?.length ? action.screens.flatMap((s) => s.inputs) : action.inputs;
	for (const i of allInputs) {
		if (i.default !== undefined) out[i.name] = i.default;
	}
	return out;
}

function isEmptyAnswer(v: unknown): boolean {
	return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export default function ActionFlowDialog({
	action,
	record,
	busy,
	onClose,
	onSubmit,
}: {
	action: Action;
	record?: Record<string, unknown>;
	busy: boolean;
	onClose: () => void;
	onSubmit: (values: Record<string, unknown>) => Promise<void>;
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
	const isMultiScreen = Boolean(action.screens?.length && action.screens.length > 1);
	const [input, setInput] = useState<Record<string, unknown>>(() => initialValues(action));
	const [trail, setTrail] = useState<string[]>(() => [screens[0].id]);
	const [errors, setErrors] = useState<Record<string, string>>({});

	useEffect(() => {
		setInput(initialValues(action));
		setTrail([screens[0].id]);
		setErrors({});
	}, [action, screens]);

	const currentId = trail[trail.length - 1] ?? screens[0].id;
	const screen = screens.find((s) => s.id === currentId) ?? screens[0];

	const visibleInputs = screen.inputs.filter(
		(i) => !i.visibleWhen || evalScreenCondition(i.visibleWhen, input, record),
	);

	const nextTarget = resolveNextScreen(screens, screen.id, input, record);
	const isFinal = nextTarget === 'submit' || !screens.some((s) => s.id === nextTarget);
	const bannerText = screen.banner ? renderScreenBanner(screen.banner, input, record) : undefined;

	const validateScreen = (): boolean => {
		const nextErrors: Record<string, string> = {};
		for (const i of visibleInputs) {
			const req = Boolean(i.required || (i.requiredWhen && evalScreenCondition(i.requiredWhen, input, record)));
			if (req && isEmptyAnswer(input[i.name])) {
				nextErrors[i.name] = `'${i.label}' is required.`;
			}
		}
		setErrors(nextErrors);
		return Object.keys(nextErrors).length === 0;
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!validateScreen()) return;
		if (isFinal) {
			void onSubmit(input);
		} else {
			setTrail((t) => [...t, nextTarget]);
			setErrors({});
		}
	};

	const handleBack = () => {
		if (trail.length <= 1) return;
		setTrail((t) => t.slice(0, -1));
		setErrors({});
	};

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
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
					{visibleInputs.map((i) => {
						const req = Boolean(i.required || (i.requiredWhen && evalScreenCondition(i.requiredWhen, input, record)));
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
							<Button type="button" variant="ghost" onClick={handleBack} disabled={busy}>
								<IconArrowLeft className="size-4" />
								Back
							</Button>
						) : (
							<Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
								Cancel
							</Button>
						)}
						<Button type="submit" variant="primary" loading={busy}>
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
