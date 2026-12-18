/**
 * Actions on a record (§9.3): a button per action the app offers for this data type. An action with inputs asks for
 * them first; its result comes back as a message, and the record is read again (the action may have changed it).
 */

import { ApiError, type AppRuntime, api } from '@sharablework/renderer';
import {
	Button,
	Checkbox,
	Combobox,
	Dialog,
	DialogContent,
	DialogFooter,
	Field,
	Input,
	NumberInput,
	notify,
	Textarea,
} from '@sharablework/ui';
import { IconBolt } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useRuntimeEnv } from '../env.tsx';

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
	only,
	onDone,
	size = 'md',
}: {
	recordType: string;
	id?: string;
	ids?: string[];
	only?: string[];
	onDone?: () => void;
	size?: 'sm' | 'md';
}) {
	const bulk = ids !== undefined;
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const [asking, setAsking] = useState<Action | null>(null);
	const [input, setInput] = useState<Record<string, unknown>>({});
	const [busy, setBusy] = useState<string | null>(null);
	const actions = (env.runtime.actions ?? []).filter(
		(a) => a.recordType === recordType && a.bulk === bulk && (!only || only.includes(a.name)),
	);
	if (!actions.length) return null;
	const run = async (a: Action, values: Record<string, unknown>) => {
		setBusy(a.name);
		try {
			const r = await api.post<{ output?: unknown }>(
				`${env.source.base}/_actions/${a.name}`,
				bulk ? { recordIds: ids, input: values } : { recordId: id, input: values },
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
			{actions.map((a) => (
				<Button
					key={a.name}
					variant="secondary"
					size={size}
					loading={busy === a.name}
					data-inspect-action={`function:${a.name}`}
					data-inspect-label={a.label}
					data-inspect-role="Action button"
					data-inspect-focus="action"
					onClick={() => {
						if (a.inputs.length) {
							setInput({});
							setAsking(a);
						} else void run(a, {});
					}}
				>
					<IconBolt className="size-4 text-accent" />
					{a.label}
				</Button>
			))}
			<Dialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
				{asking && (
					<DialogContent title={asking.label} description={asking.description}>
						<form
							className="flex flex-col gap-4"
							onSubmit={(e) => {
								e.preventDefault();
								void run(asking, input);
							}}
						>
							{asking.inputs.map((i) => {
								const set = (v: unknown) => setInput((x) => ({ ...x, [i.name]: v }));
								if (i.type === 'boolean')
									return (
										<div key={i.name} className="flex items-center gap-2 text-sm font-medium">
											<Checkbox id={`action-${i.name}`} checked={input[i.name] === true} onCheckedChange={set} />
											<label htmlFor={`action-${i.name}`}>{i.label}</label>
										</div>
									);
								return (
									<Field key={i.name} label={i.label} description={i.helpText} required={i.required}>
										{({ id: fid, describedBy }) =>
											i.type === 'longText' ? (
												<Textarea id={fid} aria-describedby={describedBy} onChange={(e) => set(e.target.value)} />
											) : i.type === 'number' ? (
												<NumberInput
													id={fid}
													aria-describedby={describedBy}
													value={(input[i.name] as number | null) ?? null}
													onValueChange={set}
												/>
											) : i.type === 'select' ? (
												<Combobox
													id={fid}
													options={(i.options ?? []).map((o) => ({ value: o, label: o }))}
													value={(input[i.name] as string | null) ?? null}
													onChange={set}
												/>
											) : (
												<Input
													id={fid}
													aria-describedby={describedBy}
													type={i.type === 'date' ? 'date' : i.type === 'email' ? 'email' : 'text'}
													onChange={(e) => set(e.target.value)}
												/>
											)
										}
									</Field>
								);
							})}
							<DialogFooter>
								<Button variant="ghost" onClick={() => setAsking(null)}>
									Cancel
								</Button>
								<Button type="submit" variant="primary" loading={busy === asking.name}>
									{asking.label}
								</Button>
							</DialogFooter>
						</form>
					</DialogContent>
				)}
			</Dialog>
		</>
	);
}
