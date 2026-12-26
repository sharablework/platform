/**
 * Request higher access dialog: opened when a signed-in user clicks a disabled control or "View only" badge.
 * Reuses the app's existing access-request pipeline (`/api/access-requests/:ws/:app`) with an explicit target level.
 */
import {
	Alert,
	Button,
	Combobox,
	Dialog,
	DialogContent,
	DialogFooter,
	Field,
	notify,
	Textarea,
} from '@sharablework/ui';
import { IconCheck, IconLock } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import {
	type AccessRequestAdapter,
	type AccessRequestContext,
	type AccessRequestLevel,
	useRuntimeEnv,
} from '../env.tsx';
import type { AccessRequestPrompt } from './access-request-ctx.tsx';

/**
 * Pick the best default higher access level to suggest:
 * - On simple apps (`view` / `edit`): prefer `edit`.
 * - On role-based apps (`role:<name>`): prefer the first role the user does not already hold.
 */
export function chooseDefaultRequestLevel(levels: AccessRequestLevel[], currentRoles: string[]): string | undefined {
	if (!levels.length) return undefined;
	const edit = levels.find((l) => l.value === 'edit');
	if (edit) return edit.value;
	const held = new Set(currentRoles.map((r) => `role:${r}`));
	const higher = levels.find((l) => !held.has(l.value) && l.value !== 'view');
	return higher?.value ?? levels[0]?.value;
}

/** Levels worth offering as upgrades (filtering out `view` when `edit` exists, and roles already held when others exist). */
export function upgradeLevelOptions(levels: AccessRequestLevel[], currentRoles: string[]): AccessRequestLevel[] {
	const hasEdit = levels.some((l) => l.value === 'edit');
	if (hasEdit) return levels.filter((l) => l.value !== 'view');
	const held = new Set(currentRoles.map((r) => `role:${r}`));
	const unheld = levels.filter((l) => !held.has(l.value));
	return unheld.length ? unheld : levels;
}

export default function RequestAccessDialog({
	adapter,
	prompt,
	onClose,
}: {
	adapter: AccessRequestAdapter;
	prompt: AccessRequestPrompt;
	onClose: () => void;
}) {
	const env = useRuntimeEnv();
	const location = useLocation();
	const [ctx, setCtx] = useState<AccessRequestContext | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [level, setLevel] = useState<string | null>(null);
	const [note, setNote] = useState('');
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let live = true;
		adapter.context().then(
			(c) => {
				if (!live) return;
				setCtx(c);
				const choices = upgradeLevelOptions(c.levels ?? [], env.runtime.roles);
				const preferred =
					c.requestedLevel && choices.some((l) => l.value === c.requestedLevel)
						? c.requestedLevel
						: chooseDefaultRequestLevel(choices, env.runtime.roles);
				setLevel(preferred ?? null);
			},
			(e: unknown) => {
				if (live) setLoadError(e instanceof Error ? e.message : "You can't request access to this app right now.");
			},
		);
		return () => {
			live = false;
		};
	}, [adapter, env.runtime.roles]);

	const choices = useMemo(
		() => upgradeLevelOptions(ctx?.levels ?? [], env.runtime.roles),
		[ctx?.levels, env.runtime.roles],
	);
	const requestedLabel = useMemo(() => {
		if (!ctx?.requestedLevel) return undefined;
		return ctx.levels?.find((l) => l.value === ctx.requestedLevel)?.label ?? ctx.requestedLevel;
	}, [ctx]);

	const screenPath = () => {
		const root = env.root ?? '';
		const p = location.pathname.startsWith(root) ? location.pathname.slice(root.length) : location.pathname;
		const q = new URLSearchParams(location.search);
		q.delete('from');
		const qs = q.toString();
		return `${p || '/'}${qs ? `?${qs}` : ''}`;
	};

	const submit = async () => {
		setBusy(true);
		try {
			const autoContext = prompt.actionLabel ? `Requested from "${prompt.actionLabel}"` : '';
			const trimmed = note.trim();
			const finalNote = trimmed || autoContext || undefined;
			await adapter.send({
				path: screenPath(),
				...(level ? { level } : {}),
				...(finalNote ? { note: finalNote } : {}),
			});
			if (adapter.preview) {
				notify('Preview mode: access request not sent', {
					description: 'In the published app, this notifies the app’s builders so they can approve your request.',
				});
			} else {
				const chosenLabel = choices.find((c) => c.value === level)?.label;
				notify('Access request sent', {
					tone: 'success',
					description: chosenLabel
						? `The people who look after ${env.runtime.app.name} were asked for ${chosenLabel} access.`
						: `The people who look after ${env.runtime.app.name} have your request.`,
				});
			}
			onClose();
		} catch (e) {
			notify("Couldn't send request", {
				tone: 'danger',
				description: e instanceof Error ? e.message : undefined,
			});
		} finally {
			setBusy(false);
		}
	};

	const contextLine = prompt.actionLabel ? `To use “${prompt.actionLabel}”: ${prompt.reason}` : prompt.reason;

	return (
		<Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
			<DialogContent title={`Request higher access to ${env.runtime.app.name}`} description={contextLine} size="sm">
				{loadError ? (
					<div className="flex flex-col gap-4">
						<p className="text-sm text-muted">{loadError}</p>
						<DialogFooter>
							<Button variant="primary" onClick={onClose}>
								Close
							</Button>
						</DialogFooter>
					</div>
				) : !ctx ? (
					<p className="text-sm text-muted">Loading…</p>
				) : (
					<form
						className="flex flex-col gap-4"
						onSubmit={(e) => {
							e.preventDefault();
							void submit();
						}}
					>
						{ctx.requested && (
							<Alert
								tone="info"
								icon={<IconCheck className="size-4 shrink-0" />}
								title={requestedLabel ? `Request pending for ${requestedLabel}` : 'Access request already pending'}
								description="The app's builders already have your request. Sending again updates it."
							/>
						)}
						{adapter.preview && (
							<Alert
								tone="info"
								icon={<IconLock className="size-4 shrink-0" />}
								title="Previewing as another role"
								description="This is what signed-in users see when they click a disabled control to ask for more access."
							/>
						)}
						{choices.length > 1 ? (
							<Field label="Access level">
								{({ id }) => (
									<Combobox
										id={id}
										options={choices.map((l) => ({ value: l.value, label: l.label }))}
										value={level}
										onChange={setLevel}
										clearable={false}
									/>
								)}
							</Field>
						) : choices.length === 1 ? (
							<div className="rounded-control border border-line bg-subtle/60 px-3 py-2 text-sm">
								<span className="text-muted">Requesting: </span>
								<span className="font-medium text-fg">{choices[0].label}</span>
							</div>
						) : null}
						<Field label="Note" description="Optional: why you need this access">
							{({ id, describedBy }) => (
								<Textarea
									id={id}
									aria-describedby={describedBy}
									rows={3}
									value={note}
									onChange={(e) => setNote(e.target.value)}
									placeholder={
										prompt.actionLabel
											? `I need to use ${prompt.actionLabel}…`
											: 'Explain what you need to edit or update…'
									}
								/>
							)}
						</Field>
						<DialogFooter>
							<Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
								Cancel
							</Button>
							<Button type="submit" variant="primary" loading={busy}>
								{ctx.requested ? 'Update request' : 'Send request'}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}
